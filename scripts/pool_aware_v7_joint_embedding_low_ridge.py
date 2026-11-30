#!/usr/bin/env python3
"""Predeclared lower-ridge arm (protocol dc16676a). Development only.

The original embedding module is unchanged. The only fitting changes are
the arm name and the extra two ridge values. Refit all 18 trials per format
on the same training folds, with the original seeds and optimizer. The
comparison path reads only the completed development artifacts.
"""
import argparse
from collections import Counter
import itertools
import json
from pathlib import Path
import sys

import numpy as np
import pool_aware_v7_joint_embedding as emb
import pool_aware_v7_joint_aggregate as agg

BASE = 'J2-s1'
OLD = 'J2-s1-embedding'
ARM = 'J2-s1-embedding-low-ridge'
RANKS = (4, 8, 16)
OLD_RIDGES = (1., 10., 30., 100.)
RIDGES = (.1, .3, 1., 10., 30., 100.)
FLAG_THRESHOLD = .003


def require(condition, message):
    if not condition:
        raise ValueError(message)


def configure():
    require(emb.ARM == OLD and emb.RANKS == RANKS and emb.RIDGES == OLD_RIDGES
            and emb.SEED == 186329, 'unexpected original fitting module')
    emb.ARM = ARM
    emb.RIDGES = RIDGES


def grid_report(details, ridges):
    require(details.get('converged') is True and details.get('validation_opened') is False,
            'nonconverged fit or nondevelopment report')
    require(tuple(details['rank_grid']) == RANKS and tuple(details['ridge_grid']) == ridges,
            'unexpected rank/ridge grid')
    trials = details['trials']
    lookup = {(x['rank'], x['ridge']): x for x in trials}
    expected = set(itertools.product(RANKS, ridges))
    require(len(trials) == len(expected) and set(lookup) == expected, 'incomplete or duplicate grid')
    require(all(x['fit']['converged'] and np.isfinite(x['inner_strong_log_loss']) for x in trials),
            'nonconverged inner trial')
    best = min(trials, key=lambda x: (x['inner_strong_log_loss'], x['rank'], -x['ridge']))
    selection = details['selection']
    require((best['rank'], best['ridge'], best['inner_strong_log_loss']) ==
            (selection['rank'], selection['ridge'], selection['inner_strong_log_loss']),
            'selection must be the inner-training argmin')
    return lookup, selection


def reversals(lookup, ridges):
    flags = []
    for ridge in ridges:
        for a, b in itertools.combinations(RANKS, 2):
            x, y = lookup[a, ridge]['inner_strong_log_loss'], lookup[b, ridge]['inner_strong_log_loss']
            if y - x > FLAG_THRESHOLD:
                flags.append(dict(ridge=ridge, smaller_rank=a, larger_rank=b,
                                  smaller_loss=x, larger_loss=y, delta=float(y-x)))
    return flags


def artifact_paths(folder):
    result = {}
    for p in folder.rglob('development.json'):
        meta = json.loads(p.read_text())
        require(meta['set'] not in result, 'duplicate artifact directory')
        result[meta['set']] = p.parent
    return result


def compare(new_dir, old_dir, output):
    new, old = agg.load(new_dir), agg.load(old_dir)
    require(set(new) == set(old) == emb.SETS, 'all 31 unique formats required in both arms')
    new_paths, old_paths = artifact_paths(new_dir), artifact_paths(old_dir)
    formats, selections, flags, shared_diffs = {}, {}, [], []
    grid = None
    for s in sorted(emb.SETS):
        m, n = new[s]
        o, d = old[s]
        require(set(n) == {BASE, ARM} and set(d) == {BASE, OLD}, 'unexpected arms: '+s)
        require(m['tables_sha256'] == o['tables_sha256'] and m['grid'] == o['grid']
                and m['evidence_class'] == o['evidence_class'], 'table/grid/evidence mismatch: '+s)
        require(m['validation_opened'] is False and o['validation_opened'] is False,
                'nondevelopment data')
        require(m['arms'][ARM]['config']['base'] == o['arms'][OLD]['config']['base'],
                'base recipe mismatch: '+s)
        for k in ('ids','n','loss','hits'):
            require(np.array_equal(n[BASE][k], d[BASE][k]), 'official J2-s1 parity failure: '+s+' '+k)
        for a in (n[ARM], d[OLD]):
            for k in ('ids','n'):
                require(np.array_equal(a[k], n[BASE][k]), 'unpaired holdout: '+s)
        for p, arm in ((new_paths[s], ARM), (old_paths[s], OLD)):
            require((p/('holdout-probabilities-'+arm+'.npz')).is_file(), 'missing probabilities: '+s+' '+arm)
        nd, od = m['arms'][ARM]['selection_details'], o['arms'][OLD]['selection_details']
        nl, ns = grid_report(nd, RIDGES)
        ol, os = grid_report(od, OLD_RIDGES)
        for k in ('inner_fit_rows', 'inner_tune_strong'):
            require(nd[k] == od[k], 'inner split count mismatch: '+s)
        for k in ('gradient_tolerance','strict_gradient_tolerance','objective_change_tolerance','objective_change_window'):
            require(nd[k] == od[k], 'optimizer threshold mismatch: '+s)
        require(ns['inner_strong_log_loss'] <= min(nl[k]['inner_strong_log_loss'] for k in ol) + 1e-12,
                'expanded grid selection not optimal on training: '+s)
        differences = [abs(nl[k]['inner_strong_log_loss'] - ol[k]['inner_strong_log_loss']) for k in ol]
        shared_diffs.append(dict(set=s, max_abs_inner_loss_difference=float(max(differences)),
                                 inner_baseline_abs_difference=abs(nd['inner_baseline_strong_log_loss']-od['inner_baseline_strong_log_loss'])))
        fs = reversals(nl, RIDGES)
        flags.extend(dict(set=s, **f) for f in fs)
        selections[s] = dict(rank=ns['rank'], ridge=ns['ridge'], previous_rank=os['rank'],
                             previous_ridge=os['ridge'], inner_loss=ns['inner_strong_log_loss'],
                             previous_inner_loss=os['inner_strong_log_loss'], rank_reversal_count=len(fs))
        formats[s] = (m, {BASE:n[BASE], OLD:d[OLD], ARM:n[ARM]})
        if grid is None:
            grid = np.array(m['grid'])
        require(np.array_equal(grid, m['grid']), 'grid mismatch: '+s)

    scopes = agg.scopes(formats)
    pooled = {}
    rng = np.random.default_rng(agg.SEED)
    for scope in ('strict','legacy','powered-cube','regular'):
        sets = scopes[scope]
        metrics, indices = {}, {}
        for arm in (BASE, OLD, ARM):
            metrics[arm], indices[arm] = agg.pooled(formats, sets, arm, grid)
        def delta(ref):
            change = metrics[ARM]['log_loss_tempered'] - metrics[ref]['log_loss_tempered']
            ci = agg.bootstrap(formats, sets, ARM, ref, indices[ARM], indices[ref], rng)
            return dict(delta=change, ci95=ci['log_loss_delta_ci95'])
        base_delta, old_delta = delta(BASE), delta(OLD)
        limit = 0. if scope == 'powered-cube' else -.002
        accepted = (base_delta['delta'] <= limit if scope == 'powered-cube' else base_delta['delta'] < limit)
        pooled[scope] = dict(metrics=metrics, vs_J2_s1=base_delta, vs_ridge1_floor=old_delta,
                             pass_bar=bool(accepted) if scope != 'regular' else None)

    rows = []
    for s, (m, arms) in sorted(formats.items()):
        scope = 'powered-cube' if s == agg.CUBE else 'strict' if m['evidence_class'] == 'strict_game_time' else 'legacy'
        idx = {a:int(np.where(grid == pooled[scope]['metrics'][a]['temperature_exponent'])[0][0]) for a in (BASE,OLD,ARM)}
        n = int(arms[BASE]['n'].sum())
        loss = {a:float(arms[a]['loss'][:,idx[a]].sum()/n) for a in idx}
        def one_delta(ref):
            ci = agg.bootstrap(formats, [s], ARM, ref, idx[ARM], idx[ref],
                               np.random.default_rng(agg.SEED))
            return dict(delta=loss[ARM]-loss[ref], ci95=ci['log_loss_delta_ci95'])
        rows.append(dict(set=s, scope=scope, eligible=s not in agg.SELECTABLE, decisions=n,
                         **selections[s], tempered_losses=loss, vs_J2_s1=one_delta(BASE),
                         vs_ridge1_floor=one_delta(OLD)))
    histogram = Counter(r['ridge'] for r in rows)
    boundary = histogram.get(.1,0) == max(histogram.values())
    passed = all(pooled[s]['pass_bar'] for s in ('strict','legacy','powered-cube'))
    result = dict(protocol_commit='dc16676a', phase='development', validation_opened=False,
                  refit_all_inner_trials=True, rank_grid=list(RANKS), ridge_grid=list(RIDGES),
                  pooled=pooled, clears_owner_bar=passed, per_format=rows,
                  rank_reversals=flags, rank_reversal_threshold=FLAG_THRESHOLD,
                  ridge_counts={str(k):v for k,v in sorted(histogram.items())},
                  rank_counts=dict(sorted(Counter(r['rank'] for r in rows).items())),
                  shared_ridge_refit_diagnostics=shared_diffs,
                  probability_exports=dict(new=31, prior=31), smallest_ridge_most_selected=boundary,
                  further_extension_launched=False,
                  note='One independently pooled temperature per arm and scope, fixed during paired whole-draft bootstrap (400 draws). Per-format deltas use the corresponding scope exponents; selectable-only sets reported but excluded from pooled regular acceptance. No further ridge extension without owner decision.')
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2, sort_keys=True)+'\n')
    lines = ['# Lower-ridge follow-up — development only', '',
             '| Scope | J2-s1 | Ridge-1 floor | Expanded grid | Delta vs J2-s1 (95% CI) | Delta vs ridge-1 floor (95% CI) | Pass |',
             '|---|---:|---:|---:|---:|---:|---|']
    def ci(d):
        return f"{d['delta']:+.6f} [{d['ci95'][0]:+.6f}, {d['ci95'][1]:+.6f}]"
    for s, d in pooled.items():
        ls = [d['metrics'][a]['log_loss_tempered'] for a in (BASE, OLD, ARM)]
        lines.append(f"| {s} | {ls[0]:.6f} | {ls[1]:.6f} | {ls[2]:.6f} | {ci(d['vs_J2_s1'])} | {ci(d['vs_ridge1_floor'])} | {d['pass_bar']} |")
    lines += ['', f"Owner bar: {'PASS' if passed else 'FAIL'}", '',
              '| Format | Eligible | Rank | Ridge | Previous rank | Previous ridge | Delta vs J2-s1 (95% CI) | Delta vs ridge-1 floor (95% CI) | Flags |',
              '|---|---|---:|---:|---:|---:|---:|---:|---:|']
    for r in rows:
        lines.append(f"| {r['set']} | {r['eligible']} | {r['rank']} | {r['ridge']} | {r['previous_rank']} | {r['previous_ridge']} | {ci(r['vs_J2_s1'])} | {ci(r['vs_ridge1_floor'])} | {r['rank_reversal_count']} |")
    lines += ['', '| Format | Ridge | Smaller rank | Larger rank | Inner loss increase |',
              '|---|---:|---:|---:|---:|']
    for f in flags:
        lines.append(f"| {f['set']} | {f['ridge']} | {f['smaller_rank']} | {f['larger_rank']} | {f['delta']:+.6f} |")
    lines += ['', 'Ridge counts: '+json.dumps(result['ridge_counts']),
              'Rank counts: '+json.dumps(result['rank_counts']),
              f"Shared-ridge refit maximum absolute inner loss difference: {max(r['max_abs_inner_loss_difference'] for r in shared_diffs):.9g}",
              'Probability exports verified: 31/31 new and 31/31 previous.',
              'Smallest ridge most-selected (including tie): '+str(boundary),
              'No further grid extension launched. Owner decision required.']
    output.with_suffix('.md').write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines))
    return result


def test_report():
    trials = [dict(rank=k, ridge=r, inner_strong_log_loss=1., fit=dict(converged=True))
              for k,r in itertools.product(RANKS,RIDGES)]
    for t in trials:
        if t['rank'] == 8 and t['ridge'] == .1:
            t['inner_strong_log_loss'] = .98
        if t['rank'] == 16 and t['ridge'] == .1:
            t['inner_strong_log_loss'] = .99
    details = dict(converged=True, validation_opened=False, rank_grid=list(RANKS),
                   ridge_grid=list(RIDGES), trials=trials,
                   selection=next(t for t in trials if t['rank']==8 and t['ridge']==.1))
    lookup, chosen = grid_report(details,RIDGES)
    assert chosen['ridge'] == .1 and len(reversals(lookup,RIDGES)) == 1
    try:
        grid_report(dict(details,trials=trials[:-1]),RIDGES)
    except ValueError:
        pass
    else:
        raise AssertionError('accepted incomplete grid')
    print('Expanded-grid reporting contracts passed.')


if __name__ == '__main__':
    if '--compare' in sys.argv:
        p = argparse.ArgumentParser()
        p.add_argument('--compare', action='store_true')
        p.add_argument('--new',type=Path,required=True)
        p.add_argument('--old',type=Path,required=True)
        p.add_argument('--output',type=Path,required=True)
        a = p.parse_args()
        compare(a.new,a.old,a.output)
    elif '--report-self-test' in sys.argv:
        test_report()
    else:
        configure()
        emb.main()
