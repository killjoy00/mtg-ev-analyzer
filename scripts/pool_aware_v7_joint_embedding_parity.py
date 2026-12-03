#!/usr/bin/env python3
"""Issue #1863: the integrated final embedding path reproduces development.

Runs `pool_aware_v7_joint_model.fit_embedding` (the function the single read
calls) on a format's development tables and compares the held-out strong
per-draft losses, rank and ridge with the learned-synergy agent's development
output for the same format (run on an older model module). Development only.
"""
import argparse
import json
from pathlib import Path

import numpy as np

import pool_aware_v7_joint_model as j

ARM = 'J2-s1-embedding'


def parity(tables, agent, config, output, tolerance=1e-6):
    frozen = json.loads(Path(config).read_text())
    cfg = j.Config(**{**frozen['recipe'], 'embedding': True})
    t = j.Tables(tables)
    if t.validation.any() or t.production.any() or t.traditional.any():
        raise ValueError('development tables only')
    w, d, u, info, extra = j.fit_embedding(t, cfg)
    rows = (~t.train) & t.strong
    ids, loss, n, hits = j.per_draft(t, u, rows)
    ref = json.loads((Path(agent) / 'development.json').read_text())
    with np.load(Path(agent) / 'draft-losses.npz', allow_pickle=False) as z:
        rid, rloss, rn = z[ARM + '__ids'], z[ARM + '__loss'], z[ARM + '__n']
    if not (np.array_equal(ids, rid) and np.array_equal(n, rn)):
        raise ValueError('held-out draft pairing differs from the agent output')
    k = list(j.GRID).index(1.)
    gap = float(np.abs(loss - rloss).max())
    mean_gap = float((loss[:, k].sum() - rloss[:, k].sum()) / n.sum())
    sel = ref['arms'][ARM]['config']
    out = {'set': ref['set'], 'validation_opened': False, 'module_sha256': extra['module_sha256'],
           'rank': extra['rank'], 'ridge': extra['ridge'], 'agent_rank': sel['rank'], 'agent_ridge': sel['ridge'],
           'max_abs_draft_loss_gap': gap, 'mean_raw_loss_gap': mean_gap,
           'integrated_raw_loss': float(loss[:, k].sum() / n.sum()), 'agent_raw_loss': float(rloss[:, k].sum() / n.sum()),
           'pass': bool(extra['rank'] == sel['rank'] and extra['ridge'] == sel['ridge'] and abs(mean_gap) <= tolerance)}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    print(json.dumps(out), flush=True)
    if not out['pass']:
        raise SystemExit('integrated embedding path does not reproduce development')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path, required=True)
    p.add_argument('--agent', type=Path, required=True)
    p.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    parity(a.tables, a.agent, a.config, a.output)


if __name__ == '__main__':
    main()
