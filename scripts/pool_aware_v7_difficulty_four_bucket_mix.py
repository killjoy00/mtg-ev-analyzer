#!/usr/bin/env python3
"""Compare eight-pick mixes on four exploratory v7 bands. Aggregates only."""
import argparse
from collections import Counter, defaultdict
from itertools import permutations, product
from pathlib import Path

import numpy as np

import pool_aware_v7_difficulty_band_study as bands
import pool_aware_v7_difficulty_backtest as backtest
import pool_aware_v7_difficulty_release as release

EASY, HARD, SPLIT, NORMAL = range(4)
NAMES = ('easy', 'hard', 'medium_split', 'medium_normal')
KEY = 'calibrated-tail-top-20'
TARGET_QUANTILES = [.10, .50, .90]
COLLAPSE = np.floor(np.arange(801) / 8 + .5).astype(int)


def compositions():
    for easy, hard in product(range(1, 4), range(3)):
        for split in range(1, 8 - easy - hard):
            yield easy, split, 8 - easy - hard - split, hard


def round_orders(mix):
    easy, split, normal, hard = mix
    orders = set(permutations([SPLIT] * split + [NORMAL] * normal + [HARD] * hard + [EASY] * easy))
    return sorted(order for order in orders if HARD not in order[:5] and EASY not in order[5:])


def thresholds(inventory, historical):
    x = np.array([r[1] for r in historical])
    formats = np.array([r[0] for r in historical])
    n, bad = (np.array([r[i] for r in historical]) for i in (2, 4))
    selected = np.full(len(x), -1, dtype=int)
    supply = {}
    for sid, pack_context in sorted(inventory.items()):
        held = formats == sid
        fit = bands.RiskFit([0, 1, 2, 3, 4]).fit(x[~held], n[~held], bad[~held])
        inv = pack_context[:, 1:]
        models = fit.predict(inv)
        easy = release.empirical_cut(sorted(inv[:, 1]), .85)
        expected = release.empirical_cut(sorted(inv[:, 0]), .20)
        hard = release.empirical_cut(sorted(models), .80)
        result = bands.rules(inv, easy, expected, models, models, hard)[KEY]
        counts = Counter(zip(pack_context[:, 0].astype(int), result))
        opens_at_two = sid != backtest.CUBE and min(counts[1, HARD],
                                                   counts[1, SPLIT] + counts[1, NORMAL]) < 16
        supply[sid] = (tuple(release.windows(sid, opens_at_two)), counts)
        if held.any():
            risk = fit.predict(x[held])
            selected[held] = bands.rules(x[held], easy, expected, risk, risk, hard)[KEY]
    if any(selected < 0):
        raise ValueError('Historical band assignment is incomplete.')
    return selected, supply


def score_distributions(historical, labels):
    groups = defaultdict(list)
    for row, label in zip(historical, labels):
        cube = row[0] == backtest.CUBE
        late = row[-2] >= (7 if cube else 6)
        groups[cube, late, label].append(row[-1])
    distributions = {}
    for cube, late, band in product((False, True), (False, True), range(4)):
        local = groups[cube, late, band]
        scope = groups[cube, False, band] + groups[cube, True, band]
        both = scope + groups[not cube, False, band] + groups[not cube, True, band]
        if not both:
            raise ValueError('A comparison band has no observations.')
        distributions[cube, late, band] = np.mean(local if len(local) >= 10 else
                                                  scope if len(scope) >= 10 else both, axis=0)
    return distributions


def resolve(picks, wanted, counts):
    used = Counter()
    actual, shortfalls = [], []
    minimum_raw = minimum_effective = 10**9
    fallbacks = 0
    for pick, band in zip(picks, wanted):
        available = counts[pick, band] - used[pick, band]
        minimum_raw = min(minimum_raw, available)
        if band == EASY and available < 1:
            band = SPLIT if counts[pick, SPLIT] > used[pick, SPLIT] else NORMAL
            available = counts[pick, band] - used[pick, band]
            fallbacks += 1
        minimum_effective = min(minimum_effective, available)
        if available < 1:
            shortfalls.append((pick, NAMES[band]))
        else:
            used[pick, band] += 1
        actual.append(band)
    return tuple(actual), minimum_raw, minimum_effective, fallbacks, shortfalls


def summary(pmf, target):
    pmf = pmf / pmf.sum()
    quantiles = np.searchsorted(np.cumsum(pmf), TARGET_QUANTILES)
    return {'quantiles': quantiles.tolist(),
            'mean': float(pmf @ np.arange(101)),
            'under_60_pct': 100 * float(pmf[:60].sum()),
            'target_rmse': float(np.sqrt(np.mean((quantiles - target) ** 2)))}


def compare(supply, distributions, target):
    cache = {}
    results = []
    for mix in compositions():
        orders = round_orders(mix)
        by_format, format_pmfs = {}, []
        for sid, (picks, counts) in sorted(supply.items()):
            resolved = [resolve(picks, order, counts) for order in orders]
            bands_used = Counter(b for b, _, _, _, missing in resolved if not missing)
            mixed = np.zeros(101)
            for actual, freq in bands_used.items():
                key = (sid == backtest.CUBE, tuple(sorted(actual[:5])), tuple(sorted(actual[5:])))
                if key not in cache:
                    mass = np.array([1.])
                    for i, band in enumerate(actual):
                        mass = np.convolve(mass, distributions[key[0], i >= 5, band])
                    cache[key] = np.bincount(COLLAPSE, weights=mass, minlength=101)
                mixed += cache[key] * freq
            if bands_used:
                format_pmfs.append(mixed / sum(bands_used.values()))
            by_format[sid] = {
                'opening_pick': picks[0],
                'minimum_requested_pool': min(y[1] for y in resolved),
                'minimum_after_easy_fallback': min(y[2] for y in resolved),
                'fallback_orders': sum(y[3] > 0 and not y[4] for y in resolved),
                'unfillable_orders': sum(bool(y[4]) for y in resolved),
                'shortfalls': sorted({shortfall for y in resolved for shortfall in y[4]}),
            }
        result = {'mix_easy_split_normal_hard': list(mix), 'orders_per_format': len(orders),
                  'supply': by_format}
        if len(format_pmfs) == len(supply):
            result.update(summary(np.mean(format_pmfs, axis=0), target))
        results.append(result)
    return results


def self_test():
    assert len(list(compositions())) == 36
    order = (EASY, EASY, SPLIT, NORMAL, NORMAL, SPLIT, NORMAL, HARD)
    assert order in round_orders((2, 2, 3, 1))
    picks = (2, 2, 3, 4, 5, 6, 7, 8)
    counts = Counter({(p, b): 10 for p, b in product(picks, range(4))})
    counts[2, EASY] = 1
    actual, raw, effective, fallbacks, missing = resolve(picks, order, counts)
    assert actual[:2] == (EASY, SPLIT) and (raw, effective, fallbacks, missing) == (0, 1, 1, [])
    counts[8, HARD] = 0
    assert resolve(picks, order, counts)[4] == [(8, 'hard')]
    pmf = np.zeros(101)
    pmf[80] = 1
    assert summary(pmf, [62, 82, 95])['quantiles'] == [80, 80, 80]
    bands.self_test()
    print('Four-bucket simulation contracts passed.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--connection-file', type=Path)
    parser.add_argument('--scores', type=Path)
    parser.add_argument('--end', default='2026-12-03')
    parser.add_argument('--output', type=Path)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        self_test()
    else:
        rows, peers, target, live = release.read(args.connection_file, args.end)
        inventory, joined = bands.read_evidence(args.scores, rows, peers, include_histograms=True)
        if sorted(inventory) != sorted(live) or len(joined) < 900:
            raise ValueError('The evaluation cohort has changed.')
        labels, supply = thresholds(inventory, joined)
        distributions = score_distributions(joined, labels)
        backtest.write(args.output, {
            'historical_target': target,
            'puzzles': len(joined),
            'answers': sum(r[2] for r in joined),
            'band_puzzles': {name: int((labels == i).sum()) for i, name in enumerate(NAMES)},
            'mixes': compare(supply, distributions, target['p10_p50_p90']),
        })
