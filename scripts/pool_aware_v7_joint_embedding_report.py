#!/usr/bin/env python3
"""Post-run reporting only for issue #1863; never fits or selects a model.

Consumes the complete development artifacts from the existing frozen grid.
Reports pooled decisions and paired intervals, per-format deltas using the
scope-pooled temperatures (not per-format refitted temperatures), and all
inner-grid rank reversals above the owner-specified threshold.
"""
import argparse
import itertools
import json
from pathlib import Path

import numpy as np
import pool_aware_v7_joint_aggregate as agg
import pool_aware_v7_joint_embedding as emb

BASE = 'J2-s1'
ARM = emb.ARM
RANK_REVERSAL = .003


def rank_reversals(trials):
    expected = set(itertools.product(emb.RANKS, emb.RIDGES))
    observed = {(t['rank'], t['ridge']) for t in trials}
    if observed != expected or len(trials) != len(expected):
        raise ValueError('incomplete or duplicate frozen grid')
    if not all(t['fit']['converged'] and np.isfinite(t['inner_strong_log_loss']) for t in trials):
        raise ValueError('nonconverged/nonfinite grid cannot be reported as a result')
    lookup = {(t['rank'], t['ridge']): t for t in trials}
    flags = []
    for ridge in emb.RIDGES:
        for small, large in itertools.combinations(sorted(emb.RANKS), 2):
            a, b = lookup[small, ridge], lookup[large, ridge]
            delta = b['inner_strong_log_loss'] - a['inner_strong_log_loss']
            if delta > RANK_REVERSAL:
                flags.append(dict(ridge=ridge, smaller_rank=small, larger_rank=large,
                                  smaller_loss=a['inner_strong_log_loss'],
                                  larger_loss=b['inner_strong_log_loss'],
                                  delta=float(delta)))
    return flags


def report(folder, pooled_path, output):
    formats = agg.load(folder)
    if set(formats) != emb.SETS:
        raise ValueError('incomplete format coverage: ' + str(sorted(emb.SETS-set(formats))))
    pooled = json.loads(pooled_path.read_text())
    if (pooled.get('validation_opened') is not False
            or pooled.get('reference') != BASE or set(pooled['formats']) != emb.SETS):
        raise ValueError('wrong pooled development result')
    scopes = agg.scopes(formats)
    if pooled['scopes'] != scopes:
        raise ValueError('pooled scope membership mismatch')
    paths = {}
    for p in folder.rglob('development.json'):
        m = json.loads(p.read_text())
        paths[m['set']] = p.parent
    decisions = {}
    for scope, limit in [('strict', -.002), ('legacy', -.002), ('powered-cube', 0.)]:
        base, arm = (pooled['arms'][a][scope] for a in (BASE, ARM))
        grid = np.array(next(iter(formats.values()))[0]['grid'])
        for name, saved in [(BASE, base), (ARM, arm)]:
            rebuilt, _ = agg.pooled(formats, scopes[scope], name, grid)
            for key in ('decisions', 'log_loss_tempered', 'temperature_exponent'):
                if not np.isclose(rebuilt[key], saved[key], rtol=0, atol=1e-10):
                    raise ValueError('pooled result does not match source losses')
        delta = arm['log_loss_tempered'] - base['log_loss_tempered']
        decisions[scope] = dict(baseline=base['log_loss_tempered'],
                                challenger=arm['log_loss_tempered'], delta=delta,
                                ci95=arm['vs_'+BASE]['log_loss_delta_ci95'],
                                threshold=limit,
                                pass_bar=bool(delta < limit if scope != 'powered-cube' else delta <= limit),
                                decisions=arm['decisions'],
                                temperatures={BASE:base['temperature_exponent'],
                                              ARM:arm['temperature_exponent']})
    per_format, flags = [], []
    for s, (m, arms) in sorted(formats.items()):
        if set(arms) != {BASE, ARM}:
            raise ValueError('missing/unexpected arm: '+s)
        if not (paths[s] / ('holdout-probabilities-'+ARM+'.npz')).is_file():
            raise ValueError('missing holdout probability export: '+s)
        details = m['arms'][ARM]['selection_details']
        if details['converged'] is not True:
            raise ValueError('nonconverged final fit: '+s)
        rows = rank_reversals(details['trials'])
        flags.extend(dict(set=s, **r) for r in rows)
        scope = ('powered-cube' if s == agg.CUBE else
                 'strict' if m['evidence_class'] == 'strict_game_time' else 'legacy')
        grid = m['grid']
        aa = grid.index(decisions[scope]['temperatures'][ARM])
        bb = grid.index(decisions[scope]['temperatures'][BASE])
        raw = grid.index(1.)
        a, b = arms[ARM], arms[BASE]
        if not np.array_equal(a['ids'], b['ids']) or not np.array_equal(a['n'], b['n']):
            raise ValueError('unpaired outer holdout: '+s)
        n = int(a['n'].sum())
        ma, mb = a['loss'][:, aa].sum()/n, b['loss'][:, bb].sum()/n
        ci = agg.bootstrap(formats, [s], ARM, BASE, aa, bb,
                           np.random.default_rng(agg.SEED))['log_loss_delta_ci95']
        selected = details['selection']
        per_format.append(dict(set=s, scope=scope, eligible=s not in agg.SELECTABLE,
                               decisions=n, rank=selected['rank'], ridge=selected['ridge'],
                               baseline_tempered=float(mb), challenger_tempered=float(ma),
                               delta_tempered=float(ma-mb), ci95=ci,
                               delta_raw=float((a['loss'][:,raw]-b['loss'][:,raw]).sum()/n),
                               rank_reversal_count=len(rows)))
    passed = all(x['pass_bar'] for x in decisions.values())
    result = dict(phase='development', validation_opened=False, pooled=decisions,
                  clears_owner_bar=passed, per_format=per_format,
                  rank_reversals=flags, rank_reversal_threshold=RANK_REVERSAL,
                  probability_exports_present=len(per_format),
                  note='Format temperatures are the corresponding pooled scope temperatures; selectable-only formats are reported but excluded from pooled regular acceptance. Rank reversals are diagnostics, not evidence by themselves of optimizer failure. Intervals use fixed development-pooled temperatures.',
                  follow_up_proposal=(dict(rank_grid=list(emb.RANKS),
                                           ridge_grid=sorted(set(emb.RIDGES)|{.1,.3}),
                                           selection='inner training split only',
                                           status='proposed, not launched')
                                      if passed else None))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2, sort_keys=True)+'\n')
    lines = ['# Learned synergy: owner reporting', '',
             '| Scope | J2-s1 | Embedding | Delta (95% CI) | Pass |',
             '|---|---:|---:|---:|---|']
    for s, d in decisions.items():
        lines.append(f"| {s} | {d['baseline']:.6f} | {d['challenger']:.6f} | {d['delta']:+.6f} [{d['ci95'][0]:+.6f}, {d['ci95'][1]:+.6f}] | {d['pass_bar']} |")
    lines += ['', f"Owner bar: {'PASS' if passed else 'FAIL'}", '',
              '| Format | Scope | Eligible | Rank | Ridge | Tempered delta (95% CI) | Raw delta | Rank flags |',
              '|---|---|---|---:|---:|---:|---:|---:|']
    for r in per_format:
        lines.append(f"| {r['set']} | {r['scope']} | {r['eligible']} | {r['rank']} | {r['ridge']} | {r['delta_tempered']:+.6f} [{r['ci95'][0]:+.6f}, {r['ci95'][1]:+.6f}] | {r['delta_raw']:+.6f} | {r['rank_reversal_count']} |")
    lines += ['', '| Format | Ridge | Smaller rank | Larger rank | Inner loss increase |',
              '|---|---:|---:|---:|---:|']
    for r in flags:
        lines.append(f"| {r['set']} | {r['ridge']} | {r['smaller_rank']} | {r['larger_rank']} | {r['delta']:+.6f} |")
    lines += ['', f"Probability exports present: {len(per_format)}/31.",
              'No follow-up fit launched.']
    if passed:
        lines.append('Proposed follow-up only: add ridge 0.3 and 0.1; selection on inner training split only.')
    output.with_suffix('.md').write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines))
    return result


def self_test():
    trials = [dict(rank=k, ridge=r, inner_strong_log_loss=1., fit=dict(converged=True))
              for k, r in itertools.product(emb.RANKS, emb.RIDGES)]
    for t in trials:
        if t['rank'] == 8 and t['ridge'] == 1.:
            t['inner_strong_log_loss'] = .98
        if t['rank'] == 16 and t['ridge'] == 1.:
            t['inner_strong_log_loss'] = .996
    flags = rank_reversals(trials)
    assert len(flags) == 1 and flags[0]['smaller_rank'] == 8 and flags[0]['larger_rank'] == 16
    try:
        rank_reversals(trials[:-1])
    except ValueError:
        pass
    else:
        raise AssertionError('partial grid accepted')
    print('Rank reversal reporting contracts passed.')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input', type=Path)
    p.add_argument('--pooled', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--self-test', action='store_true')
    a = p.parse_args()
    if a.self_test:
        self_test()
    else:
        if not all((a.input, a.pooled, a.output)):
            p.error('--input, --pooled, and --output are required')
        report(a.input, a.pooled, a.output)
