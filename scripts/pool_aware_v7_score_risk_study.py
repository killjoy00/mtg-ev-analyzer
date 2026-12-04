#!/usr/bin/env python3
"""Compare v7 difficulty definitions using only public-safe aggregates."""
import argparse
import csv
from collections import Counter, defaultdict
from itertools import product
from pathlib import Path

import numpy as np

import pool_aware_v7_difficulty_backtest as backtest
import pool_aware_v7_difficulty_release as release
import pool_aware_v7_random_mix_study as simulation


EASY_QUANTILE = .85
HARD_QUANTILE = .20
RISK_SENSITIVITIES = (.10, .15, .20, .25, .30)
PROBE_FLOORS = (15, 60, 65, 70, 75)
DECILES = np.arange(1, 10) / 10
MIN_PUBLIC_PUZZLES = 5
DRAWS = 2000
GRADE = np.arange(101)


def quantiles(values, qs):
    ranked = sorted(values)
    return [release.empirical_cut(ranked, q) for q in qs]


def breakdown(n, matches, low, earned, ratings, keep):
    puzzles = int(keep.sum())
    if puzzles < MIN_PUBLIC_PUZZLES:
        return {'puzzles': puzzles, 'answers': int(n[keep].sum())}
    count = float(n[keep].sum())
    return {'puzzles': puzzles, 'answers': int(count),
            'trophy_match_pct': 100 * float(matches[keep].sum()) / count,
            'mean_score': float(earned[keep].sum()) / count,
            'under_50_pct': 100 * float(low[keep].sum()) / count,
            'trophy_model_rating_mean': float(ratings[keep].mean()),
            'trophy_model_rating_range': [int(ratings[keep].min()), int(ratings[keep].max())]}


def label(f, e, easy_cut, hard_cut, policy):
    hard = f < hard_cut if policy == 'findability' else e < hard_cut
    return 2 if hard else 0 if f > easy_cut else 1


def subsample_indices(fmts):
    rng = np.random.default_rng(419734)
    return np.concatenate([rng.choice(ix, (DRAWS, len(ix)))
                           for sid in np.unique(fmts)
                           if len(ix := np.flatnonzero(fmts == sid))], axis=1)


def measure(policy, bands, n, matches, low, earned, ratings, fmts, boot):
    stats = {}
    low_boot = low[boot]
    for i, name in enumerate(backtest.BANDS):
        keep = bands == i
        b = breakdown(n, matches, low, earned, ratings, keep)
        b['share_of_all_under_50_pct'] = 100 * float(low[keep].sum()) / low.sum()
        boot_keep = keep[boot]
        b['under_50_ci95'] = release.interval(100 * (low_boot * boot_keep).sum(axis=1) /
                                              np.maximum(1, (n[boot] * boot_keep).sum(axis=1)))
        b['capture_ci95'] = release.interval(100 * (low_boot * boot_keep).sum(axis=1) /
                                             low_boot.sum(axis=1))
        stats[name] = b
    # Fit calibration only on outcomes from other formats, then evaluate the
    # predicted chance of scoring under 50 in the held-out format.
    predictions = np.zeros(len(n))
    for sid in np.unique(fmts):
        held = fmts == sid
        for i in range(3):
            train = (~held) & (bands == i)
            predictions[held & (bands == i)] = low[train].sum() / n[train].sum()
    brier = low * (1 - predictions) ** 2 + (n - low) * predictions ** 2
    return {'bands': stats, 'low_pick_brier_oof': float(brier.sum() / n.sum()),
            'by_format': {sid: {name: breakdown(n, matches, low, earned, ratings, (fmts == sid) & (bands == i))
                                for i, name in enumerate(backtest.BANDS)}
                          for sid in np.unique(fmts)}}, brier


def inventory_report(values, historical, expected, n, matches, low, earned, ratings):
    borders = quantiles(values, DECILES)
    inv_counts = np.bincount(np.searchsorted(borders, values, side='left'), minlength=10)
    result = {'puzzles': len(values), 'min_p10_p50_p90': [float(min(values)), *quantiles(values, (.1, .5, .9))],
              'max': float(max(values)), 'deciles': [], 'floor_probes': {}}
    for d in range(10):
        lo = min(values) if d == 0 else borders[d - 1]
        hi = borders[d] if d < 9 else max(values)
        keep = historical & (expected <= hi)
        if d:
            keep &= expected > lo
        result['deciles'].append({'decile': d + 1, 'expected_score_range': [float(lo), float(hi)],
                                  'inventory': int(inv_counts[d]),
                                  **breakdown(n, matches, low, earned, ratings, keep)})
    for floor in PROBE_FLOORS:
        count = int(np.count_nonzero(values < floor))
        result['floor_probes'][str(floor)] = {'inventory_below': count, 'inventory_below_pct': 100 * count / len(values),
                                             **breakdown(n, matches, low, earned, ratings, historical & (expected < floor))}
    return result


def score_distributions(rows, bands):
    histories = defaultdict(list)
    for row, band in zip(rows, bands):
        cube = row['set'] == backtest.CUBE
        late = row['pick'] >= (7 if cube else 6)
        histories[cube, late, band].append(row['rescored'] / row['n'])
    out = {}
    for cube, late, band in product((False, True), (False, True), range(3)):
        local = histories[cube, late, band]
        scope = histories[cube, False, band] + histories[cube, True, band]
        all_rows = scope + histories[not cube, False, band] + histories[not cube, True, band]
        out[cube, late, band] = np.mean(local if len(local) >= 10 else scope if len(scope) >= 10 else all_rows, axis=0)
    return out


def runs(formats, f_scores, e_scores, picks, rows, bands, easy, hard, target, prior_openings):
    counts_by_format = {}
    opens_at_two = []
    for sid in formats:
        counts = Counter()
        hard_mask = e_scores[sid] < hard[sid]
        easy_mask = (f_scores[sid] > easy[sid]) & ~hard_mask
        which = np.where(hard_mask, 2, np.where(easy_mask, 0, 1))
        for pick, band in zip(picks[sid], which):
            counts[pick, band] += 1
        # Single-set practice opens at P1P2 when P1P1 lacks 16 Medium
        # and 16 Hard sources. Available puzzle rows proxy source counts.
        at_two = sid != backtest.CUBE and min(counts[1, 1], counts[1, 2]) < 16
        if at_two:
            opens_at_two.append(sid)
        counts_by_format[sid] = (tuple(release.windows(sid, at_two)), counts)
    grades = score_distributions(rows, bands)
    out = {'opening_pick_two': opens_at_two,
           'changed_openings': sorted(set(opens_at_two) ^ set(prior_openings))}
    baseline = {simulation.label(m): [m] for m in simulation.FIXED}
    for name, mixes in {**baseline, 'random': simulation.RANDOM}.items():
        randomized = name == 'random'
        available, unavailable = {}, {}
        for sid, (windows, counts) in counts_by_format.items():
            missing = sorted({tuple(m) for mix in mixes for order in simulation.allowed_orders(mix, randomized)
                              for m in simulation.resolve(windows, order, counts)[3]})
            if missing:
                unavailable[sid] = missing
            else:
                available[sid] = (windows, counts)
        supply, pmfs = simulation.evaluate(mixes, randomized, available, grades)
        pmf = np.mean(list(pmfs.values()), axis=0)
        summaries = simulation.summary(pmf, target)
        summaries['conditional'] = {k: simulation.summary(v, target) for k, v in pmfs.items()}
        summaries['unfillable_formats'] = unavailable
        minima = {sid: min(c['minimum_pool_after_easy_fallback'] for c in x['compositions']) for sid, x in supply.items()}
        summaries['minimum_pools_by_format'] = minima
        summaries['formats_using_easy_fallback'] = [sid for sid, x in supply.items()
                                                    if any(c['falling_back_paths'] for c in x['compositions'])]
        summaries['formats_below_custom_source_count_proxy'] = [
            sid for sid, (w, c) in counts_by_format.items() if sid != backtest.CUBE
            and any(c[p, b] < 16 for p in w for b in (1, 2))]
        # Independent combined risk follows the same six uniform compositions
        # and weights formats equally. Report probability of any sub-50 pick.
        risk = []
        for sid, (w, c) in available.items():
            cube = sid == backtest.CUBE
            mixed_risk = []
            for mix in mixes:
                ordered_risks = []
                for wanted in simulation.allowed_orders(mix, randomized):
                    actual = simulation.resolve(w, wanted, c)[0]
                    ordered_risks.append(1 - np.prod([grades[cube, i >= 5, b][50:].sum()
                                                      for i, b in enumerate(actual)]))
                mixed_risk.append(np.mean(ordered_risks))
            risk.append(np.mean(mixed_risk))
        summaries['runs_with_any_under_50_pct'] = 100 * float(np.mean(risk))
        out[name] = summaries
    return out


def write_deciles(path, report):
    fields = ['scope', 'eligible_rows', 'min', 'p10', 'p50', 'p90', 'decile', 'band_lower', 'band_upper',
              'band_rows', 'observed_puzzles', 'recorded_picks', 'mean_map_b_score', 'under_50_pct',
              'trophy_match_pct', 'mean_displayed_trophy_rating', 'min_displayed_trophy_rating',
              'max_displayed_trophy_rating']
    with path.open('w', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(fields)
        for sid, inventory in report.items():
            for d in inventory['deciles']:
                writer.writerow([sid, inventory['puzzles'], *inventory['min_p10_p50_p90'], d['decile'],
                                 *d['expected_score_range'], d['inventory'], d['puzzles'], d['answers'],
                                 d.get('mean_score'), d.get('under_50_pct'), d.get('trophy_match_pct'),
                                 d.get('trophy_model_rating_mean'), *d.get('trophy_model_rating_range', [None, None])])


def run(args):
    answered, peers, target, live = release.read(args.connection_file, args.end)
    joined, full_inventory = release.evidence(args.scores, answered, peers)
    rows = [row for row in joined if row['eligible'] and row['rescored'] is not None]
    formats = backtest.EXPECTED_FORMATS
    if sorted(live) != sorted(formats):
        raise ValueError('The isolated and Live format scopes differ.')
    if len(rows) < 900:
        raise ValueError('Historical score cohort unexpectedly incomplete.')

    fmts = np.array([r['set'] for r in rows])
    find = np.array([r['find'] for r in rows])
    expected = np.array([100 * r['expected'] for r in rows])
    ratings = np.array([r['trophy_model_rating'] for r in rows])
    n = np.array([r['n'] for r in rows])
    matches = np.array([r['tm'] for r in rows])
    low = np.array([r['rescored'][:50].sum() for r in rows])
    earned = np.array([r['rescored'] @ GRADE for r in rows])
    boot = subsample_indices(fmts)

    inventory, finds, picks, old_openings = {}, {}, {}, []
    for sid in formats:
        values = full_inventory[sid]
        finds[sid] = np.array([r[0] for r in values])
        picks[sid] = np.array([r[1] for r in values])
        inventory[sid] = np.array([sum(p * g for p, g in zip(r[3], r[4])) / sum(r[3]) for r in values])
        # Release comparison uses score values as returned by the sealed evidence arrays.
        assert all(inventory[sid] > 0)
        old_hard = quantiles(finds[sid], (.20,))[0]
        old_easy = quantiles(finds[sid], (.85,))[0]
        if sid != backtest.CUBE and min(((picks[sid] == 1) & (finds[sid] < old_hard)).sum(),
                                        ((picks[sid] == 1) & (finds[sid] >= old_hard) & (finds[sid] <= old_easy)).sum()) < 16:
            old_openings.append(sid)
    easy = {s: quantiles(finds[s], (EASY_QUANTILE,))[0] for s in formats}
    old_hard = {s: quantiles(finds[s], (HARD_QUANTILE,))[0] for s in formats}
    risk_hard = {s: quantiles(inventory[s], RISK_SENSITIVITIES) for s in formats}

    old = np.array([label(f, e, easy[s], old_hard[s], 'findability') for s, f, e in zip(fmts, find, expected)])
    old_summary, old_brier = measure('findability', old, n, matches, low, earned, ratings, fmts, boot)
    sensitivity = {}
    for j, q in enumerate(RISK_SENSITIVITIES):
        hard = {s: cuts[j] for s, cuts in risk_hard.items()}
        new = np.array([label(f, e, easy[s], hard[s], 'score_risk') for s, f, e in zip(fmts, find, expected)])
        new_summary, new_brier = measure('score_risk', new, n, matches, low, earned, ratings, fmts, boot)
        cap_gain = low * ((new == 2).astype(int) - (old == 2).astype(int))
        new_summary['capture_gain_pp_ci95'] = release.interval(100 * cap_gain[boot].sum(axis=1) / low[boot].sum(axis=1))
        new_summary['brier_delta_ci95'] = release.interval((new_brier - old_brier)[boot].sum(axis=1) / n[boot].sum(axis=1))
        new_summary['absolute_cutoff_range'] = [float(min(hard.values())), float(max(hard.values()))]
        if q == HARD_QUANTILE:
            primary = new_summary
            mix_study = runs(formats, finds, inventory, picks, rows, new, easy, hard, target['p10_p50_p90'], old_openings)
        sensitivity[str(int(100 * q))] = {k: v for k, v in new_summary.items() if k != 'by_format'}

    inv = {'pooled': inventory_report(np.concatenate([inventory[s] for s in formats]), np.ones(len(n), dtype=bool),
                                     expected, n, matches, low, earned, ratings)}
    inv.update({sid: inventory_report(inventory[sid], fmts == sid, expected, n, matches, low, earned, ratings) for sid in formats})
    backtest.write(args.output, {'historical_puzzles': len(n), 'answers': int(n.sum()), 'under_50_total': int(low.sum()),
                                'old_findability_rule': old_summary, 'new_score_risk_primary': primary,
                                'score_risk_sensitivity': sensitivity, 'inventory': inv,
                                'historical_run_target': target, 'run_mix': mix_study})
    write_deciles(args.output.with_name('score-risk-by-format.csv'), inv)


def self_test():
    assert label(.27, 92, .8, .4, 'findability') == 2
    assert label(.27, 92, .8, 73, 'score_risk') == 1
    assert label(.40, 65, .8, 73, 'score_risk') == 2
    assert label(.90, 92, .8, 73, 'score_risk') == 0
    assert label(.90, 69, .8, 73, 'score_risk') == 2
    assert quantiles(range(1, 101), (.2, .85)) == [20, 85]
    simulation.self_test()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--connection-file', type=Path)
    parser.add_argument('--scores', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--end', default='2026-12-03')
    parser.add_argument('--self-test', action='store_true')
    options = parser.parse_args()
    self_test() if options.self_test else run(options)
