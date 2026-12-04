#!/usr/bin/env python3
"""Test gameplay definitions on the isolated v7 candidate. Output aggregates only."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.special import expit

import pool_aware_v7_difficulty_backtest as backtest
import pool_aware_v7_difficulty_release as release

POLICIES = ('expected-bottom-20', 'calibrated-expected-30', 'calibrated-tail-top-20',
            'calibrated-tail-30', 'calibrated-tail-35')
LABELS = ('easy', 'hard', 'medium', 'watch')
PERCENT_HARD = .30
CREDIBLE = .10
DRAWS = 2000
MIN_SAMPLE = 5


def pack_features(probabilities, grades, trophy):
    total = sum(probabilities)
    if grades[trophy] != 100 or total <= 0:
        raise ValueError('Invalid sealed grades.')
    p = [x / total for x in probabilities]
    downside = [x for x, grade in zip(p, grades) if grade < 50]
    safe = [x for x, grade in zip(p, grades) if grade >= 75 and x >= CREDIBLE]
    very_safe = [x for x, grade in zip(p, grades) if grade >= 90 and x >= CREDIBLE]
    return (sum(x * grade for x, grade in zip(p, grades)) / 100, probabilities[trophy],
            sum(downside), max(downside, default=0.), len(safe),
            float(len(very_safe) >= 3 and sum(very_safe) >= .75))


def read_evidence(path, rows, peers, include_histograms=False):
    use = defaultdict(list)
    inventory, puzzles = {}, []
    for row in rows:
        use[row['set']].append(row)
    for sid in backtest.EXPECTED_FORMATS:
        wanted = {pid for row in use[sid] for pid in [row['puzzle_id'], *peers[row['puzzle_id']]]}
        observed, packs = {}, []
        with (path / f'{sid}.jsonl').open() as source:
            for line in source:
                r = json.loads(line)
                probs, grades, trophy = r['probability'], r['grades'], r['trophy_index']
                if r['candidates'] < 4 or r['findability'] < backtest.FLOOR:
                    continue
                if probs[trophy] != r['findability']:
                    raise ValueError('Invalid sealed findability.')
                feature = pack_features(probs, grades, trophy)
                if r['pick'] <= (11 if sid == backtest.CUBE else 10):
                    packs.append((r['pick'], *feature))
                if r['puzzle_id'] in wanted:
                    observed[r['puzzle_id']] = (feature, tuple(zip(r['names'], grades)))
        inventory[sid] = np.asarray(packs, dtype=float)
        for row in use[sid]:
            item = observed.get(row['puzzle_id'])
            if item is None:
                found = {observed[pid] for pid in peers[row['puzzle_id']] if pid in observed}
                if len(found) != 1:
                    continue
                item = found.pop()
            choices = row['choices'] or {}
            per_card = [(choices.get(name, 0), grade) for name, grade in item[1]]
            n = row['n']
            if sum(c for c, _ in per_card) != n or sum(c for c, g in per_card if g == 100) != row['tm']:
                continue
            mistakes = [c for c, g in per_card if g < 50]
            good_choices = sum(c / n >= CREDIBLE for c, g in per_card if g >= 75)
            item_row = (sid, item[0], n, row['tm'], sum(mistakes), sum(c*g for c,g in per_card),
                        max(mistakes, default=0) / n >= CREDIBLE, good_choices >= 2)
            if include_histograms:
                histogram = np.bincount([grade for _, grade in per_card],
                                        weights=[count for count, _ in per_card], minlength=101)
                item_row += (row['pick'], histogram / n)
            puzzles.append(item_row)
    return inventory, puzzles


class RiskFit:
    def __init__(self, columns):
        self.columns = columns

    def fit(self, x, n, bad):
        raw = x[:, self.columns]
        self.mean = raw.mean(axis=0)
        self.std = np.maximum(raw.std(axis=0), .002)
        z = self.inputs(x)
        score = n.sum()
        penalty = np.array([0.] + [.02] * len(self.columns))
        def objective(w):
            linear = z @ w
            p = expit(linear)
            value = (n @ np.logaddexp(0, linear) - bad @ linear) / score + .5 * (penalty * w) @ w
            return value, z.T @ (n*p - bad) / score + penalty * w
        fit = minimize(objective, np.zeros(z.shape[1]), jac=True, method='L-BFGS-B',
                       options={'gtol': 1e-9, 'ftol': 1e-12})
        if not fit.success:
            raise ValueError('Risk estimate failed to converge.')
        self.weights = fit.x
        return self

    def inputs(self, x):
        z = (x[:, self.columns] - self.mean) / self.std
        return np.column_stack((np.ones(len(x)), z))

    def predict(self, x):
        # A pack with no card below 50 cannot yield an under-50 score.
        return np.where(x[:, 2] > 0, expit(self.inputs(x) @ self.weights), 0.)


def rules(x, easy_cut, expected_20, expected_risk, tail_risk, tail_80):
    definitions = [
        x[:, 0] < expected_20,
        expected_risk >= PERCENT_HARD,
        tail_risk > tail_80,
        tail_risk >= PERCENT_HARD,
        tail_risk >= .35,
    ]
    out = {}
    for name, selected in zip(POLICIES, definitions):
        hard = selected & (x[:, 2] > 0) & (x[:, 5] == 0)
        easy = ~hard & (x[:, 1] > easy_cut)
        medium = ~hard & ~easy & (x[:, 4] >= 2)
        out[name] = np.select([easy, hard, medium], [0, 1, 2], default=3)
    return out


def stratified_draws(formats):
    rng = np.random.default_rng(608557)
    return np.concatenate([rng.choice(ix, (DRAWS, len(ix)))
                           for sid in np.unique(formats)
                           if len(ix := np.flatnonzero(formats == sid))], axis=1)


def rate(sum_a, sum_b):
    return 100 * np.divide(sum_a, sum_b, where=sum_b > 0, out=np.full_like(sum_a, np.nan, dtype=float))


def estimate(mask, n, tm, bad, score, temptation, spread, boot=None):
    puzzles = int(mask.sum())
    if puzzles < MIN_SAMPLE:
        return {'puzzles': puzzles}
    answers = n[mask].sum()
    r = {'puzzles': puzzles, 'answers': int(answers),
         'under_50': 100 * float(bad[mask].sum()) / answers,
         'trophy_match': 100 * float(tm[mask].sum()) / answers,
         'mean_score': float(score[mask].sum()) / answers,
         'tempting_costly_pick_puzzles': 100 * float(temptation[mask].mean()),
         'two_safe_choices_players_considered_pct': 100 * float(spread[mask].mean()),
         'share_low_scores_captured': 100 * float(bad[mask].sum()) / bad.sum()}
    if boot is not None:
        in_band = mask[boot]
        counts = (n[boot] * in_band).sum(axis=1)
        losses = (bad[boot] * in_band).sum(axis=1)
        r['under_50_ci95'] = release.interval(rate(losses, counts)[counts > 0])
        r['capture_ci95'] = release.interval(rate(losses, bad[boot].sum(axis=1)))
    return r


def serve_counts(sid, inv, bands):
    # Count eligible rows. Distinct sources are validated at candidate staging.
    picks = inv[:, 0].astype(int)
    takes_first = all(((picks == 1) & (bands == band)).sum() >= 16 for band in (1, 2))
    opening = 2 if sid != backtest.CUBE and not takes_first else 1
    all_picks = range(2, 10) if sid == backtest.CUBE else range(opening, 9)
    counts = {name: int((bands == i).sum()) for i, name in enumerate(LABELS)}
    minima = {}
    for i, name in enumerate(LABELS[:3]):
        windows = list(all_picks)
        if name == 'easy':
            windows = windows[:4] if opening == 2 and sid != backtest.CUBE else windows[:5]
        minima[name] = min(int(((picks == p) & (bands == i)).sum()) for p in windows)
    return {'puzzles': int(len(picks)), 'bands': counts, 'minimum_per_pick_pool': minima}


def evaluate(inventory, rows):
    formats = np.array([r[0] for r in rows])
    x = np.array([r[1] for r in rows])
    n, tm, bad, score, temptation, spread = np.array([r[2:] for r in rows], dtype=float).T
    boot = stratified_draws(formats)
    estimates = {p: np.full(len(rows), -1, dtype=int) for p in POLICIES}
    model_p = np.zeros((2, len(rows)))
    supply = defaultdict(dict)
    all_masks = {}
    for sid, data in sorted(inventory.items()):
        held = formats == sid
        train = ~held
        expected = RiskFit([0]).fit(x[train], n[train], bad[train])
        tail = RiskFit([0, 1, 2, 3, 4]).fit(x[train], n[train], bad[train])
        inv = data[:, 1:]
        expected_inv, tail_inv = expected.predict(inv), tail.predict(inv)
        easy_cut = release.empirical_cut(sorted(inv[:, 1]), .85)
        e20 = release.empirical_cut(sorted(inv[:, 0]), .20)
        t80 = release.empirical_cut(sorted(tail_inv), .80)
        candidate_bands = rules(inv, easy_cut, e20, expected_inv, tail_inv, t80)
        for name, bands in candidate_bands.items():
            supply[name][sid] = serve_counts(sid, data, bands)
        if held.any():
            model_p[:, held] = [expected.predict(x[held]), tail.predict(x[held])]
            real = rules(x[held], easy_cut, e20, *model_p[:, held], t80)
            for name, bands in real.items():
                estimates[name][held] = bands
    if any((a < 0).any() for a in estimates.values()):
        raise ValueError('A historical format was not held out.')
    risk_loss = bad * (1-model_p)**2 + (n - bad) * model_p**2
    score_risk = {'expected_only': float(risk_loss[0].sum()/n.sum()),
                  'tail_aware': float(risk_loss[1].sum()/n.sum()),
                  'tail_minus_expected_brier_ci95': release.interval((risk_loss[1]-risk_loss[0])[boot].sum(axis=1)/n[boot].sum(axis=1))}
    for name, bands in estimates.items():
        def m(keep, draws=None):
            return estimate(keep, n, tm, bad, score, temptation, spread, draws)
        all_masks[name] = {'bands': {label: m(bands == i, boot) for i, label in enumerate(LABELS)},
                           'by_format': {sid: {label: m((bands == i) & (formats == sid)) for i,label in enumerate(LABELS)}
                                         for sid in np.unique(formats)},
                           'forgiving_near_ties': {label: m((bands == i) & (x[:, 5] == 1)) for i,label in enumerate(LABELS)},
                           'supply': supply[name]}
    baseline = estimates['expected-bottom-20'] == 1
    for name in POLICIES:
        new = estimates[name] == 1
        captured = bad * (new.astype(int) - baseline.astype(int))
        all_masks[name]['hard_capture_delta_pp_ci95'] = release.interval(100 * captured[boot].sum(axis=1)/bad[boot].sum(axis=1))
    return {'puzzles': len(rows), 'answers': int(n.sum()), 'under_50_total': int(bad.sum()),
            'risk_forecast': score_risk,
            'all_forgiving_near_ties': m(x[:, 5] == 1, boot), 'policies': all_masks}


FEATURES = ('expected_score_over_100', 'findability', 'under_50_probability', 'top_under_50_probability',
            'good_choices')


def final_fit(inventory, rows):
    """The released forecast: one fit on every format with Daily history (owner decision, 2026-12-04).

    Aggregates only: the standardisation, the weights, and per-format cut values on the isolated
    inventory (the 80th percentile of risk and the 85th percentile of findability), so the database
    rating can be checked against them.
    """
    x = np.array([r[1] for r in rows])
    n, _, bad = np.array([r[2:5] for r in rows], dtype=float).T
    tail = RiskFit([0, 1, 2, 3, 4]).fit(x, n, bad)
    cuts = {}
    for sid, data in sorted(inventory.items()):
        inv = data[:, 1:]
        risk = tail.predict(inv)
        cuts[sid] = {'eligible': int(len(inv)), 'hard_risk_p80': float(release.empirical_cut(sorted(risk), .80)),
                     'easy_findability_p85': float(release.empirical_cut(sorted(inv[:, 1]), .85))}
    return {'version': 'gameplay-risk-v1', 'features': list(FEATURES), 'mean': tail.mean.tolist(),
            'std': tail.std.tolist(), 'weights': tail.weights.tolist(), 'ridge': .02,
            'training': {'puzzles': len(rows), 'answers': int(n.sum()), 'under_50': int(bad.sum()),
                         'formats': sorted({r[0] for r in rows})},
            'rules': {'hard_quantile': .80, 'easy_quantile': .85, 'credible_probability': CREDIBLE,
                      'split_good_grade': 75, 'near_tie_grade': 90, 'near_tie_mass': .75, 'low_grade': 50},
            'cuts_on_isolated_inventory': cuts}


def self_test():
    near = pack_features([.33,.31,.30,.06], [95,93,100,20], 2)
    dangerous = pack_features([.60,.14,.10,.09,.07], [100,45,35,33,30], 0)
    safe = pack_features([.26,.25,.25,.24], [100,95,95,94], 0)
    assert near[4:] == (3, 1.)
    assert dangerous[4:] == (1, 0.)
    x = np.array([near, dangerous, safe])
    bands = rules(x, .68, .79, np.array([.40,.37,.40]), np.array([.40,.39,.40]), .35)
    assert bands['calibrated-tail-30'].tolist() == [2, 1, 2]
    r = RiskFit([0,1,2,3,4]).fit(x, np.array([100]*3), np.array([4,41,0]))
    assert r.predict(x)[2] == 0 and r.predict(x)[1] > r.predict(x)[0]
    print('Difficulty-definition contracts passed.')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--connection-file', type=Path)
    p.add_argument('--scores', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--end', default='2026-12-03')
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--fit', action='store_true', help='write the released forecast instead of the study')
    args = p.parse_args()
    if args.self_test:
        self_test()
    else:
        rows, peers, _, live = release.read(args.connection_file, args.end)
        inv, joined = read_evidence(args.scores, rows, peers)
        if sorted(live) != sorted(inv) or len(joined) < 900:
            raise ValueError('The evaluation cohort has changed.')
        backtest.write(args.output, final_fit(inv, joined) if args.fit else evaluate(inv, joined))
