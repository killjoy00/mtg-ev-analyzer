#!/usr/bin/env python3
"""Release difficulty evaluation. Keep inputs and puzzle-level joins inside the job."""
from collections import Counter, defaultdict
import argparse
import json
from pathlib import Path

import numpy as np

import pool_aware_v7_difficulty_backtest as backtest

MINIMUM_TIMINGS = 20
METRICS = ('trophy_match', 'under_50', 'mean_score', 'decision_time')
MODELS = {'constant': (), 'support_ratio': ('ratio',), 'findability': ('find',),
          'expected_score': ('expected',), 'findability_and_expected_score': ('find', 'expected')}
QUANTILES = [(lo, hi) for lo in (.10, .15, .20, .25, .30, .35, .40)
             for hi in (.70, .75, .80, .85, .90, .925, .95, .975)]
MIXES = [(1, 6, 1), (1, 5, 2), (1, 4, 3), (2, 5, 1), (2, 4, 2)]

# Keep the original first-encounter population and add the review's reliable
# median time, the continuous legacy rating and an indexed cross-version join.
ANSWERS = backtest.ANSWERS.replace(
    'o.score,o.trophy_match,o.first_seen_at',
    'o.score,o.trophy_match,o.first_seen_at,o.timing_reliable,o.active_ms,o.selected_id').replace(
    'SELECT f.puzzle_id,count(*) n', """, choice_counts AS (
    SELECT puzzle_id, selected_id, count(*) n FROM f GROUP BY puzzle_id,selected_id
    )
    SELECT f.puzzle_id,count(*) n""").replace(
    'p.source_draft_hash,p.corpus_version',
    """p.source_draft_hash,p.corpus_version, r.rating,
    count(*) FILTER (WHERE timing_reliable AND active_ms IS NOT NULL),
    percentile_cont(.5) WITHIN GROUP (ORDER BY active_ms)
      FILTER (WHERE timing_reliable AND active_ms IS NOT NULL),
    (SELECT jsonb_object_agg(c->>'name',ch.n) FROM jsonb_array_elements(p.payload->'candidates') c
      JOIN choice_counts ch ON ch.puzzle_id=p.puzzle_id AND ch.selected_id=c->>'id')""", 1).replace(
    'r.band,p.source_draft_hash,p.corpus_version HAVING',
    'r.band,r.rating,p.source_draft_hash,p.corpus_version,p.puzzle_id HAVING')

TARGET = """SELECT count(*),avg(s.score)::float8,
  percentile_cont(ARRAY[.1,.5,.9]) WITHIN GROUP (ORDER BY s.score)
FROM draft_run_sessions s JOIN players p ON p.id=s.player_id
WHERE s.day >= %s AND s.day < %s AND s.score IS NOT NULL
  AND jsonb_array_length(s.answers)=8 AND NOT s.measurement_qa
  AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
  AND NOT EXISTS (SELECT 1 FROM account_links al JOIN pack1_admins ad ON ad.auth_user_id=al.auth_user_id WHERE al.player_id=s.player_id)"""


def version_inputs():
    model = json.loads(Path('model-versions.json').read_text())['v6']['corpus_version']
    return [model, 'traditional-premier-v6-phase2-v1', 'traditional-premier-v6-p1p6-v1', 'traditional-cube-p2p7-v6-v1']


def read(connection_file, end):
    fields = ('puzzle_id', 'n', 'tm', 'mean_score', 'lt50', 'lt25', 'd0', 'envs', 'set', 'pick', 'band',
              'source_hash', 'corpus_version', 'rating', 'timings', 'median_ms', 'choices')
    with backtest.connect(connection_file) as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        if conn.execute('SHOW transaction_read_only').fetchone()[0] != 'on':
            raise RuntimeError('Difficulty read requires a read-only transaction.')
        # Apply the fixed end before grouping, so both score passes use the
        # same answer cohort even if the refit arrives on a later day.
        sql = ANSWERS.replace('day < current_date', 'day < %s')
        rows = [dict(zip(fields, row)) for row in conn.execute(sql, (backtest.START_DAY, end, 50))]
        peers = defaultdict(list)
        if rows:
            for old, new in conn.execute("""SELECT o.puzzle_id, n.puzzle_id
                FROM draft_run_verified_puzzles o JOIN draft_run_verified_puzzles n
                  ON n.set_id=o.set_id AND n.source_draft_hash=o.source_draft_hash
                 AND n.pack_number=o.pack_number AND n.pick_number=o.pick_number
                 AND coalesce(n.payload->>'source_event_type','PremierDraft')
                     = coalesce(o.payload->>'source_event_type','PremierDraft')
                WHERE o.puzzle_id=ANY(%s) AND n.corpus_version=ANY(%s)
                  AND n.puzzle_id<>o.puzzle_id""", ([r['puzzle_id'] for r in rows], version_inputs())):
                peers[old].append(new)
        n, mean, q = conn.execute(TARGET, (backtest.START_DAY, end)).fetchone()
        live = [r[0] for r in conn.execute("""SELECT set_id FROM draft_run_environment_policy
                   WHERE status='Live' ORDER BY set_id""")]
    return rows, peers, {'completed_runs': n, 'mean': mean, 'p10_p50_p90': q}, live


def evidence(scores, rows, peers):
    joined, inventory = [], {}
    by_format = defaultdict(list)
    for row in rows:
        by_format[row['set']].append(row)
    for sid in backtest.EXPECTED_FORMATS:
        wanted = {pid for r in by_format[sid] for pid in [r['puzzle_id'], *peers[r['puzzle_id']]]}
        observed, stored = {}, []
        with (scores / f'{sid}.jsonl').open() as source:
            for line in source:
                s = json.loads(line)
                find, p, grades = s['findability'], s['probability'], s['grades']
                if grades[s['trophy_index']] != 100 or find != p[s['trophy_index']]:
                    raise ValueError('Invalid sealed Map B evidence.')
                if s['puzzle_id'] in wanted:
                    observed[s['puzzle_id']] = (find, sum(a * b for a, b in zip(p, grades)) / sum(p), s['candidates'] >= 4,
                                                tuple(zip(s['names'], grades)), int(np.floor(100 * find / max(p) + .5)))
                if find >= backtest.FLOOR and s['candidates'] >= 4 and s['pick'] <= (11 if sid == backtest.CUBE else 10):
                    stored.append((find, s['pick'], s['mode'], p, grades))
        inventory[sid] = stored
        for row in by_format[sid]:
            hit = observed.get(row['puzzle_id'])
            if hit is None:
                alternatives = {observed[p] for p in peers[row['puzzle_id']] if p in observed}
                hit = next(iter(alternatives)) if len(alternatives) == 1 else None
            if hit is not None and row['rating'] is not None:
                hist = np.zeros(101)
                choice_counts = row['choices'] or {}
                for name, grade in hit[3]:
                    hist[grade] += choice_counts.get(name, 0)
                # Ambiguous card names, incomplete choices and changed cards
                # are outside the empirical simulation. Keep their measured
                # outcomes in the predictor and calibration backtests.
                if hist.sum() != row['n'] or hist[100] != row['tm']:
                    hist = None
                joined.append(dict(row, find=hit[0], expected=hit[1] / 100, ratio=row['rating'] / 100, trophy_model_rating=hit[4],
                                   eligible=hit[0] >= backtest.FLOOR and hit[2], rescored=hist))
    return joined, inventory


def outcome_rows(rows):
    return np.array([(r['tm'] / r['n'], r['lt50'] / r['n'], r['mean_score'] / 100,
                      np.log(r['median_ms'] / 1000) if r['timings'] >= MINIMUM_TIMINGS and r['median_ms'] else np.nan)
                     for r in rows])


def interval(numbers):
    return [float(x) for x in np.quantile(numbers, [.025, .975])]


def predictive_comparison(rows, rng):
    y = outcome_rows(rows)
    formats = np.array([r['set'] for r in rows])
    result = {}
    for j, target in enumerate(METRICS):
        present = np.isfinite(y[:, j])
        errors = {}
        for name, keys in MODELS.items():
            x = np.array([[1., *(r[k] for k in keys)] for r in rows])
            loss = np.full(len(rows), np.nan)
            for sid in sorted(set(formats[present])):
                train = present & (formats != sid)
                test = present & (formats == sid)
                coeff = np.linalg.lstsq(x[train], y[train, j], rcond=None)[0]
                predicted = x[test] @ coeff
                if target != 'decision_time':
                    predicted = np.clip(predicted, 0, 1)
                loss[test] = (y[test, j] - predicted) ** 2
            errors[name] = loss[present]
        draws = rng.integers(present.sum(), size=(backtest.DRAWS, present.sum()))
        base = errors['support_ratio']
        result[target] = {'puzzles': int(present.sum()), 'models': {
            model: {'mse': float(loss.mean()),
                    'delta_vs_support_ratio_ci95': interval((loss - base)[draws].mean(axis=1)),
                    'delta_vs_findability_ci95': interval((loss - errors['findability'])[draws].mean(axis=1))}
            for model, loss in errors.items()}}
    return result


def empirical_cut(values, quantile):
    # PostgreSQL percentile_disc: first value with cumulative share >= q.
    return values[max(0, int(np.ceil(quantile * len(values))) - 1)]


def fits_quantiles(rows, cuts, robust=False):
    k = np.array([r['tm'] for r in rows])
    n = np.array([r['n'] for r in rows])
    formats = np.array([r['set'] for r in rows])
    groups = [np.ones(len(rows), dtype=bool)]
    if robust:
        groups.extend(formats == s for s, count in Counter(formats).items() if count >= 50)

    def loss(pair):
        bands = band_indices(rows, cuts[pair])
        gaps = []
        for mask in groups:
            group = bands[mask]
            totals = np.bincount(group, weights=n[mask], minlength=3)
            if np.any(np.bincount(group, minlength=3) < 5):
                gaps.append(1.)
                continue
            easy, medium, hard = np.bincount(group, weights=k[mask], minlength=3) / totals
            # Pre-specified robustness sensitivity for both tails: look for a
            # 2-point buffer pooled, and measure the worst format separately.
            buffer = .02 if robust and mask is groups[0] else 0
            gaps.append(max(.750001 + buffer - easy, 0) + max(medium - .75, .30 - medium, 0)
                        + max(hard - (.299999 - buffer), 0))
        return (max(gaps), sum(gaps), -(pair[0] + 1 - pair[1]))
    return min(QUANTILES, key=loss)


def band_indices(rows, cuts):
    return np.array([0 if r['find'] > cuts[r['set']][1] else 2 if r['find'] < cuts[r['set']][0] else 1
                     for r in rows], dtype=int)


def outcomes_by_band(rows, predicted, rng):
    y = outcome_rows(rows)
    report = {}
    for i, band in enumerate(backtest.BANDS):
        ii = np.flatnonzero(predicted == i)
        if not len(ii):
            report[band] = {'puzzles': 0}
            continue
        k = np.array([rows[j]['tm'] for j in ii])
        n = np.array([rows[j]['n'] for j in ii])
        sampled = rng.integers(len(ii), size=(backtest.DRAWS, len(ii)))
        report[band] = {'puzzles': len(ii), 'answers': int(n.sum()), 'trophy_match': float(k.sum() / n.sum()),
                        'match_ci95': interval(k[sampled].sum(axis=1) / n[sampled].sum(axis=1)),
                        'puzzle_benchmark_agreement': float(np.mean([backtest.band_of(x) == band for x in k / n])),
                        'under_50': float(y[ii, 1].mean()), 'mean_score': float(y[ii, 2].mean() * 100),
                        'median_seconds': float(np.exp(np.nanmedian(y[ii, 3]))) if np.isfinite(y[ii, 3]).any() else None}
    return report


def windows(sid, opens_at_two=False):
    if sid == backtest.CUBE:
        return range(2, 10)
    return [2, 2, 3, 4, 5, 6, 7, 8] if opens_at_two else range(1, 9)


def split_mix(mix):
    easy, medium, hard = mix
    return ([0] * easy + [1] * (medium - 2) + [2] * (hard - 1), [1, 1, 2])


def supply_and_simulate(inventory, cuts, target, live, rng, empirical=None):
    report, banks, windows_by_set = {}, {}, {}
    for sid, rows in inventory.items():
        low, high = cuts[sid]
        counts = defaultdict(Counter)
        bank = defaultdict(lambda: np.zeros(101))

        for f, pick, mode, p, grades in rows:
            band = 0 if f > high else 2 if f < low else 1
            counts[pick, band][mode] += 1
            np.add.at(bank[pick, band], grades, p)
        opens_at_two = sid != backtest.CUBE and min(sum(counts[1, b].values()) for b in (1, 2)) < 16
        picks = tuple(windows(sid, opens_at_two))
        windows_by_set[sid] = picks
        report[sid] = {'opening_pick': picks[0], 'hard_cut': low, 'easy_cut': high, 'live': sid in live,
                       'counts_by_pick_and_band': {str(p): {b: dict(counts[p, i]) for i, b in enumerate(backtest.BANDS)}
                                                   for p in picks},
                       'mixes': {}}
        for mix in MIXES:
            early, late = split_mix(mix)
            missing = [(p, b) for pp, bands in ((picks[:5], early), (picks[5:], late))
                       for p in pp for b in sorted(set(bands)) if not counts[p, b]]
            report[sid]['mixes']['/'.join(map(str, mix))] = {
                'empty_pick_bands': [[p, backtest.BANDS[b]] for p, b in missing],
                'smallest_pick_band': min(sum(counts[p, b].values())
                    for pp, bands in ((picks[:5], early), (picks[5:], late)) for p in pp for b in set(bands))}
        banks[sid] = bank
    summaries = {}
    for mix in MIXES:
        label = '/'.join(map(str, mix))
        failures = [sid for sid in live if sid not in report or report[sid]['mixes'][label]['empty_pick_bands']]
        if failures:
            summaries[label] = {'formats_with_empty_pick_bands': failures}
            continue
        scores, by_format = [], {}
        early, late = split_mix(mix)
        for sid in live:
            draws = 12000
            orders = np.column_stack([rng.permuted(np.tile(b, (draws, 1)), axis=1) for b in (early, late)])
            total = np.zeros(draws)
            for slot, pick in enumerate(windows_by_set[sid]):
                for band in np.unique(orders[:, slot]):
                    mask = orders[:, slot] == band
                    if empirical is None:
                        dist = banks[sid][pick, int(band)]
                    else:
                        dist = empirical[sid == backtest.CUBE, slot >= 5, int(band)]
                    total[mask] += rng.choice(101, mask.sum(), p=dist / dist.sum())
            rounded = np.floor(total / 8 + .5)
            by_format[sid] = [float(x) for x in np.quantile(rounded, [.1, .5, .9])]
            scores.extend(rounded)
        q = np.quantile(scores, [.1, .5, .9])
        summaries[label] = {'mean': float(np.mean(scores)), 'p10_p50_p90': q.tolist(),
                            'distance_to_target': float(np.sqrt(np.mean((q - target['p10_p50_p90']) ** 2))),
                            'formats_with_empty_pick_bands': [], 'by_format': by_format}
    return report, summaries


def analyze(rows, inventory, target, live, fixed=False):
    rng = np.random.default_rng(backtest.SEED)
    eligible = [r for r in rows if r['eligible']]
    sorted_find = {sid: sorted(r[0] for r in rs) for sid, rs in inventory.items() if rs}
    cuts = {pair: {s: tuple(empirical_cut(v, q) for q in pair) for s, v in sorted_find.items()} for pair in QUANTILES}
    if fixed:
        return {'puzzles': len(rows), 'eligible_puzzles': len(eligible),
                'fixed_p20_p85': evaluate_quantiles(eligible, inventory, cuts, target, live, rng,
                                                    fixed=(.20, .85))}
    return {'puzzles': len(rows), 'eligible_puzzles': len(eligible),
            'predictive_comparison': predictive_comparison(rows, rng),
            'run_target_historical_daily': target,
            'pooled_calibration': evaluate_quantiles(eligible, inventory, cuts, target, live, rng),
            'format_robust_calibration': evaluate_quantiles(eligible, inventory, cuts, target, live, rng, robust=True)}


def evaluate_quantiles(eligible, inventory, cuts, target, live, rng, robust=False, fixed=None):
    full = fixed or fits_quantiles(eligible, cuts, robust)
    held, trained_cuts = np.empty(len(eligible), dtype=int), {}
    formats = np.array([r['set'] for r in eligible])
    by_format = {}
    for s in sorted(set(formats)):
        sel = formats == s
        pair = fixed or fits_quantiles([r for r, keep in zip(eligible, sel) if not keep], cuts, robust)
        trained_cuts[s] = list(pair)
        test = [r for r, keep in zip(eligible, sel) if keep]
        held[sel] = band_indices(test, cuts[pair])
        if len(test) >= 20:
            by_format[s] = outcomes_by_band(test, held[sel], rng)
    supply, simulation = supply_and_simulate(inventory, cuts[full], target, live, rng)
    histories = defaultdict(list)
    for row, band in zip(eligible, band_indices(eligible, cuts[full])):
        if row['rescored'] is None:
            continue
        cube = row['set'] == backtest.CUBE
        late = row['pick'] >= (7 if cube else 6)
        histories[cube, late, int(band)].append(row['rescored'] / row['n'])
    empirical = {}
    for cube in (False, True):
        for late in (False, True):
            for band in range(3):
                local = histories[cube, late, band]
                within_scope = histories[cube, False, band] + histories[cube, True, band]
                all_rows = within_scope + histories[not cube, False, band] + histories[not cube, True, band]
                if all_rows:
                    empirical[cube, late, band] = np.mean(local if len(local) >= 10 else
                                                         within_scope if len(within_scope) >= 10 else all_rows, axis=0)
    empirical_sim = None
    if len(empirical) == 12:
        _, empirical_sim = supply_and_simulate(inventory, cuts[full], target, live, rng, empirical)
    return {'selected_format_inventory_quantiles': list(full), 'training_quantiles_by_held_out_format': trained_cuts,
            'held_out_bands': outcomes_by_band(eligible, held, rng), 'held_out_bands_by_format': by_format,
            'supply': supply, 'simulation_one_format_uniform_j': simulation,
            'simulation_pack_one_picks_rescored': empirical_sim,
            'simulation_rescored_puzzles': sum(len(x) for x in histories.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--connection-file', type=Path, required=True)
    parser.add_argument('--scores', type=Path, required=True)
    parser.add_argument('--end', default='2026-12-03')
    parser.add_argument('--fixed-p20-p85', action='store_true')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    rows, peers, target, live = read(args.connection_file, args.end)
    joined, inventory = evidence(args.scores, rows, peers)
    # Eligibility uses the same historical-puzzle J vector as prediction.
    # Record it in memory, never in the report.
    if not joined or target['completed_runs'] == 0:
        raise ValueError('No comparable outcomes.')
    backtest.write(args.output, {'start_inclusive': backtest.START_DAY, 'end_exclusive': args.end,
        'answer_puzzles': len(rows), **analyze(joined, inventory, target, live, args.fixed_p20_p85)})


if __name__ == '__main__':
    main()
