#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: development temperatures for the retrofit comparators.

The joint protocol gives every contender one pooled temperature exponent,
fitted on the development holdout and applied unchanged at validation
("Temperature fairness"). J and v6 have theirs; the seven retrofit arms
(`pool_aware_v7_combined.ARMS`) did not. This stage produces them on exactly
J's development split:

- residual records from `refit.prepare(..., 'residual')`, split by
  `stage.split` (the chronological 70/30 cutoff J's tables use);
- the reviewed refit recipe (`refit.fit_rows`) and both combined layers
  (`combined.fit_layer`) fitted on the 70% training rows only, with Model C
  outcome strengths restricted to training drafts and games before the cutoff
  (`pool_aware_v7_joint_tables.restricted_strengths`, the audited J bound);
- strong (elite) holdout drafts scored for v6 and all seven arms, per-draft
  summed loss on J's temperature grid plus fractional tie-safe top-1.

Known, accepted deviation: the frozen calibration-layer weights (run
46218343204, about ten pooled cell weights) were fitted on full residual
windows, so the layer-on arms see their holdout through those weights. Any
optimism favours the comparator, never J.

Outputs per format are joined to J's round-4 development losses (J2-s1 and
v6) by draft identity, with exact holdout-membership and v6 loss parity, so
`pool_aware_v7_joint_aggregate.py` pools temperatures and paired development
comparisons. `--manifest` writes the frozen temperature file the acceptance
scorer authenticates. Development evidence only; never opens validation.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

import pool_aware_skill_contrast as skill
import pool_aware_skill_expansion as exp
import pool_aware_skill_final_correction as final
import pool_aware_skill_reviewed_validation as rv
import pool_aware_v7_combined as cb
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_refit as refit
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2
from pool_aware_archive import sha256
from pool_aware_refit import weights

PROTOCOL = 'v7-joint-v1'
STAGE = 'retrofit-development-temperatures'
SOURCE = Path(__file__).resolve()
GRID = np.round(np.arange(.5, 3.0001, .05), 2)   # identical to pool_aware_v7_joint_model.GRID
JOINT_ARMS = ('v6', 'J2-s1')


def frac_top1(p, chosen):
    best = max(p)
    at = sum(1 for x in p if x >= best)
    return (1. / at) if p[chosen] >= best else 0.


def per_draft(rows):
    """rows: list of (source, probabilities, chosen) -> sorted ids, grid loss, n, hits."""
    sources = sorted({s for s, _, _ in rows})
    ix = {s: i for i, s in enumerate(sources)}
    loss = np.zeros((len(sources), len(GRID)))
    n = np.zeros(len(sources), dtype=np.int64)
    hits = np.zeros(len(sources))
    for s, p, c in rows:
        i = ix[s]
        lp = np.log(np.maximum(np.asarray(p, dtype=float), 1e-300))
        a = GRID[:, None] * lp[None, :]
        peak = a.max(axis=1)
        loss[i] += -(a[:, c] - peak - np.log(np.exp(a - peak[:, None]).sum(axis=1)))
        n[i] += 1
        hits[i] += frac_top1(p, c)
    return sources, loss, n, hits


def export_rows(path, elite, control, ordinal):
    """Per-decision probabilities of one arm in the J export layout (the
    acceptance scorer's development input): strong (cohort 0) and ordinary
    (cohort 1) residual holdout rows, phase 1, raw normalized probabilities
    before any temperature, and v6 for the same rows."""
    rows = [(0, r, k) for r, _, k in elite] + [(1, r, k) for r, _, k in control]
    off, cards, prob, v6 = [0], [], [], []
    for _, r, _ in rows:
        p, q = weights(r, skill.APPLY), weights(r, skill.ZERO)
        if len(p) != len(r.candidates) or abs(sum(p) - 1) > 1e-9:
            raise ValueError('retrofit prediction is not a normalized distribution')
        cards.extend(r.candidates); prob.extend(p); v6.extend(q); off.append(len(cards))
    np.savez_compressed(path, rows=np.arange(ordinal, ordinal + len(rows)), draft=np.array([r.source for _, r, _ in rows], dtype=str),
                        pick=np.array([k for _, _, k in rows]), cohort=np.array([c for c, _, _ in rows]),
                        phase=np.ones(len(rows), dtype=int), chosen=np.array([r.chosen for _, r, _ in rows]),
                        cand_offsets=np.array(off), card=np.array(cards, dtype=str), probability=np.array(prob),
                        v6_probability=np.array(v6))
    return len(rows)


def develop(sid, prior_folder, weights_path, snapshot_path, output, export=False, reproduce=None):
    config, config_sha = cb.load_config()
    W = cb.load_weights(weights_path, config)
    snap = cb.load_snapshot(snapshot_path, config)
    prior = rv.frozen_prior(prior_folder, sid)
    manifest = exp.directory(sid) / 'manifest.json'
    e, o, metadata, _, prov, _, _, _ = refit.prepare(sid, manifest, prior, 'residual')
    if prov['phase'] != 'residual':
        raise ValueError('development must use residual choices only')
    for c, rs in (('elite', e), ('control', o)):
        if len(rs) != prior['fit'][c]['decisions']:
            raise ValueError('residual cohort parity failure ' + c)
    train, test, split = stage.split(e, o)
    del e, o
    import pool_aware_v7_joint_tables as jt
    training_end = jt.time_utc(split['cutoff_inclusive'])
    holdout = {r.source for rs in test.values() for r, _, _ in rs}
    strengths, evidence = jt.restricted_strengths(sid, manifest, holdout, training_end)
    names = sorted({n for rs in list(train.values()) + list(test.values()) for r, _, _ in rs for n in r.candidates})
    groups = {n: rarity.group_for(sid, n, metadata, snap['sets'][sid])[0] for n in names}
    te, to = train['elite'], train['control']
    ref_fit = refit.fit_rows(te, to, metadata)
    if not all(ref_fit[c]['converged'] for c in ('elite', 'control')):
        raise ValueError('development refit did not converge')
    ref_context, ref_cards = final.parameters(ref_fit)
    layers = {layer: cb.fit_layer(sid, te, to, metadata, groups, cb.layer_weights(sid, layer, W), strengths)
              for layer in cb.LAYERS}
    del train, te, to
    fit = {'layers': layers, 'outcome_available': strengths is not None, 'strengths': strengths or {}}
    arms, available = cb.build_arms(sid, fit, W, config, groups.__getitem__)
    rules, rules_v2 = mana.index(metadata), v2.index(metadata)
    hold, hold_o = test['elite'], test['control']
    output.mkdir(parents=True, exist_ok=True)
    exported = {}
    rows = {'v6': [(r.source, weights(r, skill.ZERO), r.chosen) for r, _, _ in hold]}
    scored = final.predict_pairs(hold, metadata, ref_context, ref_cards)
    rows['refit'] = [(r.source, weights(r, skill.APPLY), r.chosen) for r, _, _ in scored]
    if export:
        exported['refit'] = export_rows(output / 'retrofit-probabilities-refit.npz', scored,
                                        final.predict_pairs(hold_o, metadata, ref_context, ref_cards), 0)
    del scored
    for layer in cb.LAYERS:
        prepared = cb.prepare_layer(hold, rules_v2, rules, cb.layer_weights(sid, layer, W))
        prepared_o = cb.prepare_layer(hold_o, rules_v2, rules, cb.layer_weights(sid, layer, W)) if export else None
        for card in cb.CARDS:
            name = f'{layer}-{card}'
            scored = arms[name].apply(hold, rules_v2, rules, None, prepared)
            rows[name] = [(r.source, weights(r, skill.APPLY), r.chosen) for r, _, _ in scored]
            if export:
                exported[name] = export_rows(output / f'retrofit-probabilities-{name}.npz', scored,
                                             arms[name].apply(hold_o, rules_v2, rules, None, prepared_o), 0)
            del scored
        del prepared, prepared_o
    banks = {}
    for name, rs in rows.items():
        banks[name] = per_draft(rs)
        if banks[name][0] != banks['v6'][0] or not np.array_equal(banks[name][2], banks['v6'][2]):
            raise ValueError('unpaired development drafts ' + name)
    np.savez_compressed(output / 'retrofit-draft-losses.npz', sources=np.array(banks['v6'][0]),
                        **{f'{k}__{part}': v for k, (_, *vals) in banks.items()
                           for part, v in zip(('loss', 'n', 'hits'), vals)})
    report = {'protocol': PROTOCOL, 'stage': STAGE, 'set': sid, 'phase': 'development', 'validation_opened': False,
              'combined_config_sha256': config_sha, 'combined_code_sha256': sha256(cb.SOURCE),
              'code_sha256': sha256(SOURCE), 'grid': GRID.tolist(), 'split': split,
              'holdout_strong_decisions': len(hold), 'holdout_strong_drafts': len(banks['v6'][0]),
              'calibration_usable': W is not None, 'outcome_available': strengths is not None,
              'strength_evidence': {k: v for k, v in evidence.items() if k in ('status', 'reason', 'source_sha256', 'draft_sha256', 'windows')},
              'arm_available': available,
              'refit_fit': {c: {k: ref_fit[c].get(k) for k in ('converged', 'iterations')} for c in ('elite', 'control')},
              'layers': {l: {'calibrated': v['calibrated'], 'eligible_cards': v['eligible_cards'],
                             'converged': {c: v['models'][c]['optimizer'].get('converged') if isinstance(v['models'][c]['optimizer'], dict) else None
                                           for c in cb.COHORTS},
                             'outcome_beta': (v['outcome'] or {}).get('beta')} for l, v in layers.items()}}
    if export:
        report['exports'] = {'rows_per_arm': exported, 'cohorts': {'strong': len(hold), 'ordinary': len(hold_o)},
                             'layout': 'J holdout export (rows, draft, pick, cohort, phase=1, chosen, cand_offsets, card, '
                                       'probability = raw normalized arm prediction before temperature, v6_probability)'}
    if reproduce is not None:
        # the original development run's strong loss banks must be reproduced
        with np.load(reproduce, allow_pickle=False) as z:
            if [str(x) for x in z['sources']] != list(banks['v6'][0]):
                raise ValueError('holdout drafts differ from the original development run')
            gaps = {k: float(np.abs(z[f'{k}__loss'] - banks[k][1]).max()) for k in banks}
            if max(gaps.values()) > 1e-9 or any(not np.array_equal(z[f'{k}__n'], banks[k][2]) for k in banks):
                raise ValueError(f'does not reproduce the original development loss banks: {gaps}')
        report['reproduction'] = {'max_per_draft_loss_gap': gaps, 'source': str(reproduce)}
    (output / 'retrofit-development.json').write_text(json.dumps(report, indent=2, sort_keys=True, default=str) + '\n')
    print(json.dumps({k: report[k] for k in ('set', 'holdout_strong_decisions', 'holdout_strong_drafts', 'outcome_available', 'arm_available')}), flush=True)
    return report


def join(retrofit_folder, joint_folder, tables_npz, output, tolerance=1e-6):
    """Join retrofit banks to J's development banks by draft identity, with parity."""
    r = json.loads((retrofit_folder / 'retrofit-development.json').read_text())
    jdev = json.loads((joint_folder / 'development.json').read_text())
    if jdev['set'] != r['set'] or jdev['validation_opened'] is not False or r['validation_opened'] is not False:
        raise ValueError('development identity mismatch')
    if [round(x, 2) for x in jdev['grid']] != [round(x, 2) for x in r['grid']]:
        raise ValueError('temperature grid mismatch')
    with np.load(tables_npz, allow_pickle=False) as t:
        drafts = t['drafts']
    zr = np.load(retrofit_folder / 'retrofit-draft-losses.npz', allow_pickle=False)
    zj = np.load(joint_folder / 'draft-losses.npz', allow_pickle=False)
    sources = zr['sources']
    j_ids = zj['v6__ids']
    j_sources = drafts[j_ids]
    order = np.argsort(j_sources)
    if not np.array_equal(j_sources[order], sources):
        raise ValueError('holdout strong draft membership differs from J')
    ids = j_ids[order]
    out = {}
    for arm in JOINT_ARMS:
        if not np.array_equal(zj[arm + '__ids'], j_ids):
            raise ValueError('J arms unpaired ' + arm)
        for part in ('loss', 'n', 'hits'):
            out[f'{arm}__{part}'] = zj[f'{arm}__{part}'][order]
        out[arm + '__ids'] = ids
    if not np.array_equal(out['v6__n'], zr['v6__n']):
        raise ValueError('per-draft decision counts differ from J')
    v6_gap = float(np.abs(out['v6__loss'] - zr['v6__loss']).max())
    if v6_gap > tolerance:
        raise ValueError(f'v6 loss parity failure {v6_gap}')
    for arm in cb.ARMS:
        out[arm + '__ids'] = ids
        for part in ('loss', 'n', 'hits'):
            out[f'{arm}__{part}'] = zr[f'{arm}__{part}']
    output.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(output / 'draft-losses.npz', **out)
    report = {'protocol': PROTOCOL, 'stage': STAGE + '-joined', 'set': r['set'], 'validation_opened': False,
              'evidence_class': jdev['evidence_class'], 'grid': jdev['grid'],
              'rows': {'holdout_strong': int(out['v6__n'].sum()), 'train_strong': jdev['rows']['train_strong']},
              'arms': {a: {} for a in JOINT_ARMS + cb.ARMS}, 'v6_parity_max_abs_draft_loss': v6_gap,
              'retrofit': r, 'joint_tables_sha256': jdev.get('tables_sha256')}
    (output / 'development.json').write_text(json.dumps(report, indent=2, sort_keys=True, default=str) + '\n')
    print(json.dumps({'set': r['set'], 'drafts': int(len(ids)), 'v6_parity': v6_gap}), flush=True)


def manifest(pooled_path, output, run_id):
    """Frozen retrofit temperature file for pool_aware_v7_joint_acceptance."""
    p = json.loads(Path(pooled_path).read_text())
    if p['validation_opened'] is not False or len(p['formats']) != 31:
        raise ValueError('complete development pooled report required')
    config, config_sha = cb.load_config()
    arms = {}
    for a in cb.ARMS:
        arms[a] = {s: p['arms'][a][s]['temperature_exponent'] for s in ('strict', 'legacy', cb.CUBE)}
        lo, hi = min(GRID), max(GRID)
        if any(not (lo < x < hi) for x in arms[a].values()):
            raise ValueError('temperature at grid boundary ' + a)
    out = {'protocol': PROTOCOL, 'stage': STAGE, 'phase': 'development', 'validation_opened': False, 'frozen': True,
           'combined_config_sha256': config_sha, 'arms': arms,
           'source': {'run_id': run_id, 'pooled_sha256': sha256(Path(pooled_path)), 'grid': GRID.tolist(),
                      'rule': 'pooled strong holdout log loss minimised over the grid, per scope (Strict, Legacy, Powered Cube)'}}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    print(json.dumps(out, indent=2))


def self_test():
    rows = [('a', (.5, .3, .2), 0), ('a', (.2, .2, .6), 1), ('b', (.4, .4, .2), 1)]
    s, loss, n, hits = per_draft(rows)
    assert s == ['a', 'b'] and n.tolist() == [2, 1]
    k = list(GRID).index(1.)
    assert abs(loss[0, k] - (-math.log(.5) - math.log(.2))) < 1e-12
    assert abs(hits[1] - .5) < 1e-12 and hits[0] == 1.
    a = 2.
    j = list(GRID).index(a)
    expect = -(a * math.log(.4) - math.log(2 * .4 ** a + .2 ** a))
    assert abs(loss[1, j] - expect) < 1e-12
    assert set(cb.ARMS) == {'refit', 'on-contrast', 'on-strong', 'on-outcome', 'off-contrast', 'off-strong', 'off-outcome'}
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--stage', choices=('develop', 'join', 'manifest'))
    p.add_argument('--set')
    for k in ('prior', 'weights', 'snapshot', 'output', 'retrofit', 'joint', 'tables', 'pooled', 'reproduce'):
        p.add_argument('--' + k, type=Path)
    p.add_argument('--run-id')
    p.add_argument('--export', action='store_true', help='per-decision probabilities of every arm, both cohorts')
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.stage == 'develop':
        develop(a.set, a.prior, a.weights, a.snapshot, a.output, a.export, a.reproduce)
    elif a.stage == 'join':
        join(a.retrofit, a.joint, a.tables, a.output)
    elif a.stage == 'manifest':
        manifest(a.pooled, a.output, a.run_id)


if __name__ == '__main__':
    main()
