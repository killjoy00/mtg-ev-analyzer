#!/usr/bin/env python3
"""Issue #1863: predeclared context/card scale decision on the residual holdout.

Uses the rarity agent's adopted 70% training fits (post-gate run 46208726331,
A and B dropped, rarity arm) and the same 70/30 split. No refits, no
validation-window reads. The scale multiplies a term after fitting; the
existing centred +/-0.5*ln(1.25) clip still applies to the combined skill
correction.

Arms (no other values):
  1. context 0.5, card 0.5 (current; scored with the incumbent code path)
  2. context 1.0, card 0.5
  3. context 1.0, card 1.0

Predeclared rule (pooled Strict, and pooled Legacy must agree):
- Context 1.0 is adopted if arm 2 vs arm 1 improves strong-player holdout raw
  log loss (upper 95% bound < 0) and holdout separation is non-inferior
  (lower bound >= -0.002).
- If context 1.0 is adopted, card 1.0 is adopted if arm 3 vs arm 2 improves
  holdout separation (lower bound > 0) and strong-player log loss is
  non-inferior (upper bound <= +0.001).
- Otherwise keep 0.5 for that term. Report max skill movement and clip-binding
  rate per arm.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
import math
from pathlib import Path

import numpy as np

import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_second_color_switches as switches
import pool_aware_mana_final as mana
import pool_aware_skill_contrast as skill
from pool_aware_refit import Choice, weights
from pool_aware_diagnostics import grade

PROTOCOL = 'v7-scale-residual-holdout-v1'
POST_GATE_RUN = 46208726331
ARMS = ((.5, .5), (1., .5), (1., 1.))
NAMES = ('ctx0.5_card0.5', 'ctx1.0_card0.5', 'ctx1.0_card1.0')
COMPARISONS = (('arm2_vs_arm1', 0, 1), ('arm3_vs_arm2', 1, 2))
COHORTS = rarity.COHORTS
WIDTH = rarity.WIDTH
CUBE = 'powered-cube'
SOURCE = Path(__file__).resolve()
# per-cluster vector: [n, nll x3, grade hist x3, candidates, clip-bound x3]
N_ARMS = len(ARMS)
OFF_NLL, OFF_HIST = 1, 1 + N_ARMS
OFF_CAND = OFF_HIST + N_ARMS * WIDTH
OFF_CLIP = OFF_CAND + 1
VEC = OFF_CLIP + N_ARMS


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def scaled_choice(row, features, context, cards, lc, lk):
    a = [sum(x * y for x, y in zip(f[:7], context)) for f in features]
    b = [cards.get(n, 0.) for n in row.candidates]
    delta = mana.bounded([lc * x + lk * y for x, y in zip(a, b)])
    return Choice(row.source, row.event_time, row.candidates, row.support,
                  tuple(f[:6] + (d, 0.) for f, d in zip(row.features, delta)), row.chosen), delta


def score_cohort(sid, c, records, rules, context_all, cards):
    clusters = defaultdict(lambda: np.zeros(VEC))
    local = {d: i for i, d in enumerate(sorted({r.source for r, _, _ in records},
             key=lambda d: hashlib.sha256((rarity.PROTOCOL + '|' + sid + '|' + d).encode()).digest()))}
    bank, movement = [], [0] * N_ARMS
    parity_checked = 0
    for r, pool, k in records:
        x = clusters[r.source]
        x[0] += 1
        ctx = rarity.bucket(context_all, k)
        feats = switches.fit_features(r, pool, rules).features
        g6 = grade(weights(r, skill.ZERO))
        grades = []
        for i, (lc, lk) in enumerate(ARMS):
            if i == 0:
                # Incumbent served path, byte-for-byte the rarity agent's scorer.
                p = stage.probabilities(r, pool, k, rules, ctx, cards)
                ch, delta = scaled_choice(r, feats, ctx, cards, lc, lk)
                if parity_checked < 500:
                    q = weights(ch, skill.APPLY)
                    if max(abs(u - v) for u, v in zip(p, q)) > 1e-9:
                        raise ValueError('scaled scorer does not reproduce incumbent at 0.5/0.5')
                    parity_checked += 1
            else:
                ch, delta = scaled_choice(r, feats, ctx, cards, lc, lk)
                p = weights(ch, skill.APPLY)
            x[OFF_NLL + i] -= math.log(p[r.chosen])
            g = grade(p)
            x[OFF_HIST + i * WIDTH + g[r.chosen]] += 1
            x[OFF_CLIP + i] += sum(abs(d) >= mana.HALF_SPAN - 1e-12 for d in delta)
            movement[i] = max(movement[i], max(abs(u - v) for u, v in zip(g, g6)))
            grades.append(g[r.chosen])
        x[OFF_CAND] += len(r.candidates)
        if len(r.candidates) >= 4:
            bank.append([c, local[r.source], k, rarity.scoring.band(r.support), *grades])
    arr = np.stack([clusters[d] for d in sorted(clusters)])
    n = len(arr)
    rng = np.random.default_rng(rarity.seed(sid, c))
    boot = np.empty((rarity.DRAWS, VEC))
    for j in range(rarity.DRAWS):
        boot[j] = np.bincount(rng.integers(0, n, size=n), minlength=n) @ arr
    return {'drafts': n, 'total': arr.sum(axis=0).tolist(), 'bootstrap': boot.tolist(),
            'max_skill_movement_vs_v6': movement, 'parity_rows': parity_checked}, bank


def measure(sid, prior_folder, report_path, output):
    import pool_aware_skill_expansion as exp
    import pool_aware_skill_reviewed_validation as reviewed
    import pool_aware_v7_refit as refit
    rep = json.loads(Path(report_path).read_text())
    if (rep['set'] != sid or rep['surviving_changes'] != {'A': False, 'B': False}
            or rep['context_structure'] != 'single' or not rep['training_only_model_artifact']):
        raise ValueError('post-gate rarity report identity mismatch')
    prior = reviewed.frozen_prior(prior_folder, sid)
    e, o, metadata, _, prov, _, _, _ = refit.prepare(sid, exp.directory(sid) / 'manifest.json', prior, 'residual')
    if prov['phase'] != 'residual' or any(len(rs) != prior['fit'][c]['decisions'] for c, rs in zip(COHORTS, (e, o))):
        raise ValueError('residual cohort mismatch')
    train, test, split = stage.split(e, o)
    if split != rep['split']:
        raise ValueError('locked 70/30 split mismatch')
    rules = mana.index(metadata)
    old = stage.final
    try:
        switches.configure(False, False)
        stage.final = switches
        context, cards = rarity.params(rep['training_models'], 'rarity')
        cohorts, bank = {}, []
        for c in COHORTS:
            cohorts[c], rows = score_cohort(sid, c, test[c], rules, context, cards)
            bank.extend(rows)
            # Arm 1 must reproduce the rarity agent's adopted rarity-arm holdout loss.
            expected = rep['cohorts'][c]['total'][2]
            if not math.isclose(cohorts[c]['total'][OFF_NLL], expected, rel_tol=1e-10, abs_tol=1e-8):
                raise ValueError(f'arm-1 holdout loss parity failure {c}: {cohorts[c]["total"][OFF_NLL]} vs {expected}')
    finally:
        stage.final = old
        switches.configure(True, True)
    profiles = {}
    for name, i, j in COMPARISONS:
        pair = [row[:4] + [row[4 + i], row[4 + j]] for row in bank]
        profiles[name] = rarity.profile_auc(sid, pair)
    result = {'protocol': PROTOCOL, 'phase': 'residual', 'partition': 'last_30_percent', 'set': sid,
              'release_allowed': False, 'evidence_class': rep['evidence_class'], 'split': split,
              'post_gate_run': POST_GATE_RUN, 'post_gate_report_sha256': sha256(report_path),
              'runner_sha256': sha256(SOURCE), 'arms': dict(zip(NAMES, ARMS)),
              'cohorts': cohorts, 'profile_auc': profiles}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, allow_nan=False))
    print(json.dumps({'set': sid, 'decisions': {c: cohorts[c]['total'][0] for c in COHORTS},
                      'max_movement': {c: cohorts[c]['max_skill_movement_vs_v6'] for c in COHORTS},
                      'profiles': {k: v['status'] for k, v in profiles.items()}}), flush=True)


def interval(samples):
    return rarity.interval(samples)


def loss_delta(totals, boots, i, j):
    t, b = np.asarray(totals), np.asarray(boots)
    n = t[0]
    return {'arm_i': float(t[OFF_NLL + i] / n), 'arm_j': float(t[OFF_NLL + j] / n),
            'delta': float((t[OFF_NLL + j] - t[OFF_NLL + i]) / n),
            'ci95': interval((b[:, OFF_NLL + j] - b[:, OFF_NLL + i]) / b[:, 0])}


def separation(reports, name, i, j):
    # Mirrors rarity.separation: decision-weighted within-format AUCs; fall back
    # to pick-level AUC for the whole scope if any format lacks profiles.
    w = np.array([sum(r['cohorts'][c]['total'][0] for c in COHORTS) for r in reports], dtype=float)
    w /= w.sum()
    use_profiles = all(r['profile_auc'][name]['status'] == 'measured' for r in reports)
    if use_profiles:
        point = np.array([r['profile_auc'][name]['point'] for r in reports])
        samples = []
        for d in range(rarity.DRAWS):
            draw = [r['profile_auc'][name]['bootstrap'][d] for r in reports]
            if all(x is not None for x in draw):
                samples.append(w @ np.asarray(draw))
        if len(samples) < .9 * rarity.DRAWS:
            use_profiles = False
    if not use_profiles:
        def pick(e, o):
            return [rarity.auc_hist(np.asarray(e)[OFF_HIST + a * WIDTH:OFF_HIST + (a + 1) * WIDTH],
                                    np.asarray(o)[OFF_HIST + a * WIDTH:OFF_HIST + (a + 1) * WIDTH]) for a in (i, j)]
        point = np.array([pick(r['cohorts']['elite']['total'], r['cohorts']['control']['total']) for r in reports])
        per = np.array([[pick(a, b) for a, b in zip(r['cohorts']['elite']['bootstrap'], r['cohorts']['control']['bootstrap'])]
                        for r in reports])
        samples = np.einsum('f,fda->da', w, per)
    p = w @ point
    draws = np.asarray(samples)
    return {'method': 'eight-pick profile AUC' if use_profiles else 'pick-level AUC',
            'arm_i': float(p[0]), 'arm_j': float(p[1]), 'delta': float(p[1] - p[0]),
            'ci95': interval(draws[:, 1] - draws[:, 0]), 'valid_draws': len(draws)}


def scope_stats(reports):
    out = {'formats': [r['set'] for r in reports], 'comparisons': {}}
    for name, i, j in COMPARISONS:
        cs = {}
        for c in COHORTS:
            t = np.sum([r['cohorts'][c]['total'] for r in reports], axis=0)
            b = np.sum([r['cohorts'][c]['bootstrap'] for r in reports], axis=0)
            cs[c] = loss_delta(t, b, i, j)
        out['comparisons'][name] = {'raw_log_loss': cs, 'separation': separation(reports, name, i, j)}
    clip = {}
    for a, nm in enumerate(NAMES):
        cand = sum(r['cohorts'][c]['total'][OFF_CAND] for r in reports for c in COHORTS)
        bound = sum(r['cohorts'][c]['total'][OFF_CLIP + a] for r in reports for c in COHORTS)
        mov = max(max(r['cohorts'][c]['max_skill_movement_vs_v6'][a] for c in COHORTS) for r in reports)
        clip[nm] = {'clip_binding_rate': bound / cand, 'max_skill_movement_vs_v6': mov}
    out['per_arm'] = clip
    return out


def decide(strict, legacy):
    def ctx_ok(s):
        c = s['comparisons']['arm2_vs_arm1']
        return c['raw_log_loss']['elite']['ci95'][1] < 0 and c['separation']['ci95'][0] >= -.002
    def card_ok(s):
        c = s['comparisons']['arm3_vs_arm2']
        return c['separation']['ci95'][0] > 0 and c['raw_log_loss']['elite']['ci95'][1] <= .001
    context = ctx_ok(strict) and ctx_ok(legacy)
    card = context and card_ok(strict) and card_ok(legacy)
    return {'context_scale': 1.0 if context else .5, 'card_scale': 1.0 if card else .5,
            'criteria': {'context': {'strict': ctx_ok(strict), 'legacy': ctx_ok(legacy)},
                         'card_evaluated': context,
                         'card': {'strict': card_ok(strict), 'legacy': card_ok(legacy)} if context else None}}


def aggregate(folder, output, summary):
    reports = {}
    for path in sorted(folder.rglob('scale-*.json')):
        r = json.loads(path.read_text())
        if r['protocol'] != PROTOCOL or r['set'] in reports or r['runner_sha256'] != sha256(SOURCE):
            raise ValueError('scale report identity mismatch: ' + path.name)
        reports[r['set']] = r
    if len(reports) != 31:
        raise ValueError('expected 31 formats, got ' + str(sorted(reports)))
    strict = [r for s, r in sorted(reports.items()) if s != CUBE and r['evidence_class'] == 'strict_game_time']
    legacy = [r for s, r in sorted(reports.items()) if s != CUBE and r['evidence_class'] != 'strict_game_time']
    scopes = {'Strict': scope_stats(strict), 'Legacy': scope_stats(legacy), 'Powered Cube': scope_stats([reports[CUBE]])}
    result = {'protocol': PROTOCOL, 'phase': 'residual', 'release_allowed': False,
              'post_gate_run': POST_GATE_RUN, 'runner_sha256': sha256(SOURCE),
              'arms': dict(zip(NAMES, ARMS)), 'scopes': scopes,
              'decision': decide(scopes['Strict'], scopes['Legacy']),
              'formats': {s: {'post_gate_report_sha256': r['post_gate_report_sha256'], 'split': r['split']}
                          for s, r in sorted(reports.items())}}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    lines = ['# v7 context/card scale decision (residual 70/30 holdout)', '',
             f"Decision: context scale {result['decision']['context_scale']}, card scale {result['decision']['card_scale']}",
             'Criteria: ' + json.dumps(result['decision']['criteria']), '']
    for scope, s in scopes.items():
        lines += [f'## {scope}', '', '| Comparison | Strong log-loss delta [95% CI] | Ordinary log-loss delta [95% CI] | Separation delta [95% CI] (method) |',
                  '|---|---|---|---|']
        for name, c in s['comparisons'].items():
            e, o, a = c['raw_log_loss']['elite'], c['raw_log_loss']['control'], c['separation']
            lines.append(f"| {name} | {e['delta']:+.6f} [{e['ci95'][0]:+.6f}, {e['ci95'][1]:+.6f}] | "
                         f"{o['delta']:+.6f} [{o['ci95'][0]:+.6f}, {o['ci95'][1]:+.6f}] | "
                         f"{a['delta']:+.6f} [{a['ci95'][0]:+.6f}, {a['ci95'][1]:+.6f}] ({a['method']}) |")
        lines += ['', '| Arm | Clip-binding rate | Max skill movement vs v6 |', '|---|---:|---:|']
        for nm, v in s['per_arm'].items():
            lines.append(f"| {nm} | {v['clip_binding_rate']:.4f} | {v['max_skill_movement_vs_v6']} |")
        lines.append('')
    summary.write_text('\n'.join(lines) + '\n')
    print(json.dumps(result['decision'], indent=2))


def self_test():
    def spell(cost):
        return {'id': cost, 'layout': 'normal', 'type_line': 'Creature', 'mana_cost': cost, 'oracle_text': ''}
    m = {'w': spell('{W}'), 'u': spell('{U}'), 'b': spell('{B}')}
    rules = mana.index(m)
    names = ('w', 'u', 'b')
    row = Choice('t', '2026-01-01T00:00:00Z', names, (.4, .35, .25), ((0.,) * 8,) * 3, 0)
    pool = ('w',) * 6
    switches.configure(False, False)
    old = stage.final
    try:
        stage.final = switches
        ctx = (.5, -.6, -.1, -.1, .4, -.6, 0.)
        cards = {'w': .1, 'u': -.2}
        feats = switches.fit_features(row, pool, rules).features
        p = stage.probabilities(row, pool, 7, rules, ctx, cards)
        q = weights(scaled_choice(row, feats, ctx, cards, .5, .5)[0], skill.APPLY)
        assert max(abs(a - b) for a, b in zip(p, q)) < 1e-12
        _, d2 = scaled_choice(row, feats, ctx, cards, 1., .5)
        _, d1 = scaled_choice(row, feats, ctx, cards, .5, .5)
        assert max(abs(x) for x in d2) <= mana.HALF_SPAN + 1e-15
        assert abs(sum(d1)) < 1e-12 or max(abs(x) for x in d1) >= mana.HALF_SPAN - 1e-12
    finally:
        stage.final = old
        switches.configure(True, True)
    t = np.zeros(VEC); t[0] = 10; t[OFF_NLL] = 12; t[OFF_NLL + 1] = 11
    b = np.tile(t, (rarity.DRAWS, 1))
    d = loss_delta(t, b, 0, 1)
    assert abs(d['delta'] + .1) < 1e-12 and d['ci95'][1] < 0
    def scope(ctx_upper, sep_lower, card_sep_lower, card_upper):
        return {'comparisons': {
            'arm2_vs_arm1': {'raw_log_loss': {'elite': {'ci95': [-1, ctx_upper]}}, 'separation': {'ci95': [sep_lower, 1]}},
            'arm3_vs_arm2': {'raw_log_loss': {'elite': {'ci95': [-1, card_upper]}}, 'separation': {'ci95': [card_sep_lower, 1]}}}}
    assert decide(scope(-.001, -.001, .0001, .0005), scope(-.001, -.001, .0001, .0005)) ['card_scale'] == 1.
    assert decide(scope(-.001, -.001, -.0001, .0005), scope(-.001, -.001, .0001, .0005))['card_scale'] == .5
    assert decide(scope(.0001, -.001, .1, 0), scope(-.001, -.001, .1, 0))['context_scale'] == .5
    assert decide(scope(.0001, -.001, .1, 0), scope(-.001, -.001, .1, 0))['card_scale'] == .5
    assert decide(scope(-.001, -.003, .1, 0), scope(-.001, -.001, .1, 0))['context_scale'] == .5
    print('Scale holdout: incumbent parity, clip bound, loss deltas and predeclared decision contracts passed.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--set')
    p.add_argument('--prior', type=Path)
    p.add_argument('--report', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--aggregate', type=Path)
    p.add_argument('--summary', type=Path)
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.aggregate:
        aggregate(a.aggregate, a.output, a.summary)
    elif a.set:
        measure(a.set, a.prior, a.report, a.output)
    else:
        p.error('stage required')


if __name__ == '__main__':
    main()
