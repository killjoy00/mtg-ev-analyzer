#!/usr/bin/env python3
"""Embedding rank and ridge for a new set (issue #1728).

The shipped v7 refit (pool-aware-v7-joint-shipped-refit.yml) fits each format
at the rank and ridge frozen in research/POOL-AWARE-V7-JOINT-CONFIG.json
(`embedding_selection`). A new set has none. As in the selected-recipe
cold-start study (issue #1863, run 46652872867: every format, every data
limit, full inner grid), the set's own rank and ridge come from the full
inner grid of the frozen recipe on its training rows only
(pool_aware_v7_joint_embedding.fit_training: inner draft split, the stored
puzzles are never fitted). Everything else in the configuration is unchanged.

Writes the selection (aggregates only) and a derived configuration that adds
this one set to `embedding_selection`, for `pool_aware_v7_joint_model.py --shadow`.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import pool_aware_v7_joint_model as jm


def select(tables_path, config_path, output):
    config = json.loads(Path(config_path).read_text())
    if config.get('status') != 'frozen':
        raise ValueError('the joint configuration is not frozen')
    meta = json.loads(Path(str(tables_path)[:-4] + '.json').read_text())
    sid = meta['set']
    if meta.get('phase') != 'shipped':
        raise ValueError('a new set is selected on shipped-phase tables')
    if sid in config.get('embedding_selection', {}):
        raise ValueError(f'{sid} already has a frozen rank and ridge; this step is for new sets only')
    cfg = jm.Config(**config['recipe'])
    if not cfg.embedding:
        raise ValueError('the frozen recipe has no embedding stage')
    t = jm.Tables(tables_path)
    _, _, _, info, extra = jm.fit_embedding(t, cfg, None, fixed=None)
    if not extra['trials_converged']:
        raise RuntimeError('an inner grid trial did not converge')
    selection = {'rank': int(extra['rank']), 'ridge': float(extra['ridge'])}
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    report = {'protocol': 'v7-new-set-selection-v1', 'set': sid, 'selection': selection,
              'tables_sha256': meta['tables_sha256'],
              'config_sha256': hashlib.sha256(Path(config_path).read_bytes()).hexdigest(),
              'rank_grid': extra['rank_grid'], 'ridge_grid': extra['ridge_grid'], 'trials': extra['trials'],
              'inner_delta_vs_base': extra['inner_delta_vs_base'], 'inner_tune_strong': extra['inner_tune_strong'],
              'final_fit': info, 'module_sha256': extra['module_sha256']}
    (output / f'selection-{sid}.json').write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    derived = dict(config, embedding_selection={**config['embedding_selection'], sid: selection},
                   new_set_selection={sid: {'report': f'selection-{sid}.json', 'tables_sha256': meta['tables_sha256']}})
    (output / f'config-{sid}.json').write_text(json.dumps(derived, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': sid, 'selection': selection, 'trials': len(extra['trials'])}), flush=True)
    return report


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path, required=True)
    p.add_argument('--config', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    select(a.tables, a.config, a.output)


if __name__ == '__main__':
    main()
