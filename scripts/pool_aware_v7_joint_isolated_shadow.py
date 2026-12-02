#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: the J production shadow, outside the single read.

The stored Pack One puzzles never touch the validation window, so they are
scored in their own job (`pool-aware-v7-joint-isolated-shadow.yml`), which
can be re-run freely and cannot cost the one-shot read:

  tables  shadow-phase tables: the read's training rows (baseline + all
          residual) plus the stored puzzles, fold-isolated from their source
          drafts (pool_aware_v7_joint_tables.py --phase shadow);
  fit     the selected recipe, its fold refits and the scoring of every
          puzzle without its source draft (pool_aware_v7_joint_model.py --shadow);
  report  this module: the aggregate shadow report (pool_aware_v7_joint_shadow)
          and the private per-puzzle scores for the difficulty backtest, which
          runs next in the same job and uploads binned counts only.
Read-only production access; aggregates only leave the runner.
"""
from __future__ import annotations

import argparse
import json
import os
import pickle
from pathlib import Path

from pool_aware_archive import read_json


def report(sid, a):
    import pool_aware_v7_joint_shadow as js
    c = read_json(a.config)
    shadow = read_json(a.joint / 'shadow.json')
    if shadow.get('set') != sid or shadow.get('phase') not in ('shadow', 'shipped') \
            or shadow['config']['name'] != c['recipe']['name']:
        raise ValueError('shadow fit identity mismatch')
    with open(a.metadata, 'rb') as h:
        metadata = pickle.load(h)
    audit = read_json(a.tables_report)['production_shadow']
    scores = {}
    r = js.report(sid, a.joint / 'shadow-probabilities-J.npz', a.private_output, metadata, c, shadow,
                  read_json(a.policy), audit, scores_out=scores)
    fd = os.open(a.private_scores, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as h:
        json.dump({str(k): x for k, x in scores.items()}, h)
    r.update({'protocol': 'v7-joint-v1', 'phase': 'production-shadow' if shadow['phase'] == 'shadow' else 'shipped-shadow',
              'read_only': True, 'validation_opened': shadow['phase'] == 'shipped',
              'validation_in_training': shadow['phase'] == 'shipped',
              'tables_production_audit': audit, 'fold_isolation': shadow['production_isolation'],
              'map_b_status': c['map_b'].get('status', 'current')})
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(r, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': sid, 'parity_complete': r['parity_complete'],
                      'modes': {m: x['counts'].get('scored') for m, x in r['modes'].items()}}), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--set', required=True)
    p.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    for k in ('joint', 'metadata', 'private_output', 'private_scores', 'policy', 'tables_report', 'output'):
        p.add_argument('--' + k.replace('_', '-'), type=Path, required=True)
    a = p.parse_args()
    report(a.set, a)


if __name__ == '__main__':
    main()
