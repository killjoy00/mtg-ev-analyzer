#!/usr/bin/env python3
"""Issue #1863: the single combined v7 refit, validation and decision.

Frozen design (research/POOL-AWARE-V7-COMBINED-CONFIG.json and the final-cycle
manifest on research/v7-second-color-final-20261128):

- Features: the reviewed final six (A and B dropped by the per-change gate;
  stage-varying coefficients rejected; ALSA excluded).
- Two separable packages, fitted once on the full residual windows:
    layer 'on'  : v6 support x second-colour calibration (pooled regular
                  weights; Powered Cube has no layer), then the v7 terms;
    layer 'off' : v6 support, then the v7 terms (owner's predeclared fallback).
- Card terms per package, from the same fits:
    contrast : strong minus ordinary card effects with rarity shrinkage;
    strong   : strong-cohort card effects with rarity shrinkage;
    outcome  : Model C game-outcome strength x one jointly fitted coefficient
               (strong cohort, same context features).
- Skill correction = context_scale * context + card_scale * card term,
  centred per pack and clipped at +/-0.5*ln(1.25); calibration is applied at
  full scale outside that clip. Final support = v6 x exp(calibration) x
  exp(clipped skill correction), normalized. Grading, 95 cap and trophy 100
  are unchanged.
- One read of the validation windows; comparator is the completed reviewed
  refit candidate (run 46107297635). No refits after validation.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
import math
from pathlib import Path
import random
import statistics
import subprocess

import numpy as np

import pool_aware_gold_second_color_diagnostic as gold
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2
import pool_aware_skill_contrast as skill
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_expansion as exp
import pool_aware_skill_final_correction as final
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_calibration_layer as cal
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_refit as refit
import scoring_experiment as scoring
from pool_aware_archive import read_json, sha256
from pool_aware_diagnostics import grade
from pool_aware_refit import Choice, weights

PROTOCOL = 'v7-combined-final-v1'
SOURCE = Path(__file__).resolve()
CONFIG = exp.ROOT / 'research/POOL-AWARE-V7-COMBINED-CONFIG.json'
LAYERS = ('on', 'off')
CARDS = ('contrast', 'strong', 'outcome')
NEW = tuple(f'{l}-{c}' for l in LAYERS for c in CARDS)
ARMS = ('refit',) + NEW
COHORTS = ('elite', 'control')
CUBE = 'powered-cube'
V6 = 'v6|1'
DRAWS = 400
STRATA = gold.CELLS + (('reference', 'all'),)


def strength_module():
    import pool_aware_v7_outcome_strength as strength   # needs pandas/sklearn
    return strength


# --------------------------------------------------------------------------
# frozen inputs
# --------------------------------------------------------------------------

def load_config(path=CONFIG):
    c = read_json(path)
    if c.get('protocol') != PROTOCOL or c.get('status') != 'frozen':
        raise ValueError('combined configuration is not frozen')
    s = c['scales']
    if s['context'] not in (.5, 1.) or s['card'] not in (.5, 1.):
        raise ValueError('scale outside the predeclared values')
    return c, sha256(path)


def load_weights(path, config):
    if sha256(path) != config['calibration']['weights_sha256']:
        raise ValueError('calibration weights digest mismatch')
    w = read_json(path)
    if w['protocol'] != cal.PROTOCOL or list(w['cells']) != list(cal.CELLS):
        raise ValueError('calibration weights identity mismatch')
    pooled = w['pooled_regular']
    if pooled['sanity_violations']:
        return None   # pooled fit failed its bug guard: layer unusable everywhere
    signs = w['leave_one_format_out']['sign_stability']
    return {'vector': pooled['vector'],
            'lofo_min_agreement': min(v['agreeing_refits'] for v in signs.values()),
            'lofo_refits': max(v['refits'] for v in signs.values())}


def load_snapshot(path, config):
    if sha256(path) != config['rarity']['snapshot_sha256']:
        raise ValueError('rarity snapshot digest mismatch')
    snap = read_json(path)
    if snap.get('protocol') != rarity.SNAPSHOT_PROTOCOL:
        raise ValueError('rarity snapshot identity mismatch')
    return snap


def layer_weights(sid, layer, W):
    if layer == 'off' or sid == CUBE or W is None:
        return None
    return W['vector']


def calibrate(records, rules_v2, rules, w):
    if w is None:
        return list(records)
    out = []
    for r, p, k in records:
        s = cal.calibrated_support(r.support, p, r.candidates, rules_v2, rules, w)
        out.append((Choice(r.source, r.event_time, r.candidates, s, r.features, r.chosen), p, k))
    return out


# --------------------------------------------------------------------------
# fit stage (residual only)
# --------------------------------------------------------------------------

def fit_layer(sid, e, o, metadata, groups, w, strengths):
    rules, rules_v2 = mana.index(metadata), v2.index(metadata)
    ce, co = calibrate(e, rules_v2, rules, w), calibrate(o, rules_v2, rules, w)
    f = {c: [(final.fit_features(r, p, rules), k) for r, p, k in rs] for c, rs in (('elite', ce), ('control', co))}
    cards = skill.eligible_cards([r for r, _ in f['elite']], [r for r, _ in f['control']])
    penalty = skill.CARD_PRIOR / min(len(f['elite']), len(f['control']))
    models = {}
    for c in COHORTS:
        if sid == CUBE:
            context, effects, report = stage.stage_fit(f[c], cards, penalty, stages=1)
            models[c] = {'context': list(context)[:6], 'means': dict.fromkeys(rarity.GROUPS, 0.),
                         'effects': effects, 'optimizer': report}
        else:
            m = rarity.fit_rarity(f[c], cards, penalty, groups, False)
            models[c] = {'context': list(m['context'][0])[:6], 'means': m['means'],
                         'effects': m['effects'], 'optimizer': m['optimizer']}
    del f
    outcome = None
    if strengths is not None:
        strength = strength_module()
        context, beta, report = strength.fit_choice(ce, metadata, strengths)
        outcome = {'context': list(context), 'beta': beta, 'optimizer': report}
    return {'calibrated': w is not None, 'eligible_cards': len(cards), 'card_penalty': penalty,
            'models': models, 'outcome': outcome}


def fit_stage(sid, prior_folder, weights_path, snapshot_path, output):
    config, config_sha = load_config()
    W = load_weights(weights_path, config)
    snap = load_snapshot(snapshot_path, config)
    prior = rv.frozen_prior(prior_folder, sid)
    manifest = exp.directory(sid) / 'manifest.json'
    e, o, metadata, _, prov, _, _, _ = refit.prepare(sid, manifest, prior, 'residual')
    if prov['phase'] != 'residual':
        raise ValueError('fit must use residual choices only')
    for c, rs in (('elite', e), ('control', o)):
        if len(rs) != prior['fit'][c]['decisions']:
            raise ValueError('residual cohort parity failure ' + c)
    names = sorted({n for r, _, _ in e + o for n in r.candidates})
    groups = {n: rarity.group_for(sid, n, metadata, snap['sets'][sid])[0] for n in names}
    strength = strength_module()
    try:
        strengths, _, evidence = strength.strength_table(sid, manifest)
        if (evidence['source_sha256'] != prov['sources']['games'] or evidence['draft_sha256'] != prov['sources']['draft']
                or evidence['windows'] != prov['windows']):
            raise ValueError('Model C training input parity failure')
    except strength.Unavailable as exc:
        strengths, evidence = None, {'status': 'unavailable', 'reason': str(exc)}
    layers = {layer: fit_layer(sid, e, o, metadata, groups, layer_weights(sid, layer, W), strengths) for layer in LAYERS}
    result = {'protocol': PROTOCOL, 'set': sid, 'phase': 'residual', 'release_allowed': False,
              'config_sha256': config_sha, 'code_sha256': sha256(SOURCE),
              'calibration_usable': W is not None, 'provenance': prov,
              'outcome_available': strengths is not None, 'strength_evidence': evidence,
              'strengths': strengths or {}, 'layers': layers}
    exp.write(output, result)
    print(json.dumps({'set': sid, 'outcome_available': strengths is not None,
                      'layers': {l: {'calibrated': v['calibrated'], 'eligible_cards': v['eligible_cards'],
                                     'elite_context': v['models']['elite']['context'],
                                     'outcome_beta': (v['outcome'] or {}).get('beta')} for l, v in layers.items()}}),
          flush=True)


def load_fits(folder, config_sha):
    fits = {}
    for path in sorted(folder.rglob('combined-fit-*.json')):
        r = read_json(path)
        s = r['set']
        if (r['protocol'] != PROTOCOL or s in fits or r['config_sha256'] != config_sha
                or r['code_sha256'] != sha256(SOURCE) or r['phase'] != 'residual'):
            raise ValueError('combined fit identity mismatch ' + path.name)
        fits[s] = r
    if set(fits) != set(exp.SETS):
        raise ValueError('missing combined fits: ' + ','.join(sorted(set(exp.SETS) - set(fits))))
    return fits


def mean_context(fits, layer, card, exclude):
    ids = sorted(s for s in fits if s != exclude and (card != 'outcome' or fits[s]['layers'][layer]['outcome']))
    if not ids:
        raise ValueError('empty cross-format mean')
    def c(s):
        L = fits[s]['layers'][layer]
        return L['outcome']['context'] if card == 'outcome' else L['models']['elite']['context']
    return tuple(math.fsum(c(s)[i] for s in ids) / len(ids) for i in range(6))


# --------------------------------------------------------------------------
# scoring
# --------------------------------------------------------------------------

def prepare_layer(records, rules_v2, rules, w):
    """Per-record calibration log weights, calibrated support and features.

    Shared by every arm of one layer: features depend only on support/pool.
    """
    out = []
    for r, p, k in records:
        if w is not None:
            lw = cal.log_weights(p, r.candidates, rules_v2, rules, w)
            logits = [math.log(s) + x for s, x in zip(r.support, lw)]
            peak = max(logits)
            ex = [math.exp(x - peak) for x in logits]
            tot = sum(ex)
            csup = tuple(x / tot for x in ex)
        else:
            lw, csup = (0.,) * len(r.candidates), r.support
        rr = Choice(r.source, r.event_time, r.candidates, csup, r.features, r.chosen)
        out.append((lw, csup, final.fit_features(rr, p, rules).features))
    return out


class Arm:
    """One frozen scorer: calibration weights, context, card term, scales."""

    def __init__(self, w, context, card, lc, lk):
        self.w, self.context, self.card, self.lc, self.lk = w, tuple(context), card, lc, lk

    def apply(self, records, rules_v2, rules, track=None, prepared=None):
        if prepared is None:
            prepared = prepare_layer(records, rules_v2, rules, self.w)
        if len(prepared) != len(records):
            raise ValueError('prepared layer misaligned')
        out = []
        for (r, p, k), (lw, csup, f) in zip(records, prepared):
            a = [sum(x * y for x, y in zip(fi[:6], self.context)) for fi in f]
            b = [self.card(n) for n in r.candidates]
            sk = mana.bounded([self.lc * x + self.lk * y for x, y in zip(a, b)])
            total = tuple(u + v for u, v in zip(lw, sk))
            row = Choice(r.source, r.event_time, r.candidates, r.support,
                         tuple(x[:6] + (d, 0.) for x, d in zip(r.features, total)), r.chosen)
            if track is not None:
                g0 = grade(csup)
                g1 = grade(weights(row, skill.APPLY))
                track['skill_max'] = max(track.get('skill_max', 0), max(abs(x - y) for x, y in zip(g0, g1)))
            out.append((row, p, k))
        return out


def card_function(L, card, strengths, groups_for):
    e, o = L['models']['elite'], L['models']['control']
    if card == 'outcome':
        beta = L['outcome']['beta']
        return lambda n: beta * strengths.get(n, 0.)
    def effect(model, n):
        if n in model['effects']:
            return model['effects'][n]
        return model['means'].get(groups_for(n), 0.)
    if card == 'strong':
        return lambda n: effect(e, n)
    return lambda n: effect(e, n) - effect(o, n)


def build_arms(sid, fit, W, config, groups_for, context_override=None):
    lc, lk = config['scales']['context'], config['scales']['card']
    arms, available = {}, {}
    for layer in LAYERS:
        L = fit['layers'][layer]
        for card in CARDS:
            name = f'{layer}-{card}'
            ok = card != 'outcome' or (fit['outcome_available'] and L['outcome'] is not None)
            src = card if ok else 'contrast'   # unavailable outcome slot keeps bank pairing only
            context = (context_override[(layer, src)] if context_override else
                       (L['outcome']['context'] if src == 'outcome' else L['models']['elite']['context']))
            fn = (lambda n: 0.) if context_override else card_function(L, src, fit['strengths'], groups_for)
            arms[name] = Arm(layer_weights(sid, layer, W), context, fn, lc, lk)
            available[name] = ok
    return arms, available


# --------------------------------------------------------------------------
# per-format measurement on the validation window (single read)
# --------------------------------------------------------------------------

def cluster_bank(sid, cohort, per_arm):
    """per_arm: name -> list of (source, nll). Returns totals and paired draws."""
    sources = sorted({s for rows in per_arm.values() for s, _ in rows})
    ix = {s: i for i, s in enumerate(sources)}
    names = list(per_arm)
    arr = np.zeros((len(sources), 1 + len(names)))
    first = per_arm[names[0]]
    for s, _ in first:
        arr[ix[s], 0] += 1
    for j, n in enumerate(names):
        if len(per_arm[n]) != len(first):
            raise ValueError('unpaired loss bank')
        for s, v in per_arm[n]:
            arr[ix[s], 1 + j] += v
    rng = np.random.default_rng(int.from_bytes(hashlib.sha256((PROTOCOL + '|loss|' + sid + '|' + cohort).encode()).digest()[:8], 'big'))
    boot = np.empty((DRAWS, arr.shape[1]))
    for d in range(DRAWS):
        boot[d] = np.bincount(rng.integers(0, len(arr), size=len(arr)), minlength=len(arr)) @ arr
    return {'names': names, 'total': arr.sum(axis=0).tolist(), 'bootstrap': boot.tolist()}


def strata_bank(sid, records, rules_v2, rules, probs):
    """Gold-diagnostic strata (+ reference) on strong-cohort picks 4..10/11.

    probs: name -> list of per-record probability tuples (aligned with records).
    Vector per cell: offers, decisions, O, E(v6), E(arm...) for every name.
    """
    names = list(probs)
    width = 4 + len(names)
    by = defaultdict(lambda: np.zeros((len(STRATA), width)))
    last = 11 if sid == CUBE else 10
    for idx, (r, p, k) in enumerate(records):
        if not 4 <= k <= last:
            continue
        tot = by[r.source]
        offered = gold.strata_offers(p, r.candidates, rules_v2, rules)
        layer = cal.strata(p, r.candidates, rules_v2, rules)
        ref = [i for i, s in enumerate(layer) if s == cal.REFERENCE]
        p6 = weights(r, skill.ZERO)
        cells = [(c, i) for c, i in offered] + [(len(STRATA) - 1, i) for i in ref]
        seen = set()
        for c, i in cells:
            row = [1, 0, int(i == r.chosen), p6[i]] + [probs[n][idx][i] for n in names]
            tot[c] += row
            seen.add(c)
        for c in seen:
            tot[c, 1] += 1
    a = np.stack([by[d] for d in sorted(by)]) if by else np.zeros((0, len(STRATA), width))
    rng = np.random.default_rng(gold.seed(sid))
    flat = a.reshape(len(a), -1)
    boot = np.empty((DRAWS, flat.shape[1]))
    for d in range(DRAWS):
        boot[d] = np.bincount(rng.integers(0, len(a), size=len(a)), minlength=len(a)) @ flat if len(a) else 0
    return {'names': names, 'totals': a.sum(axis=0).tolist(), 'bootstrap': boot.reshape(DRAWS, len(STRATA), width).tolist()}


def measure_stage(sid, prior_folder, fits_folder, registry_folder, reviewed_folder, weights_path, snapshot_path, output,
                  *, prepared=None, acceptance_capture=None):
    # Optional same-read adapter. The caller has already authenticated the
    # reviewed Premier and Traditional cohorts; never reopen them in this path.
    if acceptance_capture is not None and prepared is None:
        raise ValueError('joint acceptance requires externally prepared single-read cohorts')
    config, config_sha = load_config()
    W = load_weights(weights_path, config)
    snap = load_snapshot(snapshot_path, config)
    fits = load_fits(fits_folder, config_sha)
    fit = fits[sid]
    prior = rv.frozen_prior(prior_folder, sid)
    registry = refit.load_fits(registry_folder)
    if rv.registry_digest(registry) != config['fallback']['registry_sha256']:
        raise ValueError('current refit registry digest mismatch')
    frozen = refit.check_fit(registry[sid], sid, prior)
    old = read_json(reviewed_folder / 'report.json')
    if old['set'] != sid or old['fit_registry_sha256'] != config['fallback']['registry_sha256']:
        raise ValueError('reviewed comparator report identity mismatch')
    manifest = exp.directory(sid) / 'manifest.json'
    if prepared is None:
        e, o, metadata, draft_path, prov, model, ids, windows = refit.prepare(sid, manifest, prior, 'validation')
    else:
        e, o, metadata, prov, outcomes, trad, te, to = prepared
        if prov.get('phase') != 'validation' or not set(outcomes) <= {r.source for r,_,_ in e+o}:
            raise ValueError('invalid externally prepared validation cohorts')
    fp = fit['provenance']
    for k in ('sources', 'windows', 'purge_days', 'baseline_cutoff', 'baseline_picks', 'baseline_drafts',
              'baseline_colour_coverage', 'recovery'):
        if prov[k] != fp[k]:
            raise ValueError('fit/validation provenance mismatch ' + k)
    if prepared is None:
        outcomes = stat.selected_outcomes(draft_path, {r.source for r, _, _ in e + o})
        trad, te, to = refit.traditional(sid, model, metadata, fp['baseline_cutoff'], windows, ids)
        del model, ids
    if trad != old['traditional_archive']:
        raise ValueError('Traditional coverage parity failure')
    rules, rules_v2 = mana.index(metadata), v2.index(metadata)
    group_cache = {}
    def groups_for(n):
        if n not in group_cache:
            group_cache[n] = rarity.group_for(sid, n, metadata, snap['sets'][sid])[0]
        return group_cache[n]
    arms, available = build_arms(sid, fit, W, config, groups_for)
    ref_context, ref_cards = final.parameters(frozen['fit'])
    reports, banks, studies, probs = {}, {}, {}, {}
    acceptance_predictions = {}
    losses = {c: {} for c in COHORTS}

    def record(name, a, b, skill_max):
        cohorts, bank = stat.summarize(sid, skill.APPLY, a, b, outcomes, candidate_name=skill.NAME)
        if name == 'refit':
            rv.check_prediction(cohorts, old['arms']['refit']['cohorts'])
        banks[name] = bank
        audit = rv.audit_cost(a, metadata)
        audit['maximum_absolute_change'] = max(audit['maximum_absolute_change'], rv.max_movement(b))
        studies[name] = exp.outcome_study(sid, a + b, outcomes)
        for c, rs in (('elite', a), ('control', b)):
            losses[c][name] = [(r.source, -math.log(weights(r, skill.APPLY)[r.chosen])) for r, _, _ in rs]
        probs[name] = [weights(r, skill.APPLY) for r, _, _ in a]
        if acceptance_capture is not None:
            # Exact source/pick + candidate identity preserved in memory only.
            acceptance_predictions[name] = {(r.source,k):(r.candidates,r.chosen,weights(r,skill.APPLY))
                                            for r,_,k in a+b}
            if len(acceptance_predictions[name]) != len(a)+len(b):
                raise ValueError('duplicate acceptance prediction key')
        reports[name] = {'available': available.get(name, True), 'cohorts': cohorts,
                         'guardrails': rv.guard_only(a), 'cost_audit': audit,
                         'skill_maximum_vs_calibrated_baseline': skill_max}

    # Arms are scored one at a time and freed; one feature pass per layer.
    a, b = final.predict_pairs(e, metadata, ref_context, ref_cards), final.predict_pairs(o, metadata, ref_context, ref_cards)
    record('refit', a, b, rv.max_movement(a + b))
    del a, b
    lofo = {}
    for layer in LAYERS:
        w = layer_weights(sid, layer, W)
        pe, po = prepare_layer(e, rules_v2, rules, w), prepare_layer(o, rules_v2, rules, w)
        for card in CARDS:
            name, t = f'{layer}-{card}', {}
            a, b = arms[name].apply(e, rules_v2, rules, t, pe), arms[name].apply(o, rules_v2, rules, t, po)
            record(name, a, b, t.get('skill_max', 0))
            del a, b
        # New-set starting configuration: other formats' mean context, zero card terms.
        for card in ('contrast', 'outcome'):
            try:
                mc = mean_context(fits, layer, card, sid)
            except ValueError:
                continue
            arm, t = Arm(w, mc, lambda n: 0., config['scales']['context'], config['scales']['card']), {}
            rows = arm.apply(e, rules_v2, rules, t, pe)
            lofo[f'{layer}-{card}'] = {'context': list(mc), 'guardrails': rv.guard_only(rows),
                                      'maximum_absolute_change': rv.max_movement(rows), 'skill_max': t.get('skill_max', 0)}
            del rows
        del pe, po
    strata = strata_bank(sid, e, rules_v2, rules, {n: probs[n] for n in ARMS})
    probs.clear()
    loss = {c: cluster_bank(sid, c, {n: losses[c][n] for n in ARMS}) for c in COHORTS}
    losses.clear()
    # Paired outcome comparisons: arm vs refit; alternatives vs contrast.
    outcome_pairs = {f'{n}_vs_refit': [studies['refit'], studies[n]] for n in NEW}
    for layer in LAYERS:
        for card in ('strong', 'outcome'):
            outcome_pairs[f'{layer}-{card}_vs_{layer}-contrast'] = [studies[f'{layer}-contrast'], studies[f'{layer}-{card}']]
    traditional = {}
    if trad['status'] == 'measured':
        ta, tb = final.predict_pairs(te, metadata, ref_context, ref_cards), final.predict_pairs(to, metadata, ref_context, ref_cards)
        traditional['refit'] = {'guardrails': rv.guard_only(ta), 'cost_audit': rv.audit_cost(ta, metadata),
                                'maximum_absolute_change': max(rv.max_movement(ta), rv.max_movement(tb)),
                                'skill_max': rv.max_movement(ta + tb)}
        del ta, tb
        for layer in LAYERS:
            w = layer_weights(sid, layer, W)
            pe, po = prepare_layer(te, rules_v2, rules, w), prepare_layer(to, rules_v2, rules, w)
            for card in CARDS:
                name, t = f'{layer}-{card}', {}
                ta, tb = arms[name].apply(te, rules_v2, rules, t, pe), arms[name].apply(to, rules_v2, rules, t, po)
                traditional[name] = {'guardrails': rv.guard_only(ta), 'cost_audit': rv.audit_cost(ta, metadata),
                                     'maximum_absolute_change': max(rv.max_movement(ta), rv.max_movement(tb)),
                                     'skill_max': t.get('skill_max', 0)}
                del ta, tb
            del pe, po
    rows = list(multi_bank(banks))
    banks.clear()
    output.mkdir(parents=True, exist_ok=True)
    bf = output / 'bank.json.gz'
    bf.write_bytes(rv.bank_bytes(sid, rows))
    sim = simulate(list(simulation_rows(sid, rows)), 'powered-cube' if sid == CUBE else 'mixed', single=sid)
    if sim['status'] == 'complete' and old['simulation']['status'] == 'complete':
        for key in (V6, 'refit|1'):
            if not math.isclose(sim['configurations'][key]['auc'], old['simulation']['configurations'][key]['auc'],
                                rel_tol=1e-12, abs_tol=1e-12):
                raise ValueError('reviewed simulated AUC parity failure ' + key)
    report = {'protocol': PROTOCOL, 'set': sid, 'release_allowed': False, 'config_sha256': config_sha,
              'phase': 'validation', 'validation_opened': True, 'same_read_external': prepared is not None,
              'code_sha256': sha256(SOURCE), 'evidence_class': old['evidence_class'],
              'calibration_usable': W is not None, 'outcome_available': fit['outcome_available'],
              'bank_sha256': sha256(bf), 'simulation': sim, 'arms': reports,
              'outcome_studies': studies, 'outcome_pairs': {k: rv.compare_outcomes([v]) for k, v in outcome_pairs.items()},
              'loss': loss, 'strata': strata, 'new_set': lofo, 'traditional_archive': trad, 'traditional': traditional}
    exp.write(output / 'report.json', report)
    if acceptance_capture is not None:
        acceptance_capture(sid=sid, evidence=old['evidence_class'], records=(e,o), outcomes=outcomes,
                           metadata=metadata, provenance=prov, retrofit_predictions=acceptance_predictions,
                           retrofit_report=output/'report.json', retrofit_bank=bf,
                           traditional_records=(te,to), traditional_archive=trad)
    del e, o, te, to
    print(json.dumps({'set': sid, 'simulation': {k: v.get('auc') for k, v in sim.get('configurations', {}).items()},
                      'guardrails': {n: rv.safe(r['guardrails']) for n, r in reports.items()},
                      'skill_max': {n: r['skill_maximum_vs_calibrated_baseline'] for n, r in reports.items()}}),
          flush=True)


def multi_bank(banks):
    base = banks[ARMS[0]]
    if any(len(banks[a]) != len(base) for a in ARMS):
        raise ValueError('unpaired score-bank size')
    for i, b in enumerate(base):
        same = [banks[a][i] for a in ARMS]
        if any(x[:5] != b[:5] for x in same):
            raise ValueError('unpaired score-bank row')
        yield b[:5] + [x[5] for x in same]


def simulation_rows(sid, bank):
    for b in bank:
        if len(b) != 5 + len(ARMS) or any(type(x) != int or not 0 <= x <= 95 for x in b[4:]):
            raise ValueError('invalid multi-arm bank row')
        r = next(stat.simulation_rows(sid, [b[:6]], ARMS[0]))
        r['scores'].update({a + '|1': x for a, x in zip(ARMS, b[5:])})
        yield r


def pairs_for_simulation():
    out = [(n, 'refit') for n in NEW]
    for layer in LAYERS:
        for card in ('strong', 'outcome'):
            out.append((f'{layer}-{card}', f'{layer}-contrast'))
    return out


def simulate(rows, env, runs=stat.RUNS, draws=stat.BOOTSTRAP_DRAWS, per_draw=stat.BOOTSTRAP_RUNS, single=None):
    scoring.MODELS = ['v6', *ARMS]
    scoring.EXPONENTS = [1.]
    scoring.BASELINE = V6
    scoring.SEED = stat.SEED
    try:
        profiles = ctx.profile_request(rows, env, runs, single)
    except subprocess.CalledProcessError as exc:
        if 'Insufficient held-out coverage for this run profile' not in (exc.stderr or ''):
            raise
        return {'status': 'unavailable', 'reason': 'insufficient profile coverage', 'configurations': {}}
    values, complete = scoring.simulate(rows, profiles)
    if complete < .9 * len(profiles):
        return {'status': 'unavailable', 'reason': 'insufficient distinct-source profiles', 'configurations': {}}
    observed = {k: scoring.auc(values['elite'][k], values['control'][k]) for k in values['elite']}
    pairs = pairs_for_simulation()
    samples = {k: [] for k in observed}
    paired = {f'{a}_vs_{b}': [] for a, b in pairs}
    rng = random.Random(stat.SEED + 1)
    for i in range(draws):
        boot, n = scoring.simulate(scoring.resample_sources(rows, rng), profiles[:per_draw], stat.SEED + i)
        if n < .9 * min(per_draw, len(profiles)):
            continue
        auc = {k: scoring.auc(boot['elite'][k], boot['control'][k]) for k in observed}
        for k in observed:
            samples[k].append(auc[k] - auc[V6])
        for a, b in pairs:
            paired[f'{a}_vs_{b}'].append(auc[a + '|1'] - auc[b + '|1'])
    if len(samples[V6]) < .9 * draws:
        return {'status': 'unavailable', 'reason': 'insufficient bootstrap draws', 'configurations': {}}
    return {'status': 'complete', 'runs': complete, 'requested_runs': len(profiles),
            'valid_bootstrap_draws': len(samples[V6]),
            'configurations': {k: {'auc': v, 'delta_vs_v6': v - observed[V6], 'delta_ci95': scoring.interval(samples[k], 5),
                                   'elite_mean': statistics.fmean(values['elite'][k]),
                                   'control_mean': statistics.fmean(values['control'][k])} for k, v in observed.items()},
            'paired': {f'{a}_vs_{b}': {'delta': observed[a + '|1'] - observed[b + '|1'],
                                       'ci95': scoring.interval(paired[f'{a}_vs_{b}'], 5)} for a, b in pairs}}


# --------------------------------------------------------------------------
# aggregation and the predeclared decision
# --------------------------------------------------------------------------

def pooled_loss(reports, cohort, a, b):
    names = reports[0]['loss'][cohort]['names']
    i, j = 1 + names.index(a), 1 + names.index(b)
    t = np.sum([r['loss'][cohort]['total'] for r in reports], axis=0)
    d = np.sum([r['loss'][cohort]['bootstrap'] for r in reports], axis=0)
    return {'delta': float((t[j] - t[i]) / t[0]),
            'ci95': np.percentile((d[:, j] - d[:, i]) / d[:, 0], [2.5, 97.5]).tolist()}


def pooled_strata(reports):
    names = reports[0]['strata']['names']
    t = np.sum([r['strata']['totals'] for r in reports], axis=0)
    b = np.sum([r['strata']['bootstrap'] for r in reports], axis=0)
    out = {}
    for ci, (s, c) in enumerate(STRATA):
        cell = {'offers': int(t[ci, 0]), 'decisions': int(t[ci, 1]), 'O': int(t[ci, 2])}
        for label, col in [('v6', 3)] + [(n, 4 + k) for k, n in enumerate(names)]:
            e = t[ci, col]
            draws = [x[ci, 2] / x[ci, col] for x in b if x[ci, col] > 0]
            cell[label] = {'O/E': float(t[ci, 2] / e) if e > 0 else None,
                           'ci95': np.percentile(draws, [2.5, 97.5]).tolist() if len(draws) >= .9 * DRAWS else None}
        out[f'{s}/{c}'] = cell
    return out


def calibration_checks(strata, arm):
    def oe(cell):
        return strata[cell][arm]['O/E']
    def within(cell, lo, hi):
        v = oe(cell)
        return v is not None and lo <= v <= hi
    return {'1_k2_and_k3plus_single_X_0.90_1.10': within('k2/single-X', .9, 1.1) and within('k3plus/single-X', .9, 1.1),
            '2_off_main_gold_single_X_ge_0.85': (oe('k1_other_multicolor/single-X') or 0) >= .85,
            '3_gold_MX_and_mono_X_0.90_1.15': within('k1_gold_MX/single-X', .9, 1.15) and within('k1_mono_X/single-X', .9, 1.15),
            '4_reference_0.95_1.05': within('reference/all', .95, 1.05)}


def scope_sim(reports, paths, ids, env):
    rows = []
    for s in ids:
        d = read_json(paths[s])
        if d['set'] != s:
            raise ValueError('bank set mismatch')
        rows.extend(simulation_rows(s, d['rows']))
    return simulate(rows, env, runs=10000, per_draw=2000)


def aggregate(folder, weights_path, reviewed_combined, output):
    config, config_sha = load_config()
    W = load_weights(weights_path, config)
    reports, paths = {}, {}
    for path in sorted(folder.rglob('report.json')):
        r = read_json(path)
        if r.get('protocol') != PROTOCOL:
            continue
        s = r['set']
        bf = path.parent / 'bank.json.gz'
        if s in reports or r['config_sha256'] != config_sha or r['code_sha256'] != sha256(SOURCE) or sha256(bf) != r['bank_sha256']:
            raise ValueError('combined report provenance mismatch ' + s)
        reports[s], paths[s] = r, bf
    missing = sorted(set(exp.SETS) - set(reports))
    strict = sorted(s for s, r in reports.items() if r['evidence_class'] == 'strict_game_time')
    reg = set(exp.SETS) - set(exp.SELECTABLE) - {CUBE}
    scopes = {'strict_mixed': sorted(set(strict) & reg), 'legacy_mixed': sorted((set(reports) - set(strict)) & reg),
              'powered-cube': [CUBE] if CUBE in reports else []}
    for s in sorted(set(exp.SELECTABLE) & set(reports)):
        scopes['standalone:' + s] = [s]
    old = read_json(reviewed_combined)
    parser_cost = old['arms']['parser-v2']['cost_audit']['groups'].get('recovered_cost', {})
    pooled = {}
    for name, ids in scopes.items():
        if not ids:
            continue
        rs = [reports[s] for s in ids]
        sim = rs[0]['simulation'] if name.startswith('standalone:') else scope_sim(
            reports, paths, ids, 'powered-cube' if name == 'powered-cube' else 'mixed')
        entry = {'sets': ids, 'simulation': sim, 'loss': {}, 'outcomes': {}}
        for c in COHORTS:
            entry['loss'][c] = {f'{n}_vs_refit': pooled_loss(rs, c, 'refit', n) for n in NEW}
            for layer in LAYERS:
                for card in ('strong', 'outcome'):
                    entry['loss'][c][f'{layer}-{card}_vs_{layer}-contrast'] = pooled_loss(rs, c, f'{layer}-contrast', f'{layer}-{card}')
        keys = list(rs[0]['outcome_pairs'])
        for k in keys:
            a, b = k.split('_vs_')
            base = 'refit' if b == 'refit' else b
            entry['outcomes'][k] = rv.compare_outcomes([[r['outcome_studies'][base], r['outcome_studies'][a]] for r in rs])
        entry['strata'] = pooled_strata(rs)
        pooled[name] = entry
    per_arm = {}
    for n in ARMS:
        pa = [reports[s]['arms'][n] for s in reports]
        cost = rv.pool_cost([{'arms': {n: reports[s]['arms'][n]}} for s in reports], n)
        trad = {s: reports[s]['traditional'][n] for s in reports if reports[s]['traditional']}
        per_arm[n] = {
            'premier_guardrail_failures': sorted(s for s in reports if not rv.safe(reports[s]['arms'][n]['guardrails'])),
            'traditional_guardrail_failures': sorted(s for s, t in trad.items() if not rv.safe(t['guardrails'])),
            'validation_skill_maximum': max(max(x['skill_maximum_vs_calibrated_baseline'] for x in pa),
                                            max((t['skill_max'] for t in trad.values()), default=0)),
            'total_movement_maximum_vs_v6': max(x['cost_audit']['maximum_absolute_change'] for x in pa),
            'recovered_cost': cost['groups'].get('recovered_cost', {}),
            'unavailable_formats': sorted(s for s in reports if not reports[s]['arms'][n]['available'])}
    lofo = {}
    for layer in LAYERS:
        for card in ('contrast', 'outcome'):
            k = f'{layer}-{card}'
            got = {s: r['new_set'][k] for s, r in reports.items() if k in r['new_set']}
            lofo[k] = {'formats': len(got), 'failures': sorted(s for s, v in got.items() if not rv.safe(v['guardrails'])),
                       'skill_max': max((v['skill_max'] for v in got.values()), default=None)}
    decision = decide(pooled, per_arm, lofo, W, parser_cost, missing, reports)
    result = {'protocol': PROTOCOL, 'release_allowed': False, 'config_sha256': config_sha,
              'measured': sorted(reports), 'missing': missing, 'scopes': scopes, 'pooled': pooled,
              'per_arm': per_arm, 'new_set': lofo, 'decision': decision,
              'traditional_archives': {s: r['traditional_archive'] for s, r in reports.items()}}
    exp.write(output, result)
    print(json.dumps(decision, indent=2), flush=True)


def lower(x):
    return x['ci95'][0] if x and x.get('ci95') else None


def upper(x):
    return x['ci95'][1] if x and x.get('ci95') else None


def alternative_qualifies(pooled, per_arm, layer, card, missing):
    alt, base = f'{layer}-{card}', f'{layer}-contrast'
    criteria = {'premier_guardrails': not per_arm[alt]['premier_guardrail_failures']}
    if card == 'outcome':
        criteria['traditional_guardrails'] = not per_arm[alt]['traditional_guardrail_failures']
        criteria['outcome_available_non_cube'] = not [s for s in per_arm[alt]['unavailable_formats'] if s != CUBE] and not missing
    for scope in ('strict_mixed', 'legacy_mixed'):
        P = pooled[scope]
        sim = P['simulation']
        sep = sim.get('paired', {}).get(f'{alt}_vs_{base}')
        vs6 = sim.get('configurations', {}).get(alt + '|1')
        ll = P['loss']['elite'].get(f'{alt}_vs_{base}')
        win = P['outcomes'].get(f'{alt}_vs_{base}', {})
        wl = win.get('revised_vs_full_ci95', [None])[0] if win.get('status') == 'complete' else None
        criteria[f'{scope}_auc_vs_contrast_lower_ge_-0.002'] = lower(sep) is not None and lower(sep) >= -.002
        criteria[f'{scope}_auc_vs_v6_lower_gt_0'] = bool(vs6 and vs6.get('delta_ci95') and vs6['delta_ci95'][0] > 0)
        if card == 'strong':
            criteria[f'{scope}_strong_log_loss_vs_contrast_upper_lt_0'] = upper(ll) is not None and upper(ll) < 0
            criteria[f'{scope}_win_corr_vs_contrast_lower_ge_-0.001'] = wl is not None and wl >= -.001
        else:
            criteria[f'{scope}_strong_log_loss_vs_contrast_upper_le_0.005'] = upper(ll) is not None and upper(ll) <= .005
            criteria[f'{scope}_win_corr_vs_contrast_lower_ge_0'] = wl is not None and wl >= 0
    return all(criteria.values()), criteria


def package_checks(pooled, per_arm, lofo, W, parser_cost, missing, arm, layer, card, shadow=None):
    strict, legacy = pooled['strict_mixed'], pooled['legacy_mixed']
    lofo_key = f'{layer}-{"outcome" if card == "outcome" else "contrast"}'
    c = per_arm[arm]['recovered_cost']
    checks = {
        'complete_premier': not missing,
        'premier_guardrails': not per_arm[arm]['premier_guardrail_failures'],
        'strict_pooled_positive_vs_v6': bool(strict['simulation']['configurations'][arm + '|1']['delta_ci95'][0] > 0),
        'legacy_pooled_positive_vs_v6': bool(legacy['simulation']['configurations'][arm + '|1']['delta_ci95'][0] > 0),
        'matched_recovered_cost_no_worse_than_parser_v2': bool(c.get('offers')) and c.get('offers') == parser_cost.get('offers')
                                                          and c['sum_delta'] >= parser_cost['sum_delta'],
        'validation_skill_maximum_le_20': per_arm[arm]['validation_skill_maximum'] <= 20,
        'available_traditional_guardrails': not per_arm[arm]['traditional_guardrail_failures'],
        'new_set_all_guardrails': lofo[lofo_key]['formats'] == len(exp.SETS) and not lofo[lofo_key]['failures'],
    }
    for scope, P in (('strict', strict), ('legacy', legacy)):
        checks[f'{scope}_auc_vs_refit_lower_ge_-0.002'] = lower(P['simulation']['paired'][f'{arm}_vs_refit']) >= -.002
    ll = [upper(P['loss']['elite'][f'{arm}_vs_refit']) for P in (strict, legacy)]
    if layer == 'on':
        checks.update({f'calibration_{k}': v for k, v in calibration_checks(strict['strata'], arm).items()})
        checks['strong_log_loss_vs_refit_upper_lt_0'] = all(x is not None and x < 0 for x in ll)
        checks['lofo_weight_sign_stability_ge_29_of_31'] = W is not None and W['lofo_min_agreement'] >= 29
    else:
        checks['strong_log_loss_vs_refit_upper_le_0.001'] = all(x is not None and x <= .001 for x in ll)
    if shadow is not None:
        checks['production_shadow_complete'] = bool(shadow.get('parity_complete'))
        checks['production_skill_maximum_le_20'] = shadow.get('skill_maximum') is not None and shadow['skill_maximum'] <= 20
    return checks


def decide(pooled, per_arm, lofo, W, parser_cost, missing, reports, shadows=None):
    out = {'packages': {}}
    for layer in LAYERS:
        quals = {}
        for card in ('strong', 'outcome'):
            ok, crit = alternative_qualifies(pooled, per_arm, layer, card, missing)
            quals[card] = {'qualifies': ok, 'criteria': crit}
        passing = [c for c in ('strong', 'outcome') if quals[c]['qualifies']]
        def auc(c):
            return pooled['strict_mixed']['simulation']['configurations'][f'{layer}-{c}|1']['auc']
        card = max(passing, key=auc) if passing else 'contrast'
        arm = f'{layer}-{card}'
        cube_card = card
        if card == 'outcome' and not reports.get(CUBE, {}).get('outcome_available', False):
            cube_card = 'strong' if quals['strong']['qualifies'] else 'contrast'
        if layer == 'on' and W is None:
            checks = {'calibration_layer_usable': False}
        else:
            checks = package_checks(pooled, per_arm, lofo, W, parser_cost, missing, arm, layer, card,
                                    (shadows or {}).get(arm))
        out['packages'][layer] = {'card_term': card, 'powered_cube_card_term': cube_card, 'arm': arm,
                                  'alternatives': quals, 'checks': checks, 'passes': all(checks.values()),
                                  'shadow_pending': shadows is None}
    on, off = out['packages']['on'], out['packages']['off']
    if shadows is None:
        out['status'] = 'pending production shadow'
        out['shadow_arms'] = [on['arm'], off['arm']]
    else:
        out['recommended'] = ('layer-on ' + on['arm'] if on['passes'] else
                              'layer-off ' + off['arm'] if off['passes'] else 'current reviewed refit (run 46107297635)')
    out['release_allowed'] = False
    return out


def decision_stage(combined_path, shadow_folder, weights_path, reviewed_combined, output):
    config, config_sha = load_config()
    W = load_weights(weights_path, config)
    comb = read_json(combined_path)
    if comb['protocol'] != PROTOCOL or comb['config_sha256'] != config_sha:
        raise ValueError('combined report identity mismatch')
    shadows = {}
    for path in sorted(shadow_folder.rglob('production-shadow-report.json')):
        s = read_json(path)
        if s.get('combined_config_sha256') != config_sha:
            raise ValueError('shadow from a different configuration')
        shadows[s['arm']] = {'parity_complete': s['parity_complete'], 'skill_maximum': s['skill_maximum'],
                             'total_maximum': max((v.get('maximum_absolute_change', 0) for v in s['totals_by_mode'].values()), default=0)}
    parser_cost = read_json(reviewed_combined)['arms']['parser-v2']['cost_audit']['groups'].get('recovered_cost', {})
    reports = {s: {'outcome_available': comb['per_arm']['on-outcome']['unavailable_formats'].count(s) == 0} for s in comb['measured']}
    d = decide(comb['pooled'], comb['per_arm'], comb['new_set'], W, parser_cost, comb['missing'], reports, shadows)
    d.update({'shadows': shadows, 'protocol': PROTOCOL, 'phase': 'validation',
              'validation_opened': True, 'config_sha256': config_sha,
              'combined_report_sha256': sha256(combined_path)})
    exp.write(output, d)
    print(json.dumps(d, indent=2), flush=True)


# --------------------------------------------------------------------------
# contracts
# --------------------------------------------------------------------------

def self_test():
    def spell(cost):
        return {'id': cost, 'layout': 'normal', 'type_line': 'Creature', 'mana_cost': cost, 'oracle_text': ''}
    m = {'w': spell('{W}'), 'wu': spell('{W}{U}'), 'u': spell('{3}{U}'), 'uu': spell('{2}{U}{U}'), 'b': spell('{B}')}
    rules, rules_v2 = mana.index(m), v2.index(m)
    cands = ('u', 'uu', 'b', 'w')
    pool = ('w',) * 5 + ('u', 'u')
    row = Choice('s1', '2026-01-01T00:00:00Z', cands, (.25, .25, .25, .25), ((0.,) * 8,) * 4, 0)
    ctxv = (.4, -.5, -.1, -.1, .2, -.4)
    zero = Arm(None, (0.,) * 6, lambda n: 0., .5, .5)
    out = zero.apply([(row, pool, 8)], rules_v2, rules)[0][0]
    assert weights(out, skill.APPLY) == weights(row, skill.ZERO)
    w = [0.] * 6 + [.5, .4, .5, .4]          # k2/k3plus boosts only
    calo = Arm(w, (0.,) * 6, lambda n: 0., .5, .5)
    got = weights(calo.apply([(row, pool, 8)], rules_v2, rules)[0][0], skill.APPLY)
    expect = cal.calibrated_support(row.support, pool, cands, rules_v2, rules, w)
    assert max(abs(a - b) for a, b in zip(got, expect)) < 1e-12
    t = {}
    full = Arm(w, ctxv, lambda n: {'u': .3, 'b': -.2}.get(n, 0.), 1., 1.)
    full.apply([(row, pool, 8)], rules_v2, rules, t)
    assert t['skill_max'] <= 20
    # Skill part stays inside the clip regardless of calibration.
    d = [f[6] for f in full.apply([(row, pool, 8)], rules_v2, rules)[0][0].features]
    lw = cal.log_weights(pool, cands, rules_v2, rules, w)
    assert max(abs(x - y) for x, y in zip(d, lw)) <= mana.HALF_SPAN + 1e-12
    # Card functions: contrast, strong and rarity fallback for unseen names.
    L = {'models': {'elite': {'effects': {'u': .3}, 'means': {'rare': .2}},
                    'control': {'effects': {'u': .1}, 'means': {'rare': .05}}}, 'outcome': {'beta': 2.}}
    g = lambda n: 'rare'
    assert abs(card_function(L, 'contrast', {}, g)('u') - .2) < 1e-12
    assert abs(card_function(L, 'contrast', {}, g)('x') - .15) < 1e-12
    assert abs(card_function(L, 'strong', {}, g)('x') - .2) < 1e-12
    assert card_function(L, 'outcome', {'u': .5}, g)('u') == 1. and card_function(L, 'outcome', {}, g)('x') == 0.
    # Loss clusters are paired across arms.
    cb = cluster_bank('dft', 'elite', {'a': [('s', 1.), ('s', 2.), ('t', 1.)], 'b': [('s', .5), ('s', 1.), ('t', 1.)]})
    assert cb['total'] == [3., 4., 2.5]
    # Decision paths: layer-on accepted / falls back to layer-off / falls back to refit.
    def ci(lo, hi):
        return {'delta': (lo + hi) / 2, 'ci95': [lo, hi]}
    def scope(on_cal_ok=True, auc_vs_refit=-.001, ll_vs_refit=-.0001):
        conf = {a + '|1': {'auc': .57 + (.001 if a.endswith('strong') else 0), 'delta_ci95': [.005, .02]} for a in ARMS}
        paired = {f'{a}_vs_{b}': ci(auc_vs_refit, .004) for a, b in pairs_for_simulation()}
        loss = {'elite': {}, 'control': {}}
        for c in COHORTS:
            for n in NEW:
                loss[c][f'{n}_vs_refit'] = ci(ll_vs_refit - .0002, ll_vs_refit)
            for l in LAYERS:
                for card in ('strong', 'outcome'):
                    loss[c][f'{l}-{card}_vs_{l}-contrast'] = ci(.0001, .0003)   # strong-only fails its LL rule
        strata = {f'{a}/{b}': {n: {'O/E': 1.} for n in ARMS} for a, b in STRATA}
        if not on_cal_ok:
            for n in NEW:
                if n.startswith('on-'):
                    strata['k2/single-X'][n]['O/E'] = 1.2
        outs = {f'{l}-{c}_vs_{l}-contrast': {'status': 'complete', 'revised_vs_full_ci95': [.0001, .001]}
                for l in LAYERS for c in ('strong', 'outcome')}
        return {'simulation': {'configurations': conf, 'paired': paired}, 'loss': loss, 'strata': strata, 'outcomes': outs}
    arm_ok = {'premier_guardrail_failures': [], 'traditional_guardrail_failures': [], 'validation_skill_maximum': 19,
              'recovered_cost': {'offers': 10, 'sum_delta': -5}, 'unavailable_formats': []}
    per_arm = {n: dict(arm_ok) for n in ARMS}
    lofo = {f'{l}-{c}': {'formats': len(exp.SETS), 'failures': []} for l in LAYERS for c in ('contrast', 'outcome')}
    Wt = {'lofo_min_agreement': 31}
    parser_cost = {'offers': 10, 'sum_delta': -8}
    shadows = {f'{l}-{c}': {'parity_complete': True, 'skill_maximum': 19} for l in LAYERS for c in CARDS}
    reps = {CUBE: {'outcome_available': True}}
    good = {'strict_mixed': scope(), 'legacy_mixed': scope()}
    d = decide(good, per_arm, lofo, Wt, parser_cost, [], reps, shadows)
    assert d['packages']['on']['card_term'] == 'outcome' and d['recommended'] == 'layer-on on-outcome', d
    badcal = {'strict_mixed': scope(on_cal_ok=False), 'legacy_mixed': scope()}
    d = decide(badcal, per_arm, lofo, Wt, parser_cost, [], reps, shadows)
    assert d['recommended'] == 'layer-off off-outcome', d['recommended']
    worse = {'strict_mixed': scope(on_cal_ok=False, auc_vs_refit=-.003), 'legacy_mixed': scope()}
    d = decide(worse, per_arm, lofo, Wt, parser_cost, [], reps, shadows)
    assert d['recommended'].startswith('current reviewed refit'), d['recommended']
    assert decide(good, per_arm, lofo, None, parser_cost, [], reps, shadows)['recommended'] == 'layer-off off-outcome'
    assert decide(good, per_arm, lofo, Wt, parser_cost, [], reps)['status'] == 'pending production shadow'
    print('Combined v7 contracts passed: zero-arm parity, calibration-only parity, clip on skill alone, card terms, paired losses.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--stage', choices=('fit', 'measure', 'aggregate', 'decision'))
    p.add_argument('--set')
    for k in ('prior', 'weights', 'snapshot', 'output', 'fits', 'registry', 'reviewed', 'banks',
              'reviewed-combined', 'combined', 'shadows'):
        p.add_argument('--' + k, type=Path)
    a = p.parse_args()
    if a.self_test:
        self_test()
        return
    ctx.EXPECTED = set(exp.SETS)
    if a.stage == 'fit':
        fit_stage(a.set, a.prior, a.weights, a.snapshot, a.output)
    elif a.stage == 'measure':
        measure_stage(a.set, a.prior, a.fits, a.registry, a.reviewed, a.weights, a.snapshot, a.output)
    elif a.stage == 'aggregate':
        aggregate(a.banks, a.weights, a.reviewed_combined, a.output)
    elif a.stage == 'decision':
        decision_stage(a.combined, a.shadows, a.weights, a.reviewed_combined, a.output)
    else:
        p.error('stage required')


if __name__ == '__main__':
    main()
