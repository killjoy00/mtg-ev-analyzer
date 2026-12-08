#!/usr/bin/env python3
"""Run a v7 research stage for a new set (issue #1728, Star Trek).

The v7 research stages register their formats from research/v6-build-source-pins.json,
which must stay at the 31 v6 environments (v6 release verifiers count them), and
several of them are pinned byte for byte (research/pool-aware-candidate-lock-v1.json)
or by code hashes recorded in the prior reports of every existing format. So a
new set cannot be added by editing them.

This driver adds new sets at run time, before the stage modules are imported,
then runs the stage's own main():

    python scripts/v7_new_set_driver.py pool_aware_skill_expansion --stage inputs --set trk ...

Nothing else changes: the stage code, locks and existing pins stay as they are.
V7_NEW_SET_PINS names the effective pins written in the same run by
v7_new_set_sources.py from research/v7-new-set-source-pins.json.
"""
from __future__ import annotations

import importlib
import json
import os
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
STAGES = ('pool_aware_skill_expansion', 'pool_aware_skill_reviewed_validation',
          'pool_aware_v7_joint_tables')
PIN_FIELDS = ('url', 'sha256', 'compressed_bytes')


def new_set_pins(path=None):
    path = path or os.environ.get('V7_NEW_SET_PINS')
    if not path:
        raise RuntimeError('V7_NEW_SET_PINS must name the effective pins from v7_new_set_sources.py')
    path = Path(path)
    pins = json.loads(path.read_text(encoding='utf8'))
    for row in pins['sets']:
        for kind in ('source_archive', 'skill_source'):
            pin = row[kind]
            if any(not pin.get(k) for k in PIN_FIELDS) or len(pin['sha256']) != 64:
                raise ValueError(f"{row['id']}: incomplete {kind} pin")
            if pin.get('derivation', {}).get('event_type') != 'PremierDraft':
                raise ValueError(f"{row['id']}: {kind} must declare its PremierDraft derivation")
    return pins


def register(path=None):
    """Add the new sets to the research registries; returns their ids."""
    if any(name in sys.modules for name in STAGES if name != 'pool_aware_skill_expansion'):
        raise RuntimeError('register before importing any stage module')
    import pool_aware_restore as restore
    import pool_aware_skill_expansion as exp
    base = json.loads(restore.PINS.read_text(encoding='utf8'))
    new = new_set_pins(path)
    existing = {row['id'] for row in base['sets']}
    added = [row['id'] for row in new['sets']]
    if existing & set(added) or len(set(added)) != len(added):
        raise ValueError('a new-set pin repeats an existing or new environment')
    merged = Path(tempfile.mkdtemp(prefix='v7-new-set-')) / 'pins.json'
    merged.write_text(json.dumps(dict(base, sets=base['sets'] + new['sets'])), encoding='utf8')
    restore.PINS = merged          # read at call time by pool_aware_restore.prepare
    exp.PINS = merged
    for row in new['sets']:
        exp.SETS[row['id']] = row  # every stage derives its registry from this dict
    return added


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] not in STAGES:
        raise SystemExit('usage: v7_new_set_driver.py {' + ','.join(STAGES) + '} [stage arguments]')
    stage, rest = argv[0], argv[1:]
    register()
    module = importlib.import_module(stage)
    sys.argv = [f'{stage}.py', *rest]
    module.main()


if __name__ == '__main__':
    main()
