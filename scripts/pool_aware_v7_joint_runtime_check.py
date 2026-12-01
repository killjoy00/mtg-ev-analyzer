#!/usr/bin/env python3
"""Issue #1863: fitting time and source leakage of the selected recipe (development tables).

The single read fits, per format, the selected recipe at its frozen rank and
ridge, one fold-isolated refit per training fold for the stored puzzles, and
the report-only plain J2-s1. This times those fits on the v4 development
tables (about 70% of the read's training residual), so the read can be
planned inside the 6-hour job limit, and measures on each fold's strong
training rows how much the full fit flatters them against the fit without
their fold (the in-sample advantage fold isolation removes). Development
tables only; the validation window is never opened. Aggregates only.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import time

import numpy as np

import pool_aware_v7_joint_model as j

CONFIG = Path('research/POOL-AWARE-V7-JOINT-CONFIG.json')


def check(tables, output, folds=range(j.FOLDS)):
    import pool_aware_v7_joint_embedding as emb
    c = json.loads(CONFIG.read_text())
    cfg = j.Config(**c['recipe'])
    sid = json.loads(Path(str(tables)[:-4] + '.json').read_text())['set']
    sel = c['embedding_selection'][sid]
    t = j.Tables(tables)
    if t.validation.any() or t.production.any() or t.traditional.any():
        raise ValueError('development tables only')
    out = {'set': sid, 'recipe': cfg.name, 'selection': sel, 'validation_opened': False, 'seconds': {}, 'folds': {}}
    t0 = time.time()
    w, d, u, info, extra = j.fit_embedding(t, cfg, fixed=(sel['rank'], sel['ridge']))
    out['seconds']['full_fit'] = time.time() - t0
    del d, u
    fold = j.training_fold(t)
    for k in folds:
        rows = t.train & t.strong & (fold == k)
        view, ci = j._embedding_view(t, rows)
        u_in = np.zeros(len(t.z['cand_card']))
        u_in[ci] = emb.EmbeddedDesign(view, cfg).score(w, extra['embedding_v'])
        del view
        t1 = time.time()
        u_out, info_k, _ = j.fold_fit_utilities(t, cfg, k, rows,
                                                embedding=(extra['embedding_w_base'], extra['embedding_v'], extra['ridge']))
        sec = time.time() - t1
        lin, lout = j.log_prob_chosen(t, u_in)[rows], j.log_prob_chosen(t, u_out)[rows]
        pin, pout = np.exp(lin), np.exp(lout)
        out['folds'][str(k)] = {'seconds': sec, 'converged': info_k['converged'], 'rows': int(rows.sum()),
                                'in_sample_log_loss_advantage': float(lin.mean() - lout.mean()),
                                'mean_abs_findability_change': float(np.abs(pin - pout).mean()),
                                'p95_abs_findability_change': float(np.quantile(np.abs(pin - pout), .95)),
                                'floor_crossings': int(((pin >= .12) != (pout >= .12)).sum())}
        print(json.dumps({'fold': k, **out['folds'][str(k)]}), flush=True)
    out['seconds']['fold_fits'] = sum(f['seconds'] for f in out['folds'].values())
    t2 = time.time()
    d0 = j.Design(t, j.Config(**c['report_only_comparison']['recipe']))
    _, info0 = d0.fit()
    out['seconds']['report_only_fit'] = time.time() - t2
    out['seconds']['total'] = sum(out['seconds'].values())
    out['training_rows'] = int(t.train.sum())
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': sid, 'seconds': out['seconds']}), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    check(a.tables, a.output)


if __name__ == '__main__':
    main()
