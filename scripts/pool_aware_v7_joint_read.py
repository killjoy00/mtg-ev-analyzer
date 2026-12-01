#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: the single validation read, one format per job.

Every contender scores the same cohorts from ONE preparation of the
validation window (`research/V7-JOINT-ACCEPTANCE-HANDOFF.md`):

  prepare  refit.prepare(validation) once, the outcome labels and the
           Traditional cohorts (refit.traditional), kept in a private local
           file (mode 0600) that never leaves the runner;
  tables   J final tables (baseline + all residual training, validation,
           Traditional and the read-only production shadow) from those
           prepared cohorts;
  (fit)    `pool_aware_v7_joint_model.py --final` on those tables;
  measure  the frozen retrofit measurement (`combined.measure_stage`) on the
           same prepared cohorts, with the acceptance capture hook bound to
           J's final output, J's Premier-model Traditional predictions and the
           frozen retrofit development temperatures.

Each stage is its own process (memory). The read is refused unless both
configurations are frozen. No production writes; aggregates only leave the
runner.
"""
from __future__ import annotations

import argparse
import json
import os
import pickle
from pathlib import Path

import numpy as np

from pool_aware_archive import read_json, sha256

JOINT_CONFIG = Path('research/POOL-AWARE-V7-JOINT-CONFIG.json')


def require_frozen(config_path=JOINT_CONFIG):
    c = read_json(config_path)
    if c.get('protocol') != 'v7-joint-v1' or c.get('status') != 'frozen':
        raise SystemExit('joint configuration is not frozen: the validation read is blocked')
    import pool_aware_v7_combined as cb
    cb.load_config()   # raises unless the retrofit comparator is frozen
    return c


def write_private(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'wb') as h:
        pickle.dump(value, h, protocol=pickle.HIGHEST_PROTOCOL)


def load_private(path, sid):
    with open(path, 'rb') as h:
        v = pickle.load(h)
    if v.get('set') != sid or v['provenance']['phase'] != 'validation':
        raise ValueError('prepared read identity mismatch')
    return v


def prepare(sid, prior_folder, private):
    require_frozen()
    import pool_aware_skill_expansion as exp
    import pool_aware_skill_reviewed_validation as rv
    import pool_aware_statistical_validation as stat
    import pool_aware_v7_refit as refit
    prior = rv.frozen_prior(prior_folder, sid)
    manifest = exp.directory(sid) / 'manifest.json'
    e, o, metadata, draft_path, prov, model, ids, windows = refit.prepare(sid, manifest, prior, 'validation')
    if prov['phase'] != 'validation' or prov['set'] != sid:
        raise ValueError('validation preparation identity failure')
    outcomes = stat.selected_outcomes(draft_path, {r.source for r, _, _ in e + o})
    trad, te, to = refit.traditional(sid, model, metadata, prov['baseline_cutoff'], windows, ids)
    del model, ids
    write_private(private, {'set': sid, 'elite': e, 'ordinary': o, 'metadata': metadata, 'provenance': prov,
                            'windows': windows, 'outcomes': outcomes, 'traditional': (trad, te, to)})
    print(json.dumps({'set': sid, 'validation': {'elite': len(e), 'ordinary': len(o)},
                      'traditional': trad.get('status')}), flush=True)


def tables(sid, prior_folder, snapshot, snapshot_sha, output, private, production):
    require_frozen()
    import pool_aware_v7_joint_tables as jt
    v = load_private(private, sid)
    jt.tables(sid, prior_folder, snapshot, snapshot_sha, output, 'final', production, None, validation=v)


def traditional_predictions(joint_folder):
    """{(source, pick): (candidate names, chosen index, raw J probabilities)} from the final fit."""
    path = Path(joint_folder) / 'traditional-probabilities-J.npz'
    if not path.exists():
        return None
    with np.load(path, allow_pickle=False) as npz:
        z = {k: npz[k] for k in npz.files}   # decompress each array once, not per row
    if not (z['phase'] == 4).all():
        raise ValueError('Traditional export holds non-Traditional rows')
    off, cards, prob = z['cand_offsets'], z['card'], z['probability']
    out = {}
    for i, (d, k, c) in enumerate(zip(z['draft'], z['pick'], z['chosen'])):
        d = str(d)
        if not d.startswith('traditional:'):
            raise ValueError('Traditional row identity')
        key = (d[len('traditional:'):], int(k))
        if key in out:
            raise ValueError('duplicate Traditional row')
        out[key] = (tuple(map(str, cards[off[i]:off[i + 1]])), int(c), tuple(map(float, prob[off[i]:off[i + 1]])))
    return out


def measure(sid, a):
    c = require_frozen(a.config)
    import pool_aware_v7_combined as cb
    from pool_aware_v7_joint_acceptance import make_capture
    v = load_private(a.private, sid)
    final = read_json(a.joint / 'final.json')
    if final.get('set') != sid or final.get('phase') != 'final' or final['config']['name'] != c['recipe']['name']:
        raise ValueError('J final output identity mismatch')
    hook = make_capture(config_path=a.config, joint_folder=a.joint, retrofit_temperature_file=a.temperatures,
                        retrofit_temperature_sha256=sha256(a.temperatures),
                        output=a.acceptance / 'acceptance-input.json',
                        traditional_predictions=traditional_predictions(a.joint),
                        traditional_model_sha256=sha256(a.joint / 'fitted-parameters.npz'), lofo=None)
    trad, te, to = v['traditional']
    cb.measure_stage(sid, a.prior, a.fits, a.registry, a.reviewed, a.weights, a.snapshot, a.output,
                     prepared=(v['elite'], v['ordinary'], v['metadata'], v['provenance'], v['outcomes'], trad, te, to),
                     acceptance_capture=hook)


def shadow(sid, a):
    """Aggregate J production-shadow report; run before the private map is deleted."""
    c = require_frozen(a.config)
    import pool_aware_v7_joint_shadow as js
    v = load_private(a.private, sid)
    final = read_json(a.joint / 'final.json')
    if final.get('set') != sid or final.get('phase') != 'final':
        raise ValueError('J final output identity mismatch')
    if 'production_isolation' not in final:
        raise ValueError('J final output lacks fold isolation of the shadow')
    audit = read_json(a.tables_report)['production_shadow']
    scores = {}
    r = js.report(sid, a.joint / 'validation-probabilities-J.npz', a.private_output, v['metadata'], c, final,
                  read_json(a.policy), audit, scores_out=scores)
    if a.private_scores:
        fd = os.open(a.private_scores, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as h:
            json.dump({str(k): x for k, x in scores.items()}, h)
    r.update({'protocol': 'v7-joint-v1', 'phase': 'production-shadow', 'read_only': True,
              'tables_production_audit': audit, 'fold_isolation': final['production_isolation']})
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(r, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': sid, 'parity_complete': r['parity_complete'],
                      'modes': {m: x['counts'].get('scored') for m, x in r['modes'].items()}}), flush=True)


def self_test():
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        p = d / 'x.pkl'
        write_private(p, {'set': 'ktk', 'provenance': {'phase': 'validation'}})
        assert oct(p.stat().st_mode & 0o777) == '0o600'
        assert load_private(p, 'ktk')['set'] == 'ktk'
        try:
            load_private(p, 'mom')
            raise AssertionError('identity not enforced')
        except ValueError:
            pass
        np.savez(d / 'traditional-probabilities-J.npz', draft=np.array(['traditional:a', 'traditional:b']),
                 pick=np.array([1, 2]), chosen=np.array([0, 1]), phase=np.array([4, 4]),
                 cand_offsets=np.array([0, 2, 5]), card=np.array(['x', 'y', 'x', 'y', 'z']),
                 probability=np.array([.6, .4, .2, .3, .5]))
        t = traditional_predictions(d)
        assert t[('a', 1)] == (('x', 'y'), 0, (.6, .4)) and t[('b', 2)][0] == ('x', 'y', 'z')
    cfg = read_json(JOINT_CONFIG)
    if cfg.get('status') != 'frozen':
        try:
            require_frozen()
            raise AssertionError('unfrozen configuration accepted')
        except SystemExit:
            pass
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--stage', choices=('prepare', 'tables', 'measure', 'shadow'))
    p.add_argument('--set')
    p.add_argument('--config', type=Path, default=JOINT_CONFIG)
    for k in ('prior', 'private', 'snapshot', 'output', 'joint', 'temperatures', 'acceptance', 'fits', 'registry',
              'reviewed', 'weights', 'connection_file', 'policy', 'private_output', 'tables_report', 'private_scores'):
        p.add_argument('--' + k.replace('_', '-'), type=Path)
    p.add_argument('--snapshot-sha256')
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.stage == 'prepare':
        prepare(a.set, a.prior, a.private)
    elif a.stage == 'tables':
        production = (a.connection_file, a.policy, a.private_output) if a.connection_file else None
        tables(a.set, a.prior, a.snapshot, a.snapshot_sha256, a.output, a.private, production)
    elif a.stage == 'measure':
        measure(a.set, a)
    elif a.stage == 'shadow':
        shadow(a.set, a)


if __name__ == '__main__':
    main()
