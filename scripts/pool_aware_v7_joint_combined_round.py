#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`, combined confirmation round (development only).

Fits learned synergy plus recency weighting (J2-s1 + embedding + 14-day
normalised half-life, rank and ridge re-selected on the extended grid) with
the same function the single read calls (`fit_embedding`), on one format's v4
development tables, and scores the strong holdout. The new arm's per-draft
losses are joined to the round 5b arms of the same format (J2-s1 and
J2-s1-hl14-norm) after checking that the held-out drafts and decision counts
match exactly, so the pooled aggregate compares paired drafts.

`join` adds the arms of another per-format development artifact (the
learned-synergy agent's lower-ridge run) to a joined folder under the same
pairing check. The validation window is never opened.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

import pool_aware_v7_joint_model as j

ARM = 'J2-s1-embedding-hl14-norm'
RIDGES = (.1, .3, 1., 10., 30., 100.)
REFERENCE = 'J2-s1'
PARTS = ('ids', 'loss', 'n', 'hits')


def recipe():
    base = json.loads(Path('research/v7-joint-dev-round5b-drift-controls.json').read_text())
    arm = next(c for c in base if c['name'] == 'J2-s1-hl14-norm')
    if arm.get('half_life_days') != 14. or arm.get('weight_mode') != 'normalised':
        raise ValueError('round 5b recency arm changed')
    return j.Config(**{**arm, 'name': ARM, 'embedding': True, 'embedding_ridges': list(RIDGES)})


def read_folder(folder):
    folder = Path(folder)
    dev = json.loads((folder / 'development.json').read_text())
    if dev.get('validation_opened') is not False:
        raise ValueError('validation must not be opened in development')
    with np.load(folder / 'draft-losses.npz', allow_pickle=False) as z:
        arrays = {k: z[k] for k in z.files}
    return dev, arrays


def paired(arrays, arm, ids, n):
    return np.array_equal(arrays[f'{arm}__ids'], ids) and np.array_equal(arrays[f'{arm}__n'], n)


def write_folder(folder, dev, arrays):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(folder / 'draft-losses.npz', **arrays)
    (folder / 'development.json').write_text(json.dumps(dev, indent=2, sort_keys=True) + '\n')


def fit(tables, previous, output, fixed=None, export=False, reproduce=None):
    cfg = recipe()
    t = j.Tables(tables)
    if t.validation.any() or t.production.any() or t.traditional.any():
        raise ValueError('development tables only')
    dev, arrays = read_folder(previous)
    hold = (~t.train) & t.strong
    if not t.residual[hold].all():
        raise ValueError('holdout must be residual rows')
    w, d, u, info, extra = j.fit_embedding(t, cfg, fixed=fixed)
    ids, loss, n, hits = j.per_draft(t, u, hold)
    if not paired(arrays, REFERENCE, ids, n):
        raise ValueError('held-out drafts differ from round 5b')
    if reproduce is not None:
        # the same arm from an earlier run must be reproduced draft for draft
        # Same standard as the embedding parity check: identical drafts and
        # counts, pooled raw loss within 1e-6 per decision. Single drafts can
        # move more: tiny run-to-run numeric differences shift the
        # nonconvex optimizer's stopping point inside its tolerance.
        _, ref = read_folder(reproduce)
        k1 = list(j.GRID).index(1.)
        gap = float(np.abs(ref[f'{ARM}__loss'] - loss).max())
        pooled_gap = float((loss[:, k1].sum() - ref[f'{ARM}__loss'][:, k1].sum()) / n.sum())
        if not (np.array_equal(ref[f'{ARM}__ids'], ids) and np.array_equal(ref[f'{ARM}__n'], n)) or abs(pooled_gap) > 1e-6:
            raise ValueError(f'does not reproduce the earlier run (pooled gap {pooled_gap}, max per-draft gap {gap})')
        print(json.dumps({'reproduced': True, 'pooled_raw_gap': pooled_gap, 'max_per_draft_gap': gap}), flush=True)
        dev['reproduction'] = {'pooled_raw_gap': pooled_gap, 'max_per_draft_gap': gap}
    if export:
        Path(output).mkdir(parents=True, exist_ok=True)
        j.export_probabilities(t, u, Path(output) / f'holdout-probabilities-{ARM}.npz')
    for part, v in zip(PARTS, (ids, loss, n, hits)):
        arrays[f'{ARM}__{part}'] = v
    ev = j.evaluate(t, u, hold)
    keep = {k: v for k, v in extra.items()
            if k not in ('embedding_v', 'embedding_w_base', 'fold_fits', 'fold_row_log_prob', 'hold_design', 'tables')}
    dev['arms'][ARM] = {'config': {**j.asdict(cfg), 'embedding_ridges': list(RIDGES)}, 'fit': info,
                        'holdout_strong': ev, 'embedding': keep}
    dev['combined_round'] = {'arm': ARM, 'joined_from': 'round 5b', 'tables': str(tables),
                             'fixed_selection': None if fixed is None else {'rank': fixed[0], 'ridge': fixed[1]}}
    write_folder(output, dev, arrays)
    print(json.dumps({'set': dev['set'], 'arm': ARM, 'rank': extra['rank'], 'ridge': extra['ridge'],
                      'raw_log_loss': ev['log_loss'],
                      'raw_delta_vs_J2-s1': float((loss[:, list(j.GRID).index(1.)].sum()
                                                   - arrays[f'{REFERENCE}__loss'][:, list(j.GRID).index(1.)].sum())
                                                  / n.sum())}), flush=True)


def join(folder, other, output, arms):
    dev, arrays = read_folder(folder)
    odev, oarr = read_folder(other)
    if odev['set'] != dev['set']:
        raise ValueError('format mismatch')
    ids, n = arrays[f'{REFERENCE}__ids'], arrays[f'{REFERENCE}__n']
    for arm in arms:
        if f'{arm}__ids' not in oarr:
            raise ValueError(f'{arm} missing from {other}')
        if f'{arm}__ids' in arrays:
            raise ValueError(f'{arm} already joined')
        if not paired(oarr, arm, ids, n):
            raise ValueError(f'{arm}: held-out drafts differ')
        for part in PARTS:
            arrays[f'{arm}__{part}'] = oarr[f'{arm}__{part}']
        dev['arms'][arm] = odev['arms'].get(arm, {'joined': True})
    write_folder(output, dev, arrays)


def self_test():
    import tempfile
    cfg = recipe()
    assert cfg.embedding and cfg.half_life_days == 14. and cfg.weight_mode == 'normalised'
    assert tuple(cfg.embedding_ridges) == RIDGES and cfg.skill == 'H'
    with tempfile.TemporaryDirectory() as d:
        a, b = Path(d) / 'a', Path(d) / 'b'
        ids, n = np.array([3, 5]), np.array([2, 4])
        base = {'set': 'ktk', 'validation_opened': False, 'arms': {REFERENCE: {}}}
        write_folder(a, base, {f'{REFERENCE}__{p}': v for p, v in zip(PARTS, (ids, np.ones((2, 3)), n, n))})
        write_folder(b, {**base, 'arms': {'X': {'k': 1}}},
                     {f'X__{p}': v for p, v in zip(PARTS, (ids, np.zeros((2, 3)), n, n))})
        join(a, b, Path(d) / 'c', ['X'])
        dev, arr = read_folder(Path(d) / 'c')
        assert dev['arms']['X'] == {'k': 1} and (arr['X__loss'] == 0).all()
        write_folder(b, {**base, 'arms': {'X': {}}},
                     {f'X__{p}': v for p, v in zip(PARTS, (np.array([3, 6]), np.zeros((2, 3)), n, n))})
        try:
            join(a, b, Path(d) / 'e', ['X'])
            raise AssertionError('unpaired drafts accepted')
        except ValueError:
            pass
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--stage', choices=('fit', 'join'))
    p.add_argument('--tables', type=Path)
    p.add_argument('--previous', type=Path)
    p.add_argument('--other', type=Path)
    p.add_argument('--arms', nargs='*', default=[])
    p.add_argument('--output', type=Path)
    p.add_argument('--fixed-rank', type=int)
    p.add_argument('--fixed-ridge', type=float)
    p.add_argument('--export', action='store_true')
    p.add_argument('--reproduce', type=Path)
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.stage == 'fit':
        fixed = (a.fixed_rank, a.fixed_ridge) if a.fixed_rank else None
        fit(a.tables, a.previous, a.output, fixed, a.export, a.reproduce)
    elif a.stage == 'join':
        join(a.previous, a.other, a.output, a.arms)


if __name__ == '__main__':
    main()
