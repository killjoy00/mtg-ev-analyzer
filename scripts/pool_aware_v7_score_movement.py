#!/usr/bin/env python3
"""Issue #1863: how far the shipped refit moved the stored-puzzle scores.

Compares two private corpus-score files (`pool_aware_v7_corpus_scores.py`)
for one format: the isolated shadow (the read's training rows) and the shipped
refit (validation window trained on too). Both score the same stored puzzles
fold-isolated. Output is aggregates only: matched puzzles, findability change,
grade changes, leader changes, crossings of the provisional findability floor,
and the coefficient change where the two parameter vectors are comparable.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def read(path):
    return {r['puzzle_id']: r for r in map(json.loads, Path(path).read_text().splitlines()) if r}


def movement(before, after, floor):
    common = sorted(set(before) & set(after))
    out = {'puzzles_before': len(before), 'puzzles_after': len(after), 'matched': len(common)}
    if not common:
        return out
    df, dg, changed, cards, leader, down, up = [], [], 0, 0, 0, 0, 0
    for pid in common:
        a, b = before[pid], after[pid]
        if a['names'] != b['names'] or a['trophy_index'] != b['trophy_index']:
            raise ValueError('stored payload differs between the two scorings')
        df.append(b['findability'] - a['findability'])
        t = a['trophy_index']
        for i, (x, y) in enumerate(zip(a['grades'], b['grades'])):
            if i != t:
                cards += 1
                changed += x != y
                dg.append(abs(y - x))
        leader += int(np.argmax(a['probability'])) != int(np.argmax(b['probability']))
        down += a['findability'] >= floor > b['findability']
        up += a['findability'] < floor <= b['findability']
    df, dg = np.abs(np.array(df)), np.array(dg, dtype=float)
    out.update({
        'findability_abs_change': {'mean': round(float(df.mean()), 5), 'p95': round(float(np.quantile(df, .95)), 5),
                                   'max': round(float(df.max()), 5)},
        'non_trophy_grades': {'cards': cards, 'changed_share': round(changed / max(cards, 1), 5),
                              'mean_abs_change': round(float(dg.mean()), 4) if cards else None,
                              'p95_abs_change': float(np.quantile(dg, .95)) if cards else None},
        'leader_changed_share': round(leader / len(common), 5),
        'floor': floor, 'crossed_floor_down': down, 'crossed_floor_up': up,
    })
    return out


def coefficients(before, after):
    with np.load(before, allow_pickle=False) as a, np.load(after, allow_pickle=False) as b:
        if 'w' not in a.files or 'w' not in b.files or a['w'].shape != b['w'].shape \
                or ('cards' in a.files and 'cards' in b.files and not np.array_equal(a['cards'], b['cards'])):
            return {'status': 'not_comparable', 'reason': 'parameter layouts differ (card set or shape)'}
        wa, wb = a['w'].astype(float), b['w'].astype(float)
        return {'status': 'compared', 'relative_l2_change': round(float(np.linalg.norm(wb - wa) / max(np.linalg.norm(wa), 1e-12)), 6),
                'max_abs_change': round(float(np.abs(wb - wa).max()), 6)}


def self_test():
    import tempfile
    rec = lambda pid, f, g, p: {'puzzle_id': pid, 'names': ['a', 'b', 'c'], 'trophy_index': 1, 'findability': f,
                                'grades': g, 'probability': p}
    before = {'p': rec('p', .13, [95, 100, 40], [.5, .13, .37]), 'q': rec('q', .5, [60, 100, 10], [.3, .5, .2])}
    after = {'p': rec('p', .11, [95, 100, 41], [.5, .11, .39]), 'q': rec('q', .5, [60, 100, 10], [.3, .5, .2]),
             'r': rec('r', .2, [1, 100, 1], [.4, .2, .4])}
    m = movement(before, after, .12)
    assert m['matched'] == 2 and m['crossed_floor_down'] == 1 and m['crossed_floor_up'] == 0
    assert m['non_trophy_grades']['cards'] == 4 and m['non_trophy_grades']['changed_share'] == .25
    assert m['leader_changed_share'] == 0
    try:
        movement(before, {'p': {**after['p'], 'trophy_index': 0}}, .12)
        raise AssertionError('payload mismatch accepted')
    except ValueError:
        pass
    with tempfile.TemporaryDirectory() as d:
        a, b, c = Path(d) / 'a.npz', Path(d) / 'b.npz', Path(d) / 'c.npz'
        np.savez(a, w=np.array([1., 2.]), cards=np.array(['x', 'y']))
        np.savez(b, w=np.array([1., 2.2]), cards=np.array(['x', 'y']))
        np.savez(c, w=np.array([1., 2., 3.]), cards=np.array(['x', 'y', 'z']))
        assert coefficients(a, b)['status'] == 'compared' and coefficients(a, c)['status'] == 'not_comparable'
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--set')
    p.add_argument('--before', type=Path, help='private corpus scores from the isolated shadow')
    p.add_argument('--after', type=Path, help='private corpus scores from the shipped refit')
    p.add_argument('--before-parameters', type=Path)
    p.add_argument('--after-parameters', type=Path)
    p.add_argument('--floor', type=float, default=.12, help='provisional findability floor (serving rules, part 2)')
    p.add_argument('--output', type=Path)
    a = p.parse_args()
    if a.self_test:
        return self_test()
    out = {'set': a.set, 'scores': movement(read(a.before), read(a.after), a.floor)}
    if a.before_parameters and a.after_parameters:
        out['coefficients'] = coefficients(a.before_parameters, a.after_parameters)
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    print(json.dumps(out), flush=True)


if __name__ == '__main__':
    main()
