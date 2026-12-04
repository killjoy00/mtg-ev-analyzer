#!/usr/bin/env python3
"""Evaluate proposed v7 run mixes. Only cohort and format aggregates are written."""
import argparse
from collections import Counter, defaultdict
from itertools import permutations, product
from pathlib import Path

import numpy as np

import pool_aware_v7_difficulty_backtest as backtest
import pool_aware_v7_difficulty_release as release

FIXED = [(2, 5, 1), (1, 4, 3)]
RANDOM = [(e, 8 - e - h, h) for e, h in product(range(1, 4), range(1, 3))]
QUANTILES = [0.10, 0.50, 0.90]
COLLAPSE = np.floor(np.arange(801) / 8 + .5).astype(int)


def label(mix):
    return '/'.join(map(str, mix))


def orders(bands):
    return sorted(set(permutations(bands)))


def allowed_orders(mix, random):
    if random:
        easy, _, hard = mix
        early = [0] * easy + [1] * (5 - easy)
        late = [1] * (3 - hard) + [2] * hard
    else:
        early, late = release.split_mix(mix)
    return [e + l for e, l in product(orders(early), orders(late))]


def resolve(picks, wanted, counts):
    used = Counter()
    actual = []
    min_raw, min_effective = 10**9, 10**9
    missing, fallbacks = [], 0
    for pick, band in zip(picks, wanted):
        available = counts[pick, band] - used[pick, band]
        min_raw = min(min_raw, available)
        if band == 0 and available == 0:
            band = 1
            available = counts[pick, band] - used[pick, band]
            fallbacks += 1
        min_effective = min(min_effective, available)
        if available < 1:
            missing.append((pick, backtest.BANDS[band]))
        else:
            used[pick, band] += 1
        actual.append(band)
    return tuple(actual), min_raw, min_effective, tuple(missing), fallbacks


def inventory_counts(inventory, cuts):
    result = {}
    for sid, rows in inventory.items():
        low, high = cuts[sid]
        counts = Counter()
        for f, pick, *_ in rows:
            counts[pick, 0 if f > high else 2 if f < low else 1] += 1
        opens_at_two = sid != backtest.CUBE and min(counts[1, 1], counts[1, 2]) < 16
        result[sid] = (tuple(release.windows(sid, opens_at_two)), counts)
    return result


def score_distributions(eligible, cuts):
    histories = defaultdict(list)
    for row, band in zip(eligible, release.band_indices(eligible, cuts)):
        if row['rescored'] is not None:
            cube = row['set'] == backtest.CUBE
            late = row['pick'] >= (7 if cube else 6)
            histories[cube, late, int(band)].append(row['rescored'] / row['n'])
    distributions = {}
    for cube, late, band in product((False, True), (False, True), range(3)):
        local = histories[cube, late, band]
        scope = histories[cube, False, band] + histories[cube, True, band]
        both = scope + histories[not cube, False, band] + histories[not cube, True, band]
        if not both:
            raise ValueError('Rescored comparison population is incomplete.')
        distributions[cube, late, band] = np.mean(local if len(local) >= 10 else
                                                  scope if len(scope) >= 10 else both, axis=0)
    return distributions, sum(len(rows) for rows in histories.values())


def evaluate(mixes, random, inventory, distributions):
    supply, results = {}, {label(mix): [] for mix in mixes}
    cache = {}
    for sid, (picks, counts) in sorted(inventory.items()):
        rows = []
        cube = sid == backtest.CUBE
        for mix in mixes:
            paths = allowed_orders(mix, random)
            resolved = [resolve(picks, order, counts) for order in paths]
            mixed = np.zeros(101)
            ok = [(bands, f) for bands, _, _, missing, f in resolved if not missing]
            for actual, repeats in Counter(bands for bands, _ in ok).items():
                key = (cube, tuple(sorted(actual[:5])), tuple(sorted(actual[5:])))
                if key not in cache:
                    mass = np.array([1.0])
                    for i, band in enumerate(actual):
                        mass = np.convolve(mass, distributions[cube, i >= 5, band])
                    cache[key] = np.bincount(COLLAPSE, weights=mass, minlength=101)
                mixed += cache[key] * repeats
            if ok:
                results[label(mix)].append(mixed / len(ok))
            rows.append({
                'mix': label(mix),
                'minimum_requested_pool': min(v[1] for v in resolved),
                'minimum_pool_after_easy_fallback': min(v[2] for v in resolved),
                'paths': len(paths),
                'falling_back_paths': sum(f > 0 for _, f in ok),
                'unfillable_paths': len(paths) - len(ok),
                'shortfalls': sorted({item for v in resolved for item in v[3]}),
            })
        supply[sid] = {'opening_pick': picks[0], 'compositions': rows}
    if any(len(formats) != len(inventory) for formats in results.values()):
        raise ValueError('At least one composition is unplayable for a complete format.')
    return supply, {k: np.mean(v, axis=0) for k, v in results.items()}


def summary(pmf, target):
    pmf = pmf / pmf.sum()
    q = np.searchsorted(np.cumsum(pmf), QUANTILES)
    return {'quantiles': q.tolist(), 'p90_minus_p10': int(q[2] - q[0]),
            'mean': float(pmf @ np.arange(101)),
            'target_rmse': float(np.sqrt(np.mean((q - target) ** 2)))}


def run(args):
    rows, peers, target, live = release.read(args.connection_file, args.end)
    joined, inventory = release.evidence(args.scores, rows, peers)
    # Use the same 28-format isolated cohort as the fixed-mix evaluation.
    formats = backtest.EXPECTED_FORMATS
    cuts = {}
    for sid in formats:
        vals = sorted(row[0] for row in inventory[sid])
        cuts[sid] = tuple(release.empirical_cut(vals, q) for q in (.20, .85))
    counts = inventory_counts({sid: inventory[sid] for sid in formats}, cuts)
    grades, rescored = score_distributions([r for r in joined if r['eligible']], cuts)
    fixed_supply, fixed = evaluate(FIXED, False, counts, grades)
    random_supply, random = evaluate(RANDOM, True, counts, grades)
    full = np.mean(list(random.values()), axis=0)
    q = target['p10_p50_p90']
    backtest.write(args.output, {
        'historical_target': target,
        'rescored_puzzles': rescored,
        'fixed': {k: summary(v, q) for k, v in fixed.items()},
        'random_uniform_counts': summary(full, q),
        'conditional_random_compositions': {k: summary(v, q) for k, v in random.items()},
        'fixed_supply': fixed_supply, 'random_supply': random_supply,
        'live_formats_outside_isolated_cohort': sorted(set(live) - set(formats)),
    })


def self_test():
    assert len(RANDOM) == 6
    picks = (2, 2, 3, 4, 5, 6, 7, 8)
    for mix in RANDOM:
        for order in allowed_orders(mix, True):
            assert order.count(0) == mix[0] and order.count(2) == mix[2]
            assert 2 not in order[:5] and 0 not in order[5:]
    counts = Counter({(pick, band): 10 for pick in picks for band in range(3)})
    counts[2, 0] = 1
    order = (0, 0, 1, 1, 1, 2, 1, 1)
    actual, minimum, effective, missing, fallbacks = resolve(picks, order, counts)
    assert actual[:2] == (0, 1) and minimum == 0 and effective == 1 and not missing and fallbacks == 1
    counts[2, 1] = 0
    assert resolve(picks, order, counts)[3] == ((2, 'medium'),)
    counts[6, 2] = 0
    assert resolve(picks, order, counts)[3] == ((2, 'medium'), (6, 'hard'))
    pmf = np.zeros(101)
    pmf[85] = 1
    assert summary(pmf, [62, 82, 95])['quantiles'] == [85, 85, 85]
    print('Random mix simulation contracts passed.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--connection-file', type=Path)
    parser.add_argument('--scores', type=Path)
    parser.add_argument('--end', default='2026-12-03')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--self-test', action='store_true')
    options = parser.parse_args()
    if options.self_test:
        self_test()
    else:
        run(options)
