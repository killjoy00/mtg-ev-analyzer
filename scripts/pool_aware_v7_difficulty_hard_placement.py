#!/usr/bin/env python3
"""Compare felt difficulty for the requested run lineups. Aggregate output only."""
import argparse
from itertools import product
from pathlib import Path

import numpy as np

import pool_aware_v7_difficulty_backtest as backtest
import pool_aware_v7_difficulty_band_study as bands
import pool_aware_v7_difficulty_four_bucket_mix as mix
import pool_aware_v7_difficulty_release as release

SCENARIOS = {
    'one_hard_late': ((2, 2, 3, 1), None),
    'two_hard_rounds_4_and_6': ((2, 2, 2, 2), (4, 6)),
    'two_hard_rounds_7_and_8': ((2, 2, 2, 2), (7, 8)),
}
PATTERNS = np.array(list(product((False, True), repeat=8)))


def orders(composition, fixed):
    from itertools import permutations

    if fixed is None:
        return mix.round_orders(composition)
    easy, split, normal, hard = composition
    if len(fixed) != hard:
        raise ValueError('The Hard placement and composition disagree.')
    choices = [mix.EASY] * easy + [mix.SPLIT] * split + [mix.NORMAL] * normal
    output = []
    for placement in sorted(set(permutations(choices))):
        iterator = iter(placement)
        order = tuple(mix.HARD if i in fixed else next(iterator) for i in range(1, 9))
        if mix.EASY not in order[5:]:
            output.append(order)
    return output


def metrics(prob, actual):
    weights = np.where(PATTERNS, prob, 1 - prob).prod(axis=1)
    hard = np.asarray(actual) == mix.HARD
    counts = PATTERNS.sum(axis=1)
    values = {
        'two_or_more_under_50_pct': (counts >= 2),
        'any_under_50_pct': (counts >= 1),
        'adjacent_under_50_pct': (PATTERNS[:, :-1] & PATTERNS[:, 1:]).any(axis=1),
        'under_50_in_rounds_7_or_8_pct': PATTERNS[:, -2:].any(axis=1),
        'two_hard_picks_under_50_pct': (PATTERNS[:, hard].sum(axis=1) >= 2),
    }
    return {name: 100 * float(weights @ mark) for name, mark in values.items()}


def evaluate(supply, grades):
    results = {}
    for name, (composition, fixed) in SCENARIOS.items():
        allowed = orders(composition, fixed)
        by_format = {}
        for sid, (picks, counts) in sorted(supply.items()):
            tallies = []
            fallbacks, shortfalls = 0, 0
            minimum = float('inf')
            for order in allowed:
                actual, raw, _, fallback, missing = mix.resolve(picks, order, counts)
                minimum = min(raw, minimum)
                if missing:
                    shortfalls += 1
                    continue
                fallbacks += bool(fallback)
                probs = np.array([grades[sid == backtest.CUBE, i >= 5, band][:50].sum()
                                  for i, band in enumerate(actual)])
                tallies.append(metrics(probs, actual))
            if not tallies:
                raise ValueError('A scenario has no playable orders in a format.')
            by_format[sid] = {
                'measures': {key: float(np.mean([row[key] for row in tallies])) for key in tallies[0]},
                'shortfall_orders': shortfalls, 'easy_fallback_orders': fallbacks,
                'minimum_pool': minimum,
            }
        results[name] = {
            'ordered_lineups_per_format': len(allowed), 'by_format': by_format,
            'pooled_measures': {key: float(np.mean([row['measures'][key] for row in by_format.values()]))
                                for key in next(iter(by_format.values()))['measures']},
        }
    return results


def self_test():
    for name, (composition, fixed) in SCENARIOS.items():
        for order in orders(composition, fixed):
            assert mix.EASY not in order[5:], name
            assert [order.count(label) for label in (mix.EASY,mix.SPLIT,mix.NORMAL,mix.HARD)] == list(composition)
            if fixed is not None:
                assert tuple(i for i, label in enumerate(order, 1) if label == mix.HARD) == fixed
    actual = (mix.EASY,)*6 + (mix.HARD,)*2
    outcome = metrics(np.array([0.,0.,0.,0.,0.,0.,.5,.5]), actual)
    assert outcome['two_or_more_under_50_pct'] == outcome['adjacent_under_50_pct'] == 25
    assert outcome['under_50_in_rounds_7_or_8_pct'] == 75
    print('Hard placement and repeated low score contracts passed.')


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
        rows, peers, _, live = release.read(args.connection_file, args.end)
        inventory, joined = bands.read_evidence(args.scores, rows, peers, include_histograms=True)
        if sorted(inventory) != sorted(live) or len(joined) < 900:
            raise ValueError('The evaluation cohort has changed.')
        labels, supply = mix.thresholds(inventory, joined)
        grades = mix.score_distributions(joined, labels)
        backtest.write(args.output, {'puzzles':len(joined), 'answers':sum(row[2] for row in joined),
                                      'scenarios': evaluate(supply, grades)})
