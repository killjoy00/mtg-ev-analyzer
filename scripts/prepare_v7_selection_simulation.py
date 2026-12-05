#!/usr/bin/env python3
"""Join study-local V7 snapshots and precompute bounded research weights."""

import argparse
from collections import Counter, defaultdict
import gzip
import json
from pathlib import Path

import numpy as np

from pool_aware_v7_corpus_scores import map_b
from pool_aware_v7_offer_study import METRICS, TAILS, Percentiles, measure
from pool_aware_v7_selection_skill import grading_summary


def slot(row):
    if row['band'] != 'medium':
        return row['band']
    return 'medium-split' if row['rating'] <= 64 else 'medium-normal'


def deck_land_gate(row):
    pick = row['pick_number']
    return (row['feature'] and (pick < 4 or row['deck'] is True)
            and (pick < 5 or row['land'] is False))


def key(set_id, event, source_hash, pick):
    return (set_id, event, source_hash, pick)


def read_scores(directory, set_id):
    result = {}
    file = directory / f'{set_id}.json.gz'
    if not file.is_file():
        return result
    with gzip.open(file, 'rt', encoding='utf-8') as source:
        for score in json.load(source).values():
            identity = key(set_id, score['event'], score['source_hash'], score['pick'])
            if identity in result:
                raise ValueError('Multiple frozen coefficient scores for one source decision.')
            result[identity] = score
    return result


def read_reference(directory):
    result = {}
    for file in sorted(directory.glob('*.json')):
        report = json.loads(file.read_text())
        for pick, row in report['picks'].items():
            result[report['set'], report['event'], int(pick)] = tuple(
                Percentiles(Counter(dict(row['reference_counts'][metric]))) for metric in METRICS)
    return result


def opportunity(pack, refs):
    if not refs:
        return None
    summary = []
    for value, ref in zip(pack, refs):
        if value is None or not ref.n:
            summary.append(None)
            continue
        lo, hi = ref.bounds(value)
        tails = [1. if lo >= threshold else 0. if hi <= threshold else (hi - threshold) / (hi - lo)
                 for threshold in TAILS]
        summary.append([value, (lo + hi) / 2, *tails])
    return summary


def names_and_scores(row, frozen, tau):
    ids, names, p = zip(*row['candidates'])
    trophy = ids.index(row['answer'])
    q = np.asarray(p, dtype=float)
    if abs(q[trophy] - row['findability']) > 5.00001e-7 or abs(q.sum() - 1) > 1e-4:
        raise ValueError('Serving findability or probability normalization differs from the inventory.')
    actual = map_b(p, trophy, tau)
    q /= q.sum()
    row['expected'] = float(q @ actual)
    row['under50'] = float(q[np.asarray(actual) < 50].sum())
    row['under25'] = float(q[np.asarray(actual) < 25].sum())
    if frozen:
        old = dict(zip(frozen['names'], frozen['strong_prob']))
        if (old == dict(zip(names, p)) and names[trophy] == frozen['trophy']):
            row['skill'] = {k: frozen[k] for k in
                            ('strong', 'ordinary', 'gap', 'gap_map_b', 'under_50', 'under_25', 'ordinary_trophy_probability')}
    return names


def compute_weights(rows, reference, offer_calibration='initial'):
    def opportunity_cell(row):
        base = (row['set_id'], row['event'], row['pick_number'])
        return base + (row['slot'],) if offer_calibration == 'slot-half' else base

    cells = defaultdict(list)
    for row in rows:
        if deck_land_gate(row) and not row.get('unrated_cards'):
            cells[opportunity_cell(row)].append(row)
    # A single penalty per decision. A measured top-decile excess of at least two
    # points in a populated reference and candidate cell is the experimental signal.
    enrichments = {}
    for cell, items in cells.items():
        ref = reference.get(cell[:3])
        if not ref or len(items) < 100:
            continue
        shares = []
        for j in range(len(METRICS)):
            tail = [r['opportunity'][j][2] for r in items if r['opportunity'] and r['opportunity'][j]]
            shares.append(float(np.mean(tail)) if len(tail) >= 100 and ref[j].n >= 500 else None)
        enrichments[cell] = shares
    by_slot = defaultdict(list)
    for row in rows:
        if row.get('skill') and row['slot'] in ('medium-normal', 'hard') and deck_land_gate(row):
            by_slot[row['set_id'], row['slot']].append(row['skill']['gap'])
    cuts = {cell: tuple(np.quantile(values, [.50, .95])) for cell, values in by_slot.items() if len(values) >= 100}
    for row in rows:
        shares = enrichments.get(opportunity_cell(row))
        penalty = 0.
        if shares and row['opportunity'] and not row.get('unrated_cards'):
            for share, offer in zip(shares, row['opportunity']):
                if share is not None and share >= .12 and offer:
                    penalty = max(penalty, (1 - max(.5, .10 / share)) * offer[2])
        row['offer_weight'] = 1 - (.5 if offer_calibration == 'slot-half' else 1.) * penalty
        cutoff = cuts.get((row['set_id'], row['slot']))
        row['skill_weight'] = 1.
        if cutoff and row.get('skill'):
            median, p95 = cutoff
            if p95 > max(0, median):
                row['skill_weight'] += .5 * float(np.clip(
                    (row['skill']['gap'] - max(0., median)) / (p95 - max(0., median)), 0, 1))


def summarize(rows):
    def describe(items):
        bank = [r for r in items if r.get('skill')]
        if not bank:
            return {'n': len(items), 'skill_n': 0}
        summaries = grading_summary([r['skill'] for r in bank])
        thresholds = [1, 2, 4, 6]
        summaries.update(n=len(items), skill_n=len(bank),
                         gap_at_least={str(n): float(np.mean([r['skill']['gap'] >= n for r in bank]))
                                       for n in thresholds})
        complete = [r for r in bank if r.get('opportunity') and all(r['opportunity'])]
        if len(complete) > 2:
            a = np.array([[r['skill']['gap'], r['opportunity'][0][1], r['opportunity'][1][1]] for r in complete])
            if np.all(a.std(axis=0) > 0):
                summaries['pearson_gap_vs_pack_percentiles'] = np.corrcoef(a.T)[0, 1:].tolist()
        return summaries

    groups = defaultdict(list)
    reward_groups = defaultdict(list)
    relationships = defaultdict(list)
    for row in rows:
        groups['all'].append(row)
        groups['slot/' + row['slot']].append(row)
        groups['set/' + row['set_id'] + '/' + row['event']].append(row)
        groups['pick/' + str(row['pick_number'])].append(row)
        groups['set-slot/' + row['set_id'] + '/' + row['slot']].append(row)
        groups['set-event-pick/' + '/'.join((row['set_id'], row['event'], str(row['pick_number'])))].append(row)
        if row.get('skill') and deck_land_gate(row):
            stratum = (row['set_id'], row['event'], row['slot'], row['pick_number'])
            reward_groups[stratum].append(row['skill'])
            if row.get('opportunity') and all(row['opportunity']):
                best, top_three = row['opportunity']
                relationships[stratum].append([row['skill']['gap'], best[1], top_three[1],
                                               best[2], top_three[2], 1 - row['offer_weight']])
    comparisons = defaultdict(list)
    for (_, _, band, _), items in reward_groups.items():
        if len(items) < 30:
            continue
        ranked = sorted(items, key=lambda v: v['gap'])
        top = max(1, len(items) // 10)
        groups_to_compare = ranked[:-top], ranked[-top:]
        comparisons[band].append([
            len(items), *[np.mean([r[field] for r in subset])
                          for subset in groups_to_compare for field in ('strong', 'ordinary', 'gap')],
        ])
    reward = {}
    for band, values in comparisons.items():
        a = np.asarray(values)
        reward[band] = dict(strata=len(a), n=int(a[:, 0].sum()),
                            rest_strong_ordinary_gap=np.average(a[:, 1:4], weights=a[:, 0], axis=0).tolist(),
                            top_decile_strong_ordinary_gap=np.average(a[:, 4:7], weights=a[:, 0], axis=0).tolist())
    metrics = ('score_gap', 'best_percentile', 'top_three_percentile',
               'best_top_decile', 'top_three_top_decile', 'offer_discount')
    association = {}
    for label in ('all', 'medium-normal', 'hard'):
        cells = [np.asarray(cell) for (_, _, band, _), cell in relationships.items()
                 if len(cell) >= 30 and (label == 'all' or label == band)]
        if cells:
            a = np.concatenate([cell - cell.mean(axis=0) for cell in cells])
            found = a.std(axis=0) > 0
            r = np.corrcoef(a[:, found].T)
            names = np.asarray(metrics)[found]
            association[label] = dict(
                n=len(a), strata=len(cells), metrics=names.tolist(), within_stratum_correlations=r.tolist())
    return dict(inventory={label: describe(items) for label, items in groups.items()},
                reward_vs_punishment=reward, opportunity_association=association)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--inventory', type=Path, required=True)
    p.add_argument('--reference', type=Path, required=True)
    p.add_argument('--skill', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--summary', type=Path, required=True)
    p.add_argument('--offer-calibration', choices=('initial', 'slot-half'), default='initial')
    a = p.parse_args()
    strength = {f.stem: {n: values[0] for n, values in json.loads(f.read_text())['cards'].items()}
                for f in Path('corpus/card-strength').glob('*.json')}
    tau = json.loads(Path('data/v7-difficulty-policy.json').read_text())['map_b_tau']['regular']
    reference = read_reference(a.reference)
    current_set, skills = None, {}
    rows = []
    with gzip.open(a.inventory, 'rt', encoding='utf-8') as source:
        meta = json.loads(next(source))
        for row in map(json.loads, source):
            sid, event, pick = row['set_id'], row['event'], row['pick_number']
            if pick > 8:
                continue
            if sid != current_set:
                current_set, skills = sid, read_scores(a.skill, sid)
            row['slot'] = slot(row)
            names = names_and_scores(row, skills.get(key(sid, event, row['source_draft_hash'], pick)), tau)
            pack, missing = measure(names, strength.get(sid, {}))
            row['opportunity'] = opportunity(pack, reference.get((sid, event, pick)))
            row['unrated_cards'] = missing
            row['offered'] = [card[0] for card in row.pop('candidates')]
            rows.append(row)
    compute_weights(rows, reference, a.offer_calibration)
    with gzip.open(a.output, 'wt', encoding='utf-8') as out:
        out.write(json.dumps(meta) + '\n')
        for row in rows:
            out.write(json.dumps(row, separators=(',', ':')) + '\n')
    a.summary.write_text(json.dumps(summarize(rows), indent=2) + '\n')


if __name__ == '__main__':
    main()
