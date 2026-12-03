#!/usr/bin/env python3
"""Issue #1863: does v7 difficulty predict what Pack One players experience?

Difficulty is about Pack One players (owner, 2026-11-30): the benchmark band
of a historical Daily puzzle is the share of independent first-encounter
players who chose the trophy card (Easy above 75%, Medium 30 to 75%, Hard
below 30%). J's findability and expected score are proxies, because new sets
have no Pack One history. This backtest checks them against those answers.

Stages (read-only production access; aggregates only leave the process):
  baseline  coverage, the existing support-ratio bands against the benchmark,
            the always-Medium baseline and the noise ceiling (the best
            accuracy any predictor could reach, given each puzzle's answers);
  v7        inside the single-read job, after the production shadow: J's
            fold-isolated findability and expected score per stored puzzle
            (private map) joined to the same answers. Calibration by
            findability bucket, thresholds chosen out of sample (leave one
            format out; earlier days to later days), expected score's added
            value, the 12% floor, and breakdowns.
No puzzle IDs, card names or per-puzzle rows are written or printed.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
import math
import os
from pathlib import Path

import numpy as np

BANDS = ('easy', 'medium', 'hard')
EASY, HARD = .75, .30                 # benchmark: share of players matching the trophy
FLOOR = .12                           # provisional findability floor (serving rules, section 2)
MIN_ANSWERS = (50, 100, 150)
START_DAY = '2026-10-04'
SEED = 20261201
DRAWS = 400
CUBE = 'powered-cube'

ANSWERS = """WITH obs AS (
  SELECT o.puzzle_id,o.score,o.trophy_match,o.first_seen_at,s.day,s.environment,
    coalesce(s.daily_account_id::text,(SELECT min(a.auth_user_id::text) FROM account_links a WHERE a.player_id=s.player_id),'g:'||s.player_id::text) person
  FROM draft_run_decision_observations o JOIN draft_run_sessions s ON s.id=o.session_id JOIN players p ON p.id=s.player_id
  WHERE o.observed AND o.outcome='pick' AND NOT s.measurement_qa
    AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
    AND NOT EXISTS (SELECT 1 FROM account_links al JOIN pack1_admins ad ON ad.auth_user_id=al.auth_user_id WHERE al.player_id=s.player_id)
), ranked AS (SELECT *,row_number() OVER (PARTITION BY person,puzzle_id ORDER BY first_seen_at) rn FROM obs),
f AS (SELECT * FROM ranked WHERE rn=1 AND day IS NOT NULL AND day >= %s AND day < current_date)
SELECT f.puzzle_id,count(*) n,count(*) FILTER (WHERE trophy_match) tm,avg(score)::float8 mean_score,
  count(*) FILTER (WHERE score<50) lt50,count(*) FILTER (WHERE score<25) lt25,
  min(day)::text d0,string_agg(DISTINCT environment,',') envs,p.set_id,p.pick_number,r.band,
  p.source_draft_hash,p.corpus_version
FROM f JOIN draft_run_verified_puzzles p ON p.puzzle_id=f.puzzle_id
LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=f.puzzle_id AND r.difficulty_version='support-ratio-v1'
GROUP BY f.puzzle_id,p.set_id,p.pick_number,r.band,p.source_draft_hash,p.corpus_version HAVING count(*) >= %s"""


def band_of(rate):
    return 'easy' if rate > EASY else 'hard' if rate < HARD else 'medium'


def classify(x, c_easy, c_hard):
    return 'easy' if x > c_easy else 'hard' if x < c_hard else 'medium'


def confusion(pred, actual):
    m = {p: {a: 0 for a in BANDS} for p in BANDS}
    for p, a in zip(pred, actual):
        m[p][a] += 1
    return m


def metrics(pred, actual):
    pred, actual = list(pred), list(actual)
    n = len(actual)
    if not n:
        return {'puzzles': 0}
    m = confusion(pred, actual)
    recall = {b: (m[b][b] / sum(m[p][b] for p in BANDS)) if sum(m[p][b] for p in BANDS) else None for b in BANDS}
    precision = {b: (m[b][b] / sum(m[b].values())) if sum(m[b].values()) else None for b in BANDS}
    present = [r for r in recall.values() if r is not None]
    return {'puzzles': n, 'accuracy': sum(m[b][b] for b in BANDS) / n,
            'balanced_accuracy': sum(present) / len(present) if present else None,
            'recall': recall, 'precision': precision, 'confusion_pred_x_actual': m,
            'easy_hard_reversals': m['easy']['hard'] + m['hard']['easy']}


def majority(actual):
    c = Counter(actual)
    b, k = c.most_common(1)[0]
    return {'band': b, 'accuracy': k / len(actual), 'balanced_accuracy': 1 / 3}


def beta_prior(n, k):
    """Method-of-moments beta prior for the true match rates (empirical Bayes)."""
    r = k / n
    m, v = r.mean(), r.var()
    within = np.mean(r * (1 - r) / n)
    v = max(v - within, 1e-4)
    s = max(m * (1 - m) / v - 1, 1.)
    return m * s, (1 - m) * s


def noise_ceiling(n, k, rng, draws=DRAWS):
    """Accuracy of a perfect predictor of each puzzle's true band, judged on a fresh sample of its answers.

    True rates are drawn from each puzzle's posterior under the empirical
    beta prior; observed bands from a binomial sample of the same size."""
    a, b = beta_prior(n, k)
    acc, bal = [], []
    for _ in range(draws):
        p = rng.beta(a + k, b + n - k)
        obs = rng.binomial(n.astype(int), p) / n
        t = [band_of(x) for x in p]
        o = [band_of(x) for x in obs]
        mm = metrics(t, o)
        acc.append(mm['accuracy'])
        bal.append(mm['balanced_accuracy'])
    return {'accuracy': float(np.mean(acc)), 'accuracy_interval': [float(np.quantile(acc, .025)), float(np.quantile(acc, .975))],
            'balanced_accuracy': float(np.mean(bal)), 'prior': [float(a), float(b)], 'draws': draws}


def binomial_fit(X, n, k):
    """Logistic regression on answer counts; returns coefficients."""
    from scipy.optimize import minimize
    X = np.column_stack([np.ones(len(n)), X])

    def f(b):
        z = X @ b
        ll = k * z - n * np.logaddexp(0, z)
        p = 1 / (1 + np.exp(-z))
        return -ll.sum(), -(X.T @ (k - n * p))
    return minimize(f, np.zeros(X.shape[1]), jac=True, method='L-BFGS-B').x


def binomial_loglik(X, n, k, b):
    z = np.column_stack([np.ones(len(n)), X]) @ b
    return float((k * z - n * np.logaddexp(0, z)).sum())


def read_answers(conn, minimum):
    import pool_aware_v7_final_production_shadow as base
    base.begin(conn)
    with conn.cursor() as cur:
        cur.execute(ANSWERS, (START_DAY, minimum))
        rows = [dict(zip(('puzzle_id', 'n', 'tm', 'mean_score', 'lt50', 'lt25', 'd0', 'envs', 'set', 'pick', 'band',
                          'source_hash', 'corpus_version'), r)) for r in cur]
    conn.commit()
    return rows


def connect(connection_file):
    import psycopg
    return psycopg.connect(Path(connection_file).read_text().strip(), autocommit=False,
                           options='-c default_transaction_read_only=on -c statement_timeout=300000 '
                                   '-c application_name=packone-v7-difficulty-backtest')


def baseline_report(rows, rng):
    out = {}
    for minimum in MIN_ANSWERS:
        rs = [r for r in rows if r['n'] >= minimum]
        if not rs:
            continue
        n = np.array([r['n'] for r in rs], dtype=float)
        k = np.array([r['tm'] for r in rs], dtype=float)
        actual = [band_of(x) for x in k / n]
        rated = [(r['band'], a) for r, a in zip(rs, actual) if r['band'] in BANDS]
        envs = Counter(e for r in rs for e in r['envs'].split(','))
        out[str(minimum)] = {
            'puzzles': len(rs), 'answers': int(n.sum()), 'formats': len({r['set'] for r in rs}),
            'environments': dict(envs), 'first_day': min(r['d0'] for r in rs), 'last_day': max(r['d0'] for r in rs),
            'actual_bands': dict(Counter(actual)),
            'by_corpus_version': dict(Counter(r.get('corpus_version') for r in rs)),
            'mean_trophy_match_rate': float((k / n).mean()),
            'existing_support_ratio': metrics([p for p, _ in rated], [a for _, a in rated]),
            'existing_unrated': len(rs) - len(rated),
            'always_majority': majority(actual),
            'noise_ceiling': noise_ceiling(n, k, rng)}
    return out


# --------------------------------------------------------------------------
# v7 stage: per-format histograms inside the read job, pooled afterwards.
# Only binned counts leave a runner (no per-puzzle rows, IDs or card names).
# --------------------------------------------------------------------------

STEP = .02                                   # findability bin width; threshold grid
NB = 50
EDGES = np.round(np.arange(0, 1.0001, STEP), 2)
CUT_DAY = '2026-11-18'                       # chronological split, fixed before any v7 result
FIND_BUCKETS = (0., .12, .3, .5, .7, .84, 1.)
GROUPS = ('pick_1_2', 'pick_3_4', 'pick_5_plus', 'trophy_is_j_top', 'trophy_not_j_top')
RATE_BINS = 10
E_BINS = 20                                  # expected-score bins of 5 points


def fbin(x):
    return min(int(x / STEP + 1e-9), NB - 1)


def empty_hist():
    return {b: [0] * NB for b in BANDS}


def format_stats(rs, rng):
    """Binned sufficient statistics for one format (rows already joined to J scores)."""
    st = {'puzzles': len(rs), 'answers': int(sum(r['n'] for r in rs)),
          'hist': {'all': empty_hist(), 'early': empty_hist(), 'late': empty_hist(), **{g: empty_hist() for g in GROUPS}},
          'calibration': {'n': [0] * NB, 'k': [0] * NB, 'puzzles': [0] * NB, 'find_sum': [0.] * NB},
          'binned_2d': {}, 'existing_x_actual': {p: {a: 0 for a in BANDS} for p in BANDS},
          'existing_x_v7bin': {p: empty_hist() for p in BANDS},
          'rate_hist_below_floor': [0] * RATE_BINS, 'rate_hist_at_or_above_floor': [0] * RATE_BINS,
          'expected_sum_by_actual': {b: 0. for b in BANDS}, 'mean_score_sum_by_actual': {b: 0. for b in BANDS}}
    if not rs:
        return st
    n = np.array([r['n'] for r in rs], dtype=float)
    k = np.array([r['tm'] for r in rs], dtype=float)
    a, b = beta_prior(n, k) if len(rs) >= 5 else (1., 1.)
    ceil = {t: {o: 0. for o in BANDS} for t in BANDS}
    for _ in range(100):
        p = rng.beta(a + k, b + n - k)
        obs = rng.binomial(n.astype(int), p) / n
        for t, o in zip(p, obs):
            ceil[band_of(t)][band_of(o)] += .01
    st['noise_ceiling_true_x_observed'] = ceil
    for r in rs:
        rate = r['tm'] / r['n']
        act = band_of(rate)
        fb = fbin(r['findability'])
        h = st['hist']
        h['all'][act][fb] += 1
        h['early' if r['d0'] < CUT_DAY else 'late'][act][fb] += 1
        h['pick_1_2' if r['pick'] <= 2 else 'pick_3_4' if r['pick'] <= 4 else 'pick_5_plus'][act][fb] += 1
        h['trophy_is_j_top' if r['top_is_trophy'] else 'trophy_not_j_top'][act][fb] += 1
        c = st['calibration']
        c['n'][fb] += int(r['n']); c['k'][fb] += int(r['tm']); c['puzzles'][fb] += 1; c['find_sum'][fb] += r['findability']
        key = f"{min(int(r['findability'] / .05), 19)}|{min(int(r['expected'] / 5), E_BINS - 1)}"
        cell = st['binned_2d'].setdefault(key, [0, 0, 0])
        cell[0] += int(r['n']); cell[1] += int(r['tm']); cell[2] += 1
        rb = min(int(rate * RATE_BINS), RATE_BINS - 1)
        st['rate_hist_below_floor' if r['findability'] < FLOOR else 'rate_hist_at_or_above_floor'][rb] += 1
        st['expected_sum_by_actual'][act] += r['expected']
        st['mean_score_sum_by_actual'][act] += r['mean_score']
        if r['band'] in BANDS:
            st['existing_x_actual'][r['band']][act] += 1
            st['existing_x_v7bin'][r['band']][act][fb] += 1
    return st


def hist_classify(h, ce, ch):
    """Confusion (pred x actual) from a findability histogram and cuts on bin edges."""
    m = {p: {a: 0 for a in BANDS} for p in BANDS}
    for act in BANDS:
        for i, c in enumerate(h[act]):
            if c:
                lo, hi = EDGES[i], EDGES[i + 1]
                pred = 'easy' if lo >= ce - 1e-9 else 'hard' if hi <= ch + 1e-9 else 'medium'
                m[pred][act] += c
    return m


def matrix_metrics(m):
    n = sum(m[p][a] for p in BANDS for a in BANDS)
    if not n:
        return {'puzzles': 0}
    pred = [p for p in BANDS for a in BANDS for _ in range(m[p][a])]
    act = [a for p in BANDS for a in BANDS for _ in range(m[p][a])]
    return metrics(pred, act)


def add_hist(hs):
    out = empty_hist()
    for h in hs:
        for b in BANDS:
            out[b] = [x + y for x, y in zip(out[b], h[b])]
    return out


def best_cuts(h):
    best = None
    for ce in EDGES[1:-1]:
        for ch in EDGES[1:-1]:
            if ch >= ce:
                continue
            bal = matrix_metrics(hist_classify(h, ce, ch)).get('balanced_accuracy') or 0.
            key = (bal, -abs(ce - EASY) - abs(ch - HARD))
            if best is None or key > best[0]:
                best = (key, float(ce), float(ch))
    return best[1], best[2]


def add_matrix(ms):
    out = {p: {a: 0 for a in BANDS} for p in BANDS}
    for m in ms:
        for p in BANDS:
            for a in BANDS:
                out[p][a] += m[p][a]
    return out


def pooled_report(stats, rng):
    sets = sorted(s for s in stats if stats[s]['puzzles'])
    out = {'formats': sets, 'puzzles': sum(stats[s]['puzzles'] for s in sets),
           'answers': sum(stats[s]['answers'] for s in sets), 'chronological_cut_day': CUT_DAY}
    if len(sets) < 3:
        out['status'] = 'too few formats with joined puzzles'
        return out
    allh = add_hist([stats[s]['hist']['all'] for s in sets])
    out['actual_bands'] = {b: sum(allh[b]) for b in BANDS}
    ceil = {t: {o: sum(stats[s]['noise_ceiling_true_x_observed'][t][o] for s in sets) for o in BANDS} for t in BANDS}
    tot = sum(ceil[t][o] for t in BANDS for o in BANDS)
    rec = [ceil[t][t] / sum(ceil[t].values()) for t in BANDS if sum(ceil[t].values())]
    out['noise_ceiling'] = {'accuracy': sum(ceil[t][t] for t in BANDS) / tot, 'balanced_accuracy': sum(rec) / len(rec)}
    c = {k: np.sum([stats[s]['calibration'][k] for s in sets], axis=0) for k in ('n', 'k', 'puzzles', 'find_sum')}
    cal = []
    for lo, hi in zip(FIND_BUCKETS[:-1], FIND_BUCKETS[1:]):
        ix = [i for i in range(NB) if EDGES[i] >= lo - 1e-9 and EDGES[i + 1] <= hi + 1e-9]
        pz = int(c['puzzles'][ix].sum())
        if pz:
            cal.append({'findability': [lo, hi], 'puzzles': pz, 'mean_findability': float(c['find_sum'][ix].sum() / pz),
                        'pooled_match_rate': float(c['k'][ix].sum() / c['n'][ix].sum()),
                        'actual_bands': {b: int(sum(allh[b][i] for i in ix)) for b in BANDS}})
    out['calibration_by_findability'] = cal
    out['benchmark_cuts_on_findability'] = matrix_metrics(hist_classify(allh, EASY, HARD))
    lofo, cuts = {}, {}
    for s in sets:
        ce, ch = best_cuts(add_hist([stats[x]['hist']['all'] for x in sets if x != s]))
        cuts[s] = [ce, ch]
        lofo[s] = hist_classify(stats[s]['hist']['all'], ce, ch)
    out['findability_leave_one_format_out'] = {**matrix_metrics(add_matrix(lofo.values())), 'cuts_by_format': cuts,
                                               'cuts_all_formats': list(best_cuts(allh))}
    ce, ch = best_cuts(add_hist([stats[s]['hist']['early'] for s in sets]))
    out['findability_chronological'] = {**matrix_metrics(hist_classify(add_hist([stats[s]['hist']['late'] for s in sets]), ce, ch)),
                                        'cuts': [ce, ch], 'trained_before': CUT_DAY}
    ex = add_matrix([stats[s]['existing_x_actual'] for s in sets])
    out['existing_support_ratio_same_puzzles'] = matrix_metrics(ex)
    # v7 (leave one format out) on exactly the puzzles that carry an existing band
    v7_rated = {s: add_matrix([hist_classify(stats[s]['existing_x_v7bin'][p], *cuts[s]) for p in BANDS]) for s in sets}
    out['v7_same_puzzles_as_existing'] = matrix_metrics(add_matrix(v7_rated.values()))
    d = []
    for _ in range(DRAWS):                         # formats resampled whole (cluster bootstrap)
        pick = rng.choice(sets, len(sets))
        a = matrix_metrics(add_matrix([v7_rated[s] for s in pick])).get('balanced_accuracy')
        b = matrix_metrics(add_matrix([stats[s]['existing_x_actual'] for s in pick])).get('balanced_accuracy')
        if a is not None and b is not None:
            d.append(a - b)
    out['balanced_accuracy_v7_minus_existing'] = {
        'estimate': (out['v7_same_puzzles_as_existing'].get('balanced_accuracy') or 0)
        - (out['existing_support_ratio_same_puzzles'].get('balanced_accuracy') or 0),
        'format_bootstrap_interval': [float(np.quantile(d, .025)), float(np.quantile(d, .975))] if d else None}
    out['expected_score_added_value'] = binned_added_value(stats, sets)
    below = np.sum([stats[s]['rate_hist_below_floor'] for s in sets], axis=0)
    above = np.sum([stats[s]['rate_hist_at_or_above_floor'] for s in sets], axis=0)
    fb = fbin(FLOOR)
    out['floor'] = {'puzzles_below': int(below.sum()), 'match_rate_histogram_below': below.tolist(),
                    'match_rate_histogram_at_or_above': above.tolist(), 'rate_bin_width': 1 / RATE_BINS,
                    'actual_bands_below': {b: int(sum(allh[b][:fb])) for b in BANDS},
                    'share_below_found_by_majority': float(below[RATE_BINS // 2:].sum() / below.sum()) if below.sum() else None}
    exp = {b: sum(stats[s]['expected_sum_by_actual'][b] for s in sets) for b in BANDS}
    ms = {b: sum(stats[s]['mean_score_sum_by_actual'][b] for s in sets) for b in BANDS}
    out['by_actual_band'] = {b: {'puzzles': out['actual_bands'][b],
                                 'mean_j_expected_score': exp[b] / out['actual_bands'][b] if out['actual_bands'][b] else None,
                                 'mean_player_score': ms[b] / out['actual_bands'][b] if out['actual_bands'][b] else None}
                             for b in BANDS}
    br = {}
    for g in GROUPS:
        br[g] = matrix_metrics(add_matrix([hist_classify(stats[s]['hist'][g], *cuts[s]) for s in sets]))
    cube = [s for s in sets if s == CUBE]
    br['powered_cube'] = matrix_metrics(add_matrix([lofo[s] for s in cube])) if cube else {'puzzles': 0}
    br['regular'] = matrix_metrics(add_matrix([lofo[s] for s in sets if s != CUBE]))
    out['breakdowns'] = br
    return out


def binned_added_value(stats, sets):
    """Leave-one-format-out binomial log-likelihood per answer on binned cells:
    logit(findability) alone against with expected score."""
    rows = []
    for s in sets:
        for key, (n, k, _) in stats[s]['binned_2d'].items():
            fi, ei = map(int, key.split('|'))
            f = min(max((fi + .5) * .05, 1e-3), 1 - 1e-3)
            rows.append((s, math.log(f / (1 - f)), (ei + .5) * 5 / 100., n, k))
    if len(rows) < 10:
        return None
    S = np.array([r[0] for r in rows]); X = np.array([[r[1], r[2]] for r in rows])
    n = np.array([r[3] for r in rows], dtype=float); k = np.array([r[4] for r in rows], dtype=float)
    base = both = 0.
    for s in sets:
        te = S == s
        if not te.any() or te.all():
            continue
        b1 = binomial_fit(X[~te, :1], n[~te], k[~te])
        b2 = binomial_fit(X[~te], n[~te], k[~te])
        base += binomial_loglik(X[te, :1], n[te], k[te], b1)
        both += binomial_loglik(X[te], n[te], k[te], b2)
    return {'loglik_per_answer_findability': base / n.sum(), 'loglik_per_answer_with_expected': both / n.sum(),
            'gain_per_answer': (both - base) / n.sum(), 'cells': len(rows)}


def write(path, value):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')


def baseline(connection_file, output):
    with connect(connection_file) as conn:
        rows = read_answers(conn, min(MIN_ANSWERS))
    r = {'protocol': 'v7-difficulty-backtest-v1', 'stage': 'baseline', 'read_only': True,
         'benchmark': {'easy_above': EASY, 'hard_below': HARD}, 'start_day': START_DAY,
         'by_minimum_answers': baseline_report(rows, np.random.default_rng(SEED))}
    write(output, r)
    print(json.dumps({m: {k: v for k, v in x.items() if k in ('puzzles', 'answers', 'actual_bands')}
                      for m, x in r['by_minimum_answers'].items()}), flush=True)


def join_scores(pmap, sc):
    """J scores by puzzle ID and by decision identity (source draft hash, pick).

    The same historical decision can be stored under different puzzle IDs in
    different corpus versions; the decision identity matches it across them."""
    by_id, by_decision = {}, {}
    for m in pmap:
        v = sc.get(str(m['ordinal']))
        if v is None:
            continue
        by_id[m['puzzle_id']] = v
        if m.get('source_hash'):
            by_decision.setdefault((m['source_hash'], int(m['pick'])), v)
    return {'id': by_id, 'decision': by_decision}


def lookup(scores, row):
    v = scores['id'].get(row['puzzle_id'])
    if v is None and row.get('source_hash'):
        v = scores['decision'].get((row['source_hash'], int(row['pick'])))
    return v


def v7_format(sid, connection_file, private_map, private_scores, output):
    """Inside the read job, after the shadow: join J's private per-puzzle scores
    (keyed by shadow ordinal) to the answers; write binned statistics only."""
    pmap = json.loads(Path(private_map).read_text())
    sc = json.loads(Path(private_scores).read_text())
    scores = join_scores(pmap, sc)
    with connect(connection_file) as conn:
        rows = [r for r in read_answers(conn, min(MIN_ANSWERS)) if r['set'] == sid]
    rng = np.random.default_rng(SEED)
    by_id = sum(x['puzzle_id'] in scores['id'] for x in rows)
    joined = [(x, lookup(scores, x)) for x in rows]
    r = {'protocol': 'v7-difficulty-backtest-v1', 'stage': 'v7-format', 'set': sid, 'read_only': True,
         'answer_puzzles': len(rows), 'joined_puzzles': sum(v is not None for _, v in joined),
         'joined_by_puzzle_id': by_id,
         'answer_puzzles_by_corpus_version': dict(Counter(x['corpus_version'] for x in rows)),
         'by_minimum_answers': {}}
    for minimum in MIN_ANSWERS:
        rs = [dict(x, **v) for x, v in joined if x['n'] >= minimum and v is not None]
        r['by_minimum_answers'][str(minimum)] = format_stats(rs, rng)
    write(output, r)
    print(json.dumps({'set': sid, 'answer_puzzles': r['answer_puzzles'], 'joined_puzzles': r['joined_puzzles']}), flush=True)


# Formats with stored puzzles (HBG, PIO and SIR have none): the isolated shadow's matrix.
EXPECTED_FORMATS = tuple(sorted('mom ltr woe snc dmu fin otj lci mkm dsk neo mh3 tla sos fdn blb eoe one dft msh ecl '
                                'bro tdm powered-cube hob fra tmt ktk'.split()))


def coverage(folder):
    """Which formats delivered a shadow report and backtest statistics (metrics review: never let a
    partial run read as complete)."""
    have_b = {json.loads(p.read_text())['set'] for p in Path(folder).rglob('difficulty-backtest-*.json')
              if p.name != 'difficulty-backtest-pooled.json'}
    have_s = {p.name[len('joint-shadow-'):-len('.json')] for p in Path(folder).rglob('joint-shadow-*.json')}
    return {'expected': list(EXPECTED_FORMATS), 'backtest_formats': sorted(have_b), 'shadow_formats': sorted(have_s),
            'missing_backtest': sorted(set(EXPECTED_FORMATS) - have_b),
            'missing_shadow': sorted(set(EXPECTED_FORMATS) - have_s),
            'complete': set(EXPECTED_FORMATS) <= have_b and set(EXPECTED_FORMATS) <= have_s}


def v7_pooled(folder, output):
    files = sorted(p for p in Path(folder).rglob('difficulty-backtest-*.json') if p.name != 'difficulty-backtest-pooled.json')
    per = [json.loads(p.read_text()) for p in files]
    if len({x['set'] for x in per}) != len(per):
        raise ValueError('duplicate format')
    rng = np.random.default_rng(SEED)
    cov = coverage(folder)
    r = {'protocol': 'v7-difficulty-backtest-v1', 'stage': 'v7-pooled', 'read_only': True,
         'format_coverage': cov, 'status': 'complete' if cov['complete'] else 'INCOMPLETE: partial format coverage',
         'benchmark': {'easy_above': EASY, 'hard_below': HARD}, 'floor': FLOOR,
         'coverage': {x['set']: {'answer_puzzles': x['answer_puzzles'], 'joined_puzzles': x['joined_puzzles']} for x in per},
         'by_minimum_answers': {m: pooled_report({x['set']: x['by_minimum_answers'][m] for x in per}, rng)
                                for m in map(str, MIN_ANSWERS)}}
    write(output, r)
    print(json.dumps({'status': r['status'], 'missing_backtest': cov['missing_backtest'], 'missing_shadow': cov['missing_shadow'],
                      **{m: {k: v for k, v in x.items() if k in ('puzzles', 'answers')} for m, x in r['by_minimum_answers'].items()}}))


def self_test():
    rng = np.random.default_rng(1)
    assert band_of(.8) == 'easy' and band_of(.75) == 'medium' and band_of(.3) == 'medium' and band_of(.29) == 'hard'
    m = metrics(['easy', 'medium', 'hard', 'hard'], ['easy', 'medium', 'easy', 'hard'])
    assert m['accuracy'] == .75 and m['easy_hard_reversals'] == 1 and abs(m['balanced_accuracy'] - (0.5 + 1 + 1) / 3) < 1e-12
    # the existing-review figures reproduce from their matrix
    mat = {'easy': {'easy': 47, 'medium': 57, 'hard': 16}, 'medium': {'easy': 113, 'medium': 286, 'hard': 136},
           'hard': {'easy': 30, 'medium': 151, 'hard': 84}}
    pred = [p for p in BANDS for a in BANDS for _ in range(mat[p][a])]
    act = [a for p in BANDS for a in BANDS for _ in range(mat[p][a])]
    mm = metrics(pred, act)
    assert len(act) == 920 and round(mm['accuracy'], 3) == .453 and mm['easy_hard_reversals'] == 46
    assert round(mm['recall']['easy'], 3) == .247 and round(majority(act)['accuracy'], 3) == .537
    # synthetic puzzles: players find the trophy at a monotone function of findability
    P = 600
    find = rng.beta(2, 2, P)
    true = 1 / (1 + np.exp(-(3 * (find - .45))))
    n = rng.integers(50, 300, P).astype(float)
    k = rng.binomial(n.astype(int), true).astype(float)
    actual = [band_of(x) for x in k / n]
    nc = noise_ceiling(n, k, rng, 100)
    assert .6 < nc['accuracy'] < 1, nc
    sets = [f's{i % 6}' for i in range(P)]
    rows = [{'puzzle_id': f'p{i}', 'n': int(n[i]), 'tm': int(k[i]), 'mean_score': 70., 'lt50': 0, 'lt25': 0,
             'd0': f'2026-11-{1 + i % 28:02d}', 'envs': 'mixed', 'set': sets[i], 'pick': 1 + i % 8,
             'band': BANDS[i % 3]} for i in range(P)]
    stats = {}
    for sname in sorted(set(sets)):
        rs = [dict(r, findability=float(find[i]), expected=float(50 + 40 * find[i]), top_is_trophy=bool(i % 2))
              for i, r in enumerate(rows) if r['set'] == sname]
        stats[sname] = json.loads(json.dumps(format_stats(rs, rng)))     # survives JSON, as uploaded
    rep = pooled_report(stats, rng)
    assert rep['puzzles'] == P and sum(rep['actual_bands'].values()) == P
    assert rep['findability_leave_one_format_out']['balanced_accuracy'] > .55, rep['findability_leave_one_format_out']
    assert rep['findability_chronological']['puzzles'] > 0
    assert abs(rep['existing_support_ratio_same_puzzles']['balanced_accuracy'] - 1 / 3) < .1   # random bands
    assert rep['balanced_accuracy_v7_minus_existing']['estimate'] > 0
    rates = [x['pooled_match_rate'] for x in rep['calibration_by_findability']]
    assert rates == sorted(rates), rates                              # monotone by construction
    assert rep['floor']['puzzles_below'] == int((find < FLOOR).sum())
    assert 0 < rep['noise_ceiling']['accuracy'] <= 1
    # histogram cuts agree with direct classification on bin edges
    h = stats[sorted(stats)[0]]['hist']['all']
    direct = Counter()
    for i in range(P):
        if sets[i] == sorted(stats)[0]:
            fb = fbin(find[i])
            pred = 'easy' if EDGES[fb] >= .5 else 'hard' if EDGES[fb + 1] <= .3 else 'medium'
            direct[(pred, actual[i])] += 1
    hm = hist_classify(h, .5, .3)
    assert all(hm[p][a] == direct[(p, a)] for p in BANDS for a in BANDS)
    pm = [{'ordinal': 0, 'puzzle_id': 'new-id', 'source_hash': 'h1', 'pick': 2}, {'ordinal': 1, 'puzzle_id': 'q', 'pick': 1}]
    js_ = join_scores(pm, {'0': {'findability': .4}, '1': {'findability': .9}})
    assert lookup(js_, {'puzzle_id': 'old-id', 'source_hash': 'h1', 'pick': 2})['findability'] == .4   # across versions
    assert lookup(js_, {'puzzle_id': 'q', 'source_hash': None, 'pick': 1})['findability'] == .9
    assert lookup(js_, {'puzzle_id': 'old-id', 'source_hash': 'h1', 'pick': 3}) is None
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / 'a').mkdir()
        (Path(d) / 'a' / 'difficulty-backtest-ktk.json').write_text(json.dumps({'set': 'ktk'}))
        (Path(d) / 'a' / 'joint-shadow-ktk.json').write_text('{}')
        cv = coverage(d)
        assert not cv['complete'] and 'mom' in cv['missing_backtest'] and 'ktk' not in cv['missing_shadow']
    b = baseline_report(rows, rng)
    assert b['50']['puzzles'] == P and b['50']['existing_support_ratio']['puzzles'] == P
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--stage', choices=('baseline', 'v7-format', 'v7-pooled'))
    p.add_argument('--set')
    p.add_argument('--connection-file', type=Path)
    p.add_argument('--private-map', type=Path)
    p.add_argument('--private-scores', type=Path)
    p.add_argument('--input', type=Path)
    p.add_argument('--output', type=Path)
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.stage == 'baseline':
        baseline(a.connection_file, a.output)
    elif a.stage == 'v7-format':
        v7_format(a.set, a.connection_file, a.private_map, a.private_scores, a.output)
    elif a.stage == 'v7-pooled':
        v7_pooled(a.input, a.output)


if __name__ == '__main__':
    main()
