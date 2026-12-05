#!/usr/bin/env python3
"""Build the aggregate research results from the three automated #1975 passes."""

import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
from statistics import median

import numpy as np

from pool_aware_v7_offer_study import METRICS


def chance_summary(rows, group):
    """Compare archive stage exposure, pooling exact within-stratum ranks."""
    out = {}
    for metric in METRICS:
        present = [r['metrics'][metric][group] for r in rows if r['metrics'][metric][group]['n']]
        n = sum(r['n'] for r in present)
        if not n:
            continue
        def average(value):
            return sum(value(r) * r['n'] for r in present) / n
        out[metric] = {
            'n': n, 'mean_strength_points': average(lambda r: r['mean_strength_points']),
            'mean_percentile': average(lambda r: r['mean_percentile']),
            'tails': {q: average(lambda r: r['tails'][q]['share']) for q in ('90', '95', '99')},
        }
    return out


def archive_report(source):
    reports = [json.loads(path.read_text()) for path in sorted(source.glob('*.json'))]
    fields = ('packs', 'trophy_packs', 'unrated', 'trophy_unrated')
    groups = defaultdict(list)
    cells = {}
    for item in reports:
        sid, event = item['set'], item['event']
        for pick, row in item['picks'].items():
            cells[f'{sid}/{event}/{pick}'] = {k: v for k, v in row.items() if k != 'reference_counts'}
            if int(pick) <= 8:
                for label in ('all', event, f'{event}/P1P{pick}', f'{sid}/{event}'):
                    groups[label].append(row)
    return {
        'archive_count': len(reports),
        'archive_bytes': sum(r['archive_bytes'] for r in reports),
        'scan_wall_seconds_sum': sum(r['seconds'] for r in reports),
        'scan_wall_seconds_median': median(r['seconds'] for r in reports),
        'scan_wall_seconds_max': max(r['seconds'] for r in reports),
        'groups': {label: ({k: sum(r[k] for r in rows) for k in fields} |
                           {g: chance_summary(rows, g) for g in ('strong', 'trophy')})
                   for label, rows in groups.items()},
        'cells': cells,
    }


def observed_report(rows, predicted):
    items = []
    skill_by_cell = predicted['inventory']
    for row in rows:
        key = f"set-event-pick/{row['set']}/PremierDraft/{row['pick']}"
        guess = skill_by_cell.get(key, {})
        if guess.get('skill_n', 0):
            items.append(dict(row, predicted_gap=guess['gap_map_b']['mean'], predictions=guess['skill_n']))
    result = {
        'observed_cells': len(rows), 'observed_decisions': sum(r['strong_n'] + r['ordinary_n'] for r in rows),
        'mean_observed_gap': float(np.mean([r['observed_gap'] for r in rows])),
        'compared_cells': len(items), 'by_cell': items,
    }
    if len(items) > 2:
        pair = np.asarray([[r['observed_gap'], r['predicted_gap']] for r in items])
        means = pair.mean(axis=0)
        result.update(compared_observed_gap=float(means[0]), compared_predicted_gap=float(means[1]),
                      correlation=float(np.corrcoef(pair.T)[0, 1]))
    return result


def paired_intervals(baseline, treatment, rng):
    common = sorted(set(a['day'] for a in baseline) & set(a['day'] for a in treatment))
    if not common:
        return {}
    by_baseline = {v['day']: v for v in baseline}
    by_treatment = {v['day']: v for v in treatment}
    metrics = {
        'top_decile_best': lambda r: r['opportunity'][0],
        'top_decile_top_three': lambda r: r['opportunity'][1],
        'strong_expected': lambda r: r['expected'],
        'findability': lambda r: r['findability'],
        'under_50': lambda r: r['under50'],
    }
    # Block resampling retains short-range effects of the 28-day repeat window.
    width = 28
    blocks = [common[i:i + width] for i in range(0, len(common), width)]
    sampling = rng.integers(0, len(blocks), size=(2000, len(blocks)))
    out = {}
    for name, get in metrics.items():
        scores = defaultdict(list)
        for i, days in enumerate(blocks):
            for day in days:
                a, b = get(by_baseline[day]), get(by_treatment[day])
                if a is not None and b is not None:
                    scores[i].append(b - a)
        lengths = np.array([len(scores[i]) for i in range(len(blocks))])
        sums = np.array([sum(scores[i]) for i in range(len(blocks))])
        if not lengths.sum():
            continue
        denominator = lengths[sampling].sum(axis=1)
        valid = denominator > 0
        means = sums[sampling].sum(axis=1)[valid] / denominator[valid]
        out[name] = dict(paired_days=int(lengths.sum()), mean=float(sums.sum() / lengths.sum()),
                         interval_95=np.quantile(means, [.025, .975]).tolist())
    return out


def write_skill_table(path, inventory):
    quantiles = ('p50', 'p75', 'p90', 'p95', 'p99')
    fields = ('strong', 'ordinary', 'gap', 'gap_map_b')
    with path.open('w', newline='', encoding='utf-8') as target:
        out = csv.writer(target)
        out.writerow(['group', 'eligible_puzzles', 'scored_puzzles'] +
                     [f'{field}_{stat}' for field in fields for stat in ('mean', *quantiles)] +
                     ['share_gap_at_least_6'])
        for group, row in sorted(inventory.items()):
            values = []
            for field in fields:
                if row.get(field):
                    values.extend(round(value, 4) for value in
                                  [row[field]['mean'], *row[field]['p50_p75_p90_p95_p99']])
                else:
                    values.extend([''] * 6)
            share = row.get('gap_at_least', {}).get('6')
            out.writerow([group, row['n'], row['skill_n'], *values,
                          round(share, 6) if share is not None else ''])


def write_availability_table(path, cells):
    with path.open('w', newline='', encoding='utf-8') as target:
        out = csv.writer(target)
        out.writerow(['set', 'event', 'pick', 'card', 'strong_offers', 'strong_packs',
                      'trophy_offers', 'trophy_packs', 'strong_share', 'trophy_share'])
        for key, row in cells.items():
            for card in row['availability_largest_changes']:
                out.writerow([*key.split('/'), card['card'], card['strong_packs'], row['packs'],
                              card['trophy_packs'], row['trophy_packs'], round(card['strong_share'], 6),
                              round(card['trophy_share'], 6)])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--archives', required=True, type=Path)
    p.add_argument('--skill', required=True, type=Path)
    p.add_argument('--simulations', required=True, type=Path)
    p.add_argument('--offer-sensitivity', type=Path)
    p.add_argument('--observed', required=True, type=Path)
    p.add_argument('--output', required=True, type=Path)
    p.add_argument('--skill-table', type=Path)
    p.add_argument('--availability-table', type=Path)
    a = p.parse_args()
    skill = json.loads(a.skill.read_text())
    simulations = json.loads(a.simulations.read_text())
    observed = json.loads(a.observed.read_text())
    rng = np.random.default_rng(1975)
    arms = simulations['results']
    if a.offer_sensitivity:
        extra = json.loads(a.offer_sensitivity.read_text())
        if ((extra['start'], extra['days']) != (simulations['start'], simulations['days'])
                or extra['results']['neutral'] != arms['neutral']):
            raise ValueError('The offer sensitivity needs the identical neutral comparison.')
        arms['offer_slot_half'] = extra['results']['offer']
    comparisons = {arm: {env: paired_intervals(arms['neutral'][env]['trace'], results['trace'], rng)
                         for env, results in mode.items()} for arm, mode in arms.items() if arm != 'neutral'}
    for mode in arms.values():
        for result in mode.values():
            del result['trace']
    report = dict(archives=archive_report(a.archives), skill=skill, simulations=simulations,
                  observed=observed_report(observed, skill), simulation_deltas=comparisons)
    a.output.write_text(json.dumps(report, indent=2) + '\n')
    if a.skill_table:
        write_skill_table(a.skill_table, skill['inventory'])
    if a.availability_table:
        write_availability_table(a.availability_table, report['archives']['cells'])


if __name__ == '__main__':
    main()
