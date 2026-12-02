#!/usr/bin/env python3
"""Issue #1863: end-to-end rehearsal of the single read on development data (review H4).

Runs the read job's own stages (`pool_aware_v7_joint_read.py` prepare, tables
and measure; the model's `--final` and `--report-only`) with the development
holdout standing in for the validation window, so the integration path
(prepared cohorts -> final tables -> J final fit -> retrofit measurement with
the acceptance capture -> report-only J2-s1) and MOM's runtime and memory are
exercised before the real read. The validation window and production are
never touched. Only these substitutions are made, all logged:

  1. `refit.prepare(..., 'validation')` returns the residual window's 30%
     development holdout (pool_aware_v7_context_stage_ab.split, as every
     development round) with a 'validation' window covering it; the residual
     window is shortened to end at the split cutoff, so the Traditional
     scan's "validation" cohort is the residual tail.
  2. The final tables' archive scan drops those holdout drafts (the real read
     never scans validation drafts).
  3. A frozen copy of the joint configuration (status 'frozen'; never
     committed) stands in for the owner's freeze.
  4. The retrofit's checks against its historical validation report cannot
     match on substitute data: a rehearsal copy of that report carries this
     run's Traditional coverage and no simulation, and the refit prediction
     parity check is disabled.
Numbers from a rehearsal are not evidence about v7 (the retrofit fits see the
holdout); only completion, identities and runtime are.
"""
from __future__ import annotations

import argparse
import copy
from datetime import timedelta
import json
from pathlib import Path
import pickle
import sys

from pool_aware_archive import read_json

SUBSTITUTIONS = []


def note(x):
    SUBSTITUTIONS.append(x)
    print(json.dumps({'rehearsal_substitution': x}), flush=True)


def frozen_copy(path):
    c = read_json('research/POOL-AWARE-V7-JOINT-CONFIG.json')
    c['status'] = 'frozen'
    c['rehearsal'] = 'development data in place of validation; not the owner freeze'
    Path(path).write_text(json.dumps(c, indent=2) + '\n')


def patch_frozen(read, config_path):
    import pool_aware_v7_combined as cb

    def require_frozen(config_path_arg=None):
        c = read_json(config_path)
        if c.get('status') != 'frozen':
            raise SystemExit('rehearsal configuration is not frozen')
        cb.load_config()
        return c
    read.require_frozen = require_frozen
    note('joint configuration: frozen rehearsal copy')


def patch_prepare():
    import pool_aware_v7_context_stage_ab as stage
    import pool_aware_v7_joint_tables as jt
    import pool_aware_v7_refit as refit
    original = refit.prepare

    def prepare(sid, manifest, prior=None, phase='residual'):
        if phase != 'validation':
            return original(sid, manifest, prior, phase)
        e, o, metadata, draft_path, prov, model, ids, windows = original(sid, manifest, prior, 'residual')
        _, test, split = stage.split(e, o)
        cutoff = jt.time_utc(split['cutoff_inclusive'])
        w = dict(windows)
        w['validation'] = (cutoff + timedelta(microseconds=1), windows['residual'][1])
        w['residual'] = (windows['residual'][0], cutoff)
        prov = {**prov, 'phase': 'validation', 'rehearsal_split': split}
        note({'validation': 'development holdout', 'cutoff': split['cutoff_inclusive'],
              'elite': len(test['elite']), 'control': len(test['control'])})
        return test['elite'], test['control'], metadata, draft_path, prov, model, ids, w
    refit.prepare = prepare


def patch_scan(private, sid):
    import pool_aware_v7_joint_tables as jt
    with open(private, 'rb') as h:
        v = pickle.load(h)
    holdout = {r.source for r, _, _ in v['elite'] + v['ordinary']}
    original = jt.load_sources

    def load_sources(*args, **kwargs):
        m, windows, files, cohort, cutoff = original(*args, **kwargs)
        kept = {d: x for d, x in cohort.items() if d not in holdout}
        note({'archive_scan_dropped_holdout_drafts': len(cohort) - len(kept)})
        return m, windows, files, kept, cutoff
    jt.load_sources = load_sources


def rehearsal_reviewed(private, real_folder, out_folder):
    import pool_aware_skill_reviewed_validation as rv
    with open(private, 'rb') as h:
        v = pickle.load(h)
    old = read_json(Path(real_folder) / 'report.json')
    new = copy.deepcopy(old)
    new['traditional_archive'] = v['traditional'][0]
    new['simulation'] = {'status': 'rehearsal: historical validation AUC parity not applicable'}
    Path(out_folder).mkdir(parents=True, exist_ok=True)
    (Path(out_folder) / 'report.json').write_text(json.dumps(new, indent=2) + '\n')
    rv.check_prediction = lambda *a, **k: None
    note('retrofit historical-report parity: Traditional coverage from this run, no simulated-AUC parity, '
         'refit prediction parity disabled')


def main():
    # allow_abbrev=False: the read's own --reviewed must not be taken as --reviewed-real
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument('--stage', choices=('frozen-copy', 'prepare', 'tables', 'measure'), required=True)
    p.add_argument('--config', type=Path, required=True)
    p.add_argument('--reviewed-real', type=Path)
    a, rest = p.parse_known_args()
    if a.stage == 'frozen-copy':
        frozen_copy(a.config)
        return
    import pool_aware_v7_joint_read as read
    patch_frozen(read, a.config)
    sys.argv = [sys.argv[0], '--stage', a.stage, '--config', str(a.config)] + rest
    args = dict(zip(rest[::2], rest[1::2]))
    if a.stage == 'prepare':
        patch_prepare()
    elif a.stage == 'tables':
        patch_scan(args['--private'], args['--set'])
    elif a.stage == 'measure':
        rehearsal_reviewed(args['--private'], a.reviewed_real, args['--reviewed'])
    read.main()
    print(json.dumps({'stage': a.stage, 'substitutions': SUBSTITUTIONS}), flush=True)


if __name__ == '__main__':
    main()
