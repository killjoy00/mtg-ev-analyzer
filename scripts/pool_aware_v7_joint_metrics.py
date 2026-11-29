#!/usr/bin/env python3
"""#1863: reviewed joint-model metrics. No fitting or production access.

Development defaults to the last 30% of the reviewed residual window. The
validation phase is an explicit, separate invocation for the single authorised
read; there is no assessment option. Archive IDs and card names stay in memory.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from contextlib import ExitStack
from types import SimpleNamespace
import gzip
from dataclasses import replace
import hashlib
import json
import math
from pathlib import Path
import random
import subprocess
import time
from unittest.mock import patch

import numpy as np

import pool_aware_diagnostics as diag
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_contrast as skill
import pool_aware_skill_expansion as exp
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_combined as combined
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_refit as refit
import scoring_experiment as scoring
from pool_aware_archive import read_json, sha256
from pool_aware_refit import Choice, FEATURES, weights

PROTOCOL = 'v7-joint-reviewed-metrics-v2'
DRAWS = combined.DRAWS
CUBE = 'powered-cube'
COHORTS = ('elite', 'control')
SOURCE = Path(__file__).resolve()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def close(a, b, message):
    require(math.isclose(float(a), float(b), rel_tol=1e-10, abs_tol=1e-10), message)


def equal_tree(a, b, label):
    """Compare whole contributions, including draw indices and missingness."""
    if isinstance(a, dict):
        require(isinstance(b, dict) and a.keys() == b.keys(), label + ' keys')
        for k in a:
            equal_tree(a[k], b[k], label + '/' + k)
    elif isinstance(a, (tuple, list)):
        require(isinstance(b, (tuple, list)) and len(a) == len(b), label + ' length')
        for x, y in zip(a, b):
            equal_tree(x, y, label)
    elif isinstance(a, (int, float)) and not isinstance(a, bool):
        close(a, b, label)
    else:
        require(a == b, label)


def mapped_grade(p, exponent=1.):
    require(math.isfinite(exponent) and exponent > 0, 'invalid grade-map exponent')
    if exponent == 1.:
        return diag.grade(p)
    lead = max(p)
    return [min(95, math.floor(95 * (x / lead) ** exponent + .5)) for x in p]


def temper(p, exponent):
    require(math.isfinite(exponent) and exponent > 0, 'invalid temperature exponent')
    if exponent == 1.:
        return tuple(p)
    a = np.asarray(p, dtype=float)
    with np.errstate(divide='ignore'):
        logits = np.log(a) * exponent
    e = np.exp(logits - logits.max())
    return tuple(e / e.sum())


class CandidateProbability(tuple):
    """Tag only challenger probabilities; v6 always retains its reviewed grade."""


def reviewed_adapter(probabilities, grade_exponent):
    """Route supplied probabilities through unchanged reviewed guard/outcome code.

    Scope patching to this single synchronous invocation. The reviewed modules
    on disk are untouched. Map keys are in-memory Choice object identities.
    """
    original_grade = diag.grade

    def w(row, beta):
        if tuple(beta) == skill.APPLY:
            return CandidateProbability(probabilities[id(row)])
        return weights(row, beta)

    def g(p):
        if isinstance(p, CandidateProbability):
            if grade_exponent == 1.:
                return original_grade(p)
            lead = max(p)
            return [min(95, math.floor(95 * (x / lead) ** grade_exponent + .5)) for x in p]
        return original_grade(p)

    stack = ExitStack()
    for module in (rv, exp, diag):
        stack.enter_context(patch.object(module, 'weights', w))
        stack.enter_context(patch.object(module, 'grade', g))
    return stack


def v6_export_parity(row, exported, audit):
    """Authenticate the *export representation* before computing reviewed v6.

    Tables v2: joint_tables.py:408-409 divides support by its sum. Reviewed
    refit.py:81-90 uses log/exp softmax. These differ at floating-point grade,
    tie and band boundaries even when the underlying support is identical.
    No tolerance can excuse a changed export: it must exactly equal the
    independently reconstructed table vector (or the exact reviewed vector
    for a future exporter). All reviewed metrics use the latter exclusively.
    """
    total = sum(row.support)
    direct = tuple(x / total for x in row.support)
    native = weights(row, skill.ZERO)
    require(exported == direct or exported == native,
            'v6 export is neither exact archived support normalization nor exact reviewed softmax')
    require(np.allclose(exported, native, rtol=2e-13, atol=2e-15),
            'v6 normalized/softmax probability parity failure')
    audit['rows'] += 1
    audit['exact_direct_normalization'] += int(exported == direct)
    audit['exact_reviewed_softmax'] += int(exported == native)
    audit['grade_vector_boundary_rows'] += int(diag.grade(exported) != diag.grade(native))
    audit['chosen_grade_boundary_rows'] += int(diag.grade(exported)[row.chosen] != diag.grade(native)[row.chosen])
    audit['leader_boundary_rows'] += int(diag.leader(row, exported) != diag.leader(row, native))
    audit['difficulty_boundary_rows'] += int(scoring.band(exported) != scoring.band(native))
    audit['maximum_probability_abs_difference'] = max(audit['maximum_probability_abs_difference'],
                                                       max(abs(a-b) for a,b in zip(exported, native)))
    return native


def load_probabilities(path, records, audit=None):
    """Join by original draft ID and pick; reject missing/extra/misaligned rows.

    Joint export (joint_model.py:347-357) stores draft/card *strings*, not
    table ordinals. Check candidate order, cohort, chosen and exact reviewed
    v6 behavior against independently restored archive rows.
    """
    audit = audit if audit is not None else defaultdict(int)
    expected = {(r.source, k): (c, r) for c, rs in enumerate(records) for r, _, k in rs}
    require(len(expected) == sum(map(len, records)), 'duplicate reviewed draft/pick')
    with np.load(path, allow_pickle=False) as archive:
        fields = ('rows', 'draft', 'pick', 'cohort', 'chosen', 'cand_offsets',
                  'card', 'probability', 'v6_probability')
        require(all(k in archive.files for k in fields), 'missing probability fields')
        # NPZ indexing decompresses a member on each access; cache once.
        z = {k: archive[k] for k in fields}
        n = len(z['rows'])
        require(n == len(expected), 'probability/archive decision count mismatch')
        require(all(z[k].ndim == 1 for k in fields), 'invalid probability dimensions')
        require(all(len(z[k]) == n for k in fields[:5]), 'invalid row shapes')
        require(np.issubdtype(z['rows'].dtype, np.integer)
                and len(np.unique(z['rows'])) == n and np.min(z['rows']) >= 0,
                'invalid exported row index')
        offsets = z['cand_offsets']
        require(np.issubdtype(offsets.dtype, np.integer) and len(offsets) == n + 1
                and offsets[0] == 0 and np.all(np.diff(offsets) >= 2)
                and all(len(z[k]) == offsets[-1] for k in fields[6:]), 'invalid candidate offsets')
        require(z['draft'].dtype.kind == 'U' and z['card'].dtype.kind == 'U',
                'draft/card strings required; never guess ordinal identities')
        for k in ('pick', 'cohort', 'chosen'):
            require(np.issubdtype(z[k].dtype, np.integer), 'noninteger ' + k)
        values = {}
        seen = set()
        for i in range(n):
            key = (str(z['draft'][i]), int(z['pick'][i]))
            require(key in expected and key not in seen, 'unmatched/duplicate exported draft-pick')
            seen.add(key)
            c, r = expected[key]
            sl = slice(int(offsets[i]), int(offsets[i + 1]))
            require(int(z['cohort'][i]) == c and int(z['chosen'][i]) == r.chosen
                    and tuple(z['card'][sl].tolist()) == r.candidates, 'archive label/candidate parity failure')
            p, q = tuple(map(float, z['v6_probability'][sl])), tuple(map(float, z['probability'][sl]))
            for prob in (p, q):
                require(all(math.isfinite(x) and x >= 0 for x in prob)
                        and math.isclose(sum(prob), 1., rel_tol=1e-10, abs_tol=1e-10),
                        'invalid probability vector')
            v6_export_parity(r, p, audit)
            values[id(r)] = q
        require(seen == set(expected), 'incomplete archive join')
    return values


def local_ids(sid, records, salt):
    return {d: i for i, d in enumerate(sorted({r.source for r, _, _ in records},
            key=lambda d: hashlib.sha256((salt + '|' + sid + '|' + d).encode()).digest()))}


def score_bank(sid, records, probabilities, grade_exponents, salt):
    """Canonical reviewed row ordering; baseline difficulty never changes."""
    names = list(probabilities)
    bank = []
    for c, rs in zip(COHORTS, records):
        local = local_ids(sid, rs, salt)
        for r, _, k in rs:
            if len(r.candidates) < 4:
                continue
            p = weights(r, skill.ZERO)
            # Rarity's native bank uses support for its difficulty band;
            # stat.summarize and combined use the reviewed softmax instead.
            band = scoring.band(r.support if salt == rarity.PROTOCOL else p)
            bank.append([c, local[r.source], k, band, diag.grade(p)[r.chosen],
                         *[mapped_grade(probabilities[a][id(r)], grade_exponents[a])[r.chosen]
                           for a in names]])
    return bank


def rarity_reference_bank(sid, records, native):
    """Independently align native stat.summarize grades to rarity's bank recipe.

    Rarity measure_cohort uses original support bands and a different source
    ordinal salt; do not force its boundary convention to match combined.
    """
    translation = {}
    bands = {}
    for c, rs in zip(COHORTS, records):
        old = local_ids(sid, rs, 'score-bank-v1')
        new = local_ids(sid, rs, rarity.PROTOCOL)
        translation[c] = {old[d]: new[d] for d in old}
        for r, _, k in rs:
            if len(r.candidates) >= 4:
                bands[(c, old[r.source], k)] = scoring.band(r.support)
    return [[c, translation[c][d], k, bands[(c,d,k)], x, y] for c, d, k, b, x, y in native]


def simulation_rows(sid, bank, arms):
    for b in bank:
        require(len(b) == 5 + len(arms), 'invalid multi-arm score bank')
        require(all(type(x) is int and 0 <= x <= 95 for x in b[4:]), 'invalid model-only grade')
        r = next(stat.simulation_rows(sid, [b[:5] + [b[4]]], 'v6-control'))
        r['scores'].update({a + '|1': x for a, x in zip(arms, b[5:])})
        yield r


def profile_many(rows, env, arms, single=None, runs=stat.RUNS, per_draw=stat.BOOTSTRAP_RUNS):
    """Multi-arm equivalent of rarity.profile_auc; retain aligned draw indices.

    For mixed pooled profiles use combined.scope_sim's run counts; the first
    200 draws have the combined pipeline's exact seed schedule, with another
    200 predeclared draws for this audit. Do not substitute pick AUC for profiles.
    """
    names = ['v6', *arms]
    scoring.MODELS, scoring.EXPONENTS = names, [1.]
    scoring.BASELINE, scoring.SEED = stat.BASE, stat.SEED
    try:
        profiles = ctx.profile_request(rows, env, runs, single=single)
    except subprocess.CalledProcessError as exc:
        if 'Insufficient held-out coverage for this run profile' not in (exc.stderr or ''):
            raise
        return {'status': 'unavailable', 'reason': 'insufficient profile coverage'}
    def auc(v):
        return {a: scoring.auc(v['elite'][a + '|1'], v['control'][a + '|1']) for a in names}
    v, n = scoring.simulate(rows, profiles)
    if n < .9 * len(profiles):
        return {'status': 'unavailable', 'reason': 'insufficient distinct source drafts'}
    point = auc(v)
    samples = []
    rng = random.Random(stat.SEED + 1)
    for j in range(DRAWS):
        v, n = scoring.simulate(scoring.resample_sources(rows, rng), profiles[:per_draw], stat.SEED + j)
        samples.append(auc(v) if n >= .9 * min(len(profiles), per_draw) else None)
    if sum(x is not None for x in samples) < .9 * DRAWS:
        return {'status': 'unavailable', 'reason': 'insufficient valid paired profile resamples'}
    return {'status': 'measured', 'point': point, 'bootstrap': samples, 'profiles': len(profiles)}


def compare_profile_reference(actual, native):
    require(actual['status'] == native['status'], 'native profile availability mismatch')
    if native['status'] != 'measured':
        return
    close(actual['point']['v6'], native['point'][0], 'native v6 profile AUC mismatch')
    require(len(actual['bootstrap']) == len(native['bootstrap']), 'profile draw count mismatch')
    for x, y in zip(actual['bootstrap'], native['bootstrap']):
        require((x is None) == (y is None), 'profile draw availability mismatch')
        if x is not None:
            close(x['v6'], y[0], 'native v6 profile bootstrap mismatch')
            close(y[0], y[1], 'native profile zero control mismatch')


def profile_summary(profile, reference='v6', draws=DRAWS):
    if profile['status'] != 'measured':
        return {'status': profile['status'], 'reason': profile.get('reason')}
    point = profile['point']
    samples = [x for x in profile['bootstrap'][:draws] if x is not None]
    return {'status': 'measured' if len(samples) >= .9 * draws else 'insufficient_bootstrap',
            'valid_draws': len(samples), 'arms': {
                a: {'auc': v, 'delta': v - point[reference],
                    'ci95': np.percentile([x[a] - x[reference] for x in samples], [2.5, 97.5]).tolist()
                    if len(samples) >= .9 * draws else None} for a, v in point.items()}}


def prediction_banks(sid, elite, probabilities):
    """Reuse combined.cluster_bank for loss AND top-1: identical resample draws."""
    loss, top = {}, {}
    for a, ps in probabilities.items():
        loss[a] = [(r.source, -math.log(max(ps[id(r)][r.chosen], 1e-300))) for r, _, _ in elite]
        top[a] = [(r.source, float(diag.leader(r, ps[id(r)]) == r.chosen)) for r, _, _ in elite]
    return {k: combined.cluster_bank(sid, 'elite', v) for k, v in (('loss', loss), ('top1', top))}


def pool_bank(banks, reference):
    names = banks[0]['names']
    require(all(b['names'] == names for b in banks), 'unpaired bootstrap column order')
    t = np.sum([b['total'] for b in banks], axis=0)
    d = np.sum([b['bootstrap'] for b in banks], axis=0)
    require(d.shape == (DRAWS, len(names) + 1) and t[0] > 0 and np.all(d[:, 0] > 0), 'empty/invalid bootstrap')
    j = names.index(reference) + 1
    return {a: {'value': float(t[i] / t[0]), 'delta': float((t[i] - t[j]) / t[0]),
                'ci95': np.percentile((d[:, i] - d[:, j]) / d[:, 0], [2.5, 97.5]).tolist()}
            for i, a in enumerate(names, 1)}


def guard_sufficient(elite, base, candidate):
    """Aggregate-only sufficient statistics for the reviewed cluster-normal CI."""
    by = defaultdict(lambda: [0, 0., 0.])
    for r, _, _ in elite:
        p, q = base[id(r)], candidate[id(r)]
        x = by[r.source]
        x[0] += 1
        x[1] += math.log(max(p[r.chosen], 1e-300)) - math.log(max(q[r.chosen], 1e-300))
        x[2] += int(diag.leader(r, q) == r.chosen) - int(diag.leader(r, p) == r.chosen)
    v = np.asarray(list(by.values()))
    n = v[:, 0]
    return {'drafts': len(v), 'decisions': int(n.sum()), 'sum_n2': float(n @ n),
            'loss': [float(v[:, 1].sum()), float(n @ v[:, 1]), float(v[:, 1] @ v[:, 1])],
            'top1': [float(v[:, 2].sum()), float(n @ v[:, 2]), float(v[:, 2] @ v[:, 2])]}


def pool_guard(entries):
    require(all(x['guard']['status'] == 'measured' for x in entries), 'unavailable per-format guard')
    ss = [x['guard_sufficient'] for x in entries]
    n, g = sum(s['decisions'] for s in ss), sum(s['drafts'] for s in ss)
    n2 = sum(s['sum_n2'] for s in ss)
    def interval(k):
        s, ns, s2 = np.sum([x[k] for x in ss], axis=0)
        delta = s / n
        variance = max(0., float(s2 - 2 * delta * ns + delta * delta * n2))
        se = math.sqrt(g / (g - 1) * variance) / n
        return {'decisions': n, 'drafts': g, 'delta': float(delta),
                'ci95': [float(delta - 1.96 * se), float(delta + 1.96 * se)]}
    base_tail = sum(round(x['guard']['v6_below_25'] * x['guard']['decisions']) for x in entries)
    candidate_tail = sum(round(x['guard']['candidate_below_25'] * x['guard']['decisions']) for x in entries)
    a, b, delta = base_tail / n, candidate_tail / n, (candidate_tail - base_tail) / n
    ll, top = interval('loss'), interval('top1')
    return {'status': 'measured', 'decisions': n, 'drafts': g, 'v6_below_25': a,
            'candidate_below_25': b, 'severe_tail_delta': delta, 'severe_tail_safe': delta <= stat.TAIL_LIMIT,
            'raw_log_loss_delta': ll, 'raw_log_loss_safe': ll['ci95'][1] <= .005,
            'top1_delta': top, 'top1_safe': top['ci95'][0] >= -.01}


def measure_phase(sid, records, outcomes, probs, exponents, native, native_profile, reference):
    """All probabilities map the exact archive rows, with v6 as anchor."""
    elite, ordinary = records
    base = {id(r): weights(r, skill.ZERO) for rs in records for r, _, _ in rs}
    arms = list(probs)
    all_probs = {'v6': base, **probs}
    reports = {}
    for a in arms:
        with reviewed_adapter(probs[a], exponents[a]):
            guard = rv.guard_only(elite)
            actual = exp.outcome_study(sid, elite + ordinary, outcomes)
        entry = {'guard': guard, 'guard_safe': rv.safe(guard), 'outcome_study': actual,
                 'outcomes_vs_v6': ctx.outcome_comparison([(native['outcome'], actual)]),
                 'guard_sufficient': guard_sufficient(elite, base, probs[a])}
        reports[a] = entry
        if guard['status'] == 'measured':
            equal_tree(pool_guard([entry]), guard, 'reviewed cluster interval parity ' + a)
        # Independently reconstruct reviewed v6 contribution via patched zero.
        if a == 'v6-control':
            equal_tree(guard, native['guard'], 'reviewed zero guard parity')
            equal_tree(actual, native['outcome'], 'reviewed zero outcome parity')
            if entry['outcomes_vs_v6']['status'] == 'complete':
                require(entry['outcomes_vs_v6']['revised_vs_v6'] == 0
                        and entry['outcomes_vs_v6']['revised_vs_full'] == 0
                        and entry['outcomes_vs_v6']['revised_vs_v6_ci95'] == [0., 0.],
                        'nonzero outcome control')
    banks = prediction_banks(sid, elite, all_probs)
    pred = {k: pool_bank([v], reference) for k, v in banks.items()}
    close(pred['loss']['v6']['value'], native['prediction']['raw_log_loss'], 'v6 loss parity')
    close(pred['top1']['v6']['value'], native['prediction']['top1'], 'v6 top-1 parity')
    if 'v6-control' in arms:
        for k, b in banks.items():
            i, j = [b['names'].index(a) + 1 for a in ('v6', 'v6-control')]
            require(b['total'][i] == b['total'][j] and all(x[i] == x[j] for x in b['bootstrap']),
                    'nonzero ' + k + ' control')
    canonical = score_bank(sid, records, probs, exponents, 'score-bank-v1')
    require([b[:5] for b in canonical] == [b[:5] for b in native['bank']], 'canonical reviewed bank parity')
    rar = score_bank(sid, records, probs, exponents, rarity.PROTOCOL)
    if 'v6-control' in arms:
        require([b[:5] + [b[5 + arms.index('v6-control')]] for b in rar]
                == rarity_reference_bank(sid, records, native['bank']), 'rarity zero bank parity')
    env = CUBE if sid == CUBE else 'mixed'
    profile = profile_many(list(simulation_rows(sid, rar, arms)), env, arms, single=sid)
    compare_profile_reference(profile, native_profile)
    if 'v6-control' in arms and profile['status'] == 'measured':
        for v in [profile['point'], *[x for x in profile['bootstrap'] if x is not None]]:
            require(v['v6'] == v['v6-control'], 'nonzero profile control')
    return {'reference': reference, 'grade_exponents': exponents, 'arms': reports,
            'prediction_banks': banks, 'prediction': pred, 'profile_auc': profile,
            'profile_summary': profile_summary(profile), 'bank_arms': arms}, canonical


def write_phase(output, common, phase, report, bank):
    d = output / phase
    d.mkdir(parents=True, exist_ok=True)
    bf = d / 'bank.json.gz'
    bf.write_bytes(rv.bank_bytes(common['set'], bank))
    result = {**common, **report, 'metric_phase': phase, 'bank_sha256': sha256(bf)}
    exp.write(d / 'report.json', result)
    print(json.dumps({'set': common['set'], 'metric_phase': phase,
                      'prediction': report['prediction'], 'profile_auc': report['profile_summary'],
                      'guardrails': {a: x['guard'] for a, x in report['arms'].items()},
                      'outcome': {a: x['outcomes_vs_v6'] for a, x in report['arms'].items()}},
                     allow_nan=False), flush=True)


def development_prepare(sid, prior, audit):
    """Development read: enforce eligibility before the reviewed pick parsers.

    The frozen archive is scanned for draft metadata; no validation pick labels
    or outcome values are parsed. Assert the actual eligibility maps at the
    parser boundary, not merely the requested phase string.
    """
    native_picks, native_records = refit.read_picks, refit.read_records
    def baseline(path, sources, *a, **kw):
        require(all(x[0] == 'baseline' for x in sources.values()), 'nonbaseline pick request')
        audit['baseline_sources'] = len(sources)
        return native_picks(path, sources, *a, **kw)
    def residual(path, eligible, *a, **kw):
        require(all(label.startswith('residual_') and info[0] == 'residual'
                    for label, info in eligible.values()), 'nonresidual pick request')
        audit['residual_sources'] = len(eligible)
        audit['residual_ids'] = set(eligible)
        return native_records(path, eligible, *a, **kw)
    with patch.object(refit, 'read_picks', baseline), patch.object(refit, 'read_records', residual):
        data = refit.prepare(sid, exp.directory(sid) / 'manifest.json', prior, 'residual')
    require(data[4]['phase'] == 'residual' and 'baseline_sources' in audit and 'residual_ids' in audit,
            'development read audit incomplete')
    return data


def grading_agent_map(path, run_id, arm, scope, expected_sha256):
    """Read the grading-map agent's complete round-3 report, never refit tau.

    The coordinator pins the exact delivered report digest. The agent's
    round-3 schema is scopes[scope].arms[arm].maps.b.tau. Its coverage
    excludes the three selectable-only formats by design.
    """
    require(path is not None and expected_sha256, 'grading-agent report and pinned SHA256 required')
    require(sha256(path) == expected_sha256, 'grading-agent report digest mismatch')
    m = read_json(path)
    require(m.get('phase') == 'development' and m.get('validation_opened') is False
            and m.get('release_allowed') is False and m.get('run_id') == run_id
            and run_id == 46284666821 and isinstance(m.get('mom_run_id'), int)
            and m['mom_run_id'] > 0 and m.get('missing_formats') == [],
            'complete corrected round-3 grading-agent report required')
    eligible = set(exp.SETS) - set(exp.SELECTABLE)
    require(set(m.get('table_digests', {})) == eligible,
            'grading-agent table digest coverage mismatch')
    scopes = m['scopes']
    members = [s for k in ('strict', 'legacy', CUBE) for s in scopes[k]['formats']]
    require(len(members) == len(set(members)) and set(members) == eligible
            and scopes[CUBE]['formats'] == [CUBE], 'grading-agent scope coverage mismatch')
    require(scope in scopes, 'grading agent must supply explicit tau for selectable-only regular scope')
    tau = float(scopes[scope]['arms'][arm]['maps']['b']['tau'])
    require(math.isfinite(tau) and tau > 0, 'invalid grading-agent tau')
    return tau, {'source': 'grading-map-agent', 'sha256': expected_sha256, 'tau': {arm: tau},
                 'complete': True, 'formats': scopes[scope]['formats'], 'mom_run_id': m['mom_run_id']}


def grade_exponents(args, scope):
    mode = args.grade_map
    if mode == 'A':
        return {a: 1. for a in args.arm}, None
    require(mode == 'B' and args.map_file, 'Map B requires frozen development map file')
    if args.phase == 'validation':
        require(len(args.arm) == 1, 'one frozen arm per validation invocation')
        tau, provenance = grading_agent_map(args.map_file, args.run_id, args.arm[0], scope,
                                            args.grading_agent_sha256)
        return {args.arm[0]: 1. / tau}, provenance
    m = read_json(args.map_file)
    require(m['protocol'] == 'v7-joint-map-b-v1' and m['validation_opened'] is False
            and m['phase'] == 'development' and m['run_id'] == args.run_id,
            'map file identity mismatch')
    require(args.phase != 'validation' or m['complete'] is True, 'validation requires complete frozen Map B')
    require(args.set in m['formats'], 'format missing from map calibration')
    selected = {a: float(m['scopes'][scope][a]['tau']) for a in args.arm}
    require(all(math.isfinite(x) and x > 0 for x in selected.values()), 'invalid frozen tau')
    return {a: 1. / x for a,x in selected.items()}, {'sha256': sha256(args.map_file),
                  'tau': selected, 'complete': m['complete'], 'formats': m['scopes'][scope]['formats']}


def tail_inputs(output, common, elite, baseline, probs):
    """Anonymous sorted chosen-to-leader ratio frequency tables, no draft/card IDs."""
    data = {'protocol': 'v7-joint-map-b-input-v1', 'run_id': common['run_id'],
            'source_run_id': common['source_run_id'], 'set': common['set'], 'scope': common['scope'],
            'phase': 'development', 'validation_opened': False, 'n': len(elite),
            'target_count': sum(diag.grade(baseline[id(r)])[r.chosen] < 25 for r,_,_ in elite),
            'probability_sha256': common['probability_sha256'], 'arms': {}}
    for a, ps in probs.items():
        values, counts = np.unique([ps[id(r)][r.chosen] / max(ps[id(r)]) for r,_,_ in elite], return_counts=True)
        data['arms'][a] = {'ratio': values.tolist(), 'count': counts.tolist()}
    output.mkdir(parents=True, exist_ok=True)
    with gzip.open(output / 'map-b-input.json.gz', 'wt') as f:
        json.dump(data, f, allow_nan=False, separators=(',', ':'))


def measure(args, prepared=None):
    """Shared validation-callable core. Validation caller supplies already-read data.

    Prepared = (records, outcomes, provenance); records are the two reviewed
    cohorts, not raw archives. This function never reopens the validation window.
    Source run ID identifies the frozen development recipe, source_run_id
    identifies the actual probability export run. Map B is never fitted here.
    """
    sid = args.set
    require(len(args.arm) == len(args.probability) and len(set(args.arm)) == len(args.arm),
            'one probability file per unique arm')
    require(all(a not in ('v6', 'v6-control', 'v6-tempered') and not a.endswith('-tempered')
                for a in args.arm), 'reserved arm name')
    require(args.phase != 'validation' or (args.authorize_single_validation_read and prepared is not None),
            'validation requires externally prepared single-read data and explicit authorization')
    require(not args.dry_run or (args.phase == 'development' and prepared is None
                                 and not args.authorize_single_validation_read), 'dry-run is development only')
    split_info = None
    audit = {}
    if prepared is None:
        require(args.phase == 'development' and args.development_report, 'development report required')
        prior = rv.frozen_prior(args.prior, sid)
        e, o, _, path, prov, model, ids, _ = development_prepare(sid, prior, audit)
        del model, ids
        _, holdout, split_info = stage.split(e, o)
        e, o = [holdout[c] for c in COHORTS]
        wanted = {r.source for rs in (e,o) for r,_,_ in rs}
        require(wanted <= audit.pop('residual_ids'), 'outcome request outside residual cohort')
        outcomes = stat.selected_outcomes(path, wanted)
        require(set(outcomes) <= wanted, 'outcome read outside holdout')
        audit.update({'outcome_requested_sources': len(wanted), 'outcome_matched_sources': len(outcomes),
                      'validation_pick_label_parses': 0, 'validation_outcome_parses': 0,
                      'requested_phase': 'residual', 'verified': True})
        print(json.dumps({'set': sid, 'development_read_audit': audit}), flush=True)
    else:
        require(args.phase == 'validation' and not args.development_report, 'prepared data reserved for single validation read')
        (e, o), outcomes, prov = prepared
        require(prov['phase'] == 'validation', 'prepared provenance is not validation')
        require(set(outcomes) <= {r.source for rs in (e,o) for r,_,_ in rs}, 'outcomes outside prepared cohorts')
        prior = {'provenance': prov}
        audit = {'externally_prepared': True, 'metric_module_archive_reads': 0}
    # Zero feature adjustment is the native reviewed v6 control; no change to
    # source, candidate identity, base support or chronology.
    records = tuple([ (replace(r, features=((0.,) * len(FEATURES),) * len(r.candidates)), pool, k)
                      for r, pool, k in rs] for rs in (e, o))
    del e, o
    elite, ordinary = records
    export_audits = {a: defaultdict(int) for a in args.arm}
    probs = {a: load_probabilities(p, records, export_audits[a]) for a, p in zip(args.arm, args.probability)}
    require(all(export_audits[a] == export_audits[args.arm[0]] for a in args.arm),
            'arms disagree on exported v6 parity audit')
    print(json.dumps({'set': sid, 'export_identity_verified': True,
                      'v6_representation_audit': export_audits[args.arm[0]]}), flush=True)
    baseline = {id(r): weights(r, skill.ZERO) for rs in records for r, _, _ in rs}
    cohorts, native_bank = stat.summarize(sid, skill.ZERO, elite, ordinary, outcomes, candidate_name='v6-control')
    native = {'bank': native_bank, 'guard': rv.guard_only(elite),
              'outcome': exp.outcome_study(sid, elite + ordinary, outcomes),
              'prediction': cohorts['elite']['prediction']['v6']}
    native_profile = rarity.profile_auc(sid, rarity_reference_bank(sid, records, native_bank))
    evidence = ((prior['provenance'].get('recovery') or {}).get('chronology') or {}).get(
        'classification', 'strict_game_time')
    scope = CUBE if sid == CUBE else ('regular' if sid in exp.SELECTABLE else
                                     'strict' if evidence == 'strict_game_time' else 'legacy')
    mapped, map_prov = grade_exponents(args, scope)
    common = {'protocol': PROTOCOL, 'run_id': args.run_id, 'source_run_id': args.source_run_id or args.run_id,
              'phase': args.phase, 'set': sid, 'grade_map': args.grade_map, 'map_provenance': map_prov,
              'map_role': ('primary' if args.grade_map == 'B' else 'comparison_only') if args.phase == 'validation' else 'development_comparison',
              'dry_run': args.dry_run, 'read_audit': audit,
              'evidence_class': evidence, 'scope': scope, 'release_allowed': False,
              'validation_opened': args.phase == 'validation', 'preliminary': args.phase == 'development',
              'source_shas': prov['sources'], 'split': split_info, 'code_sha256': sha256(SOURCE),
              'probability_sha256': {a: sha256(p) for a, p in zip(args.arm, args.probability)},
              'decisions': {c: len(rs) for c, rs in zip(COHORTS, records)},
              'v6_representation_audit': dict(export_audits[args.arm[0]]),
              'reviewed_profile_parity': native_profile['status'],
              'reviewed_guard_outcome_zero_control': 'checked'}
    # Verify exported source report identity if supplied; in development the
    # workflow also pins the probability artifact to the exact requested run.
    if args.development_report:
        source = read_json(args.development_report)
        require(args.phase == 'development' and source['validation_opened'] is False
                and source['set'] == sid and source['evidence_class'] == evidence
                and all(a in source['arms'] for a in args.arm)
                and source['rows']['holdout_strong'] == len(elite)
                and source['rows']['holdout_ordinary'] == len(ordinary), 'development artifact identity mismatch')
        common['tables_sha256'] = source['tables_sha256']
    if args.phase == 'development' and args.grade_map == 'A' and not args.tempered_only:
        tail_inputs(args.output, common, elite, baseline, probs)
    raw = {'v6-control': baseline, **probs}
    exponents = {'v6-control': 1., **mapped}
    if not args.tempered_only:
        r, bank = measure_phase(sid, records, outcomes, raw, exponents, native, native_profile, 'v6')
        write_phase(args.output, common, 'raw', r, bank)
    if args.raw_only:
        return
    deadline = time.monotonic() + args.wait_temperature_seconds
    while not args.temperature_file.is_file() and time.monotonic() < deadline:
        time.sleep(15)
    require(args.temperature_file.is_file(), 'pooled temperature artifact unavailable')
    t = read_json(args.temperature_file)
    if args.phase == 'development':
        require(t['phase'] == 'development' and t['validation_opened'] is False
                and set(t['formats']) == set(exp.SETS), 'incomplete or non-development pooled temperature artifact')
    # Validation also uses the caller's frozen development temperature file,
    # never refits a temperature from validation labels.
    require(t['phase'] == 'development' and t['validation_opened'] is False,
            'temperatures must originate from development')
    a = {n: float(t['arms'][n][scope]['temperature_exponent']) for n in ('v6', *args.arm)}
    tp = {'v6-tempered': {k: temper(p, a['v6']) for k, p in baseline.items()},
          **{n: {k: temper(p, a[n]) for k, p in probs[n].items()} for n in args.arm}}
    te = {'v6-tempered': 1., **mapped}
    r, bank = measure_phase(sid, records, outcomes, tp, te, native, native_profile, 'v6-tempered')
    write_phase(args.output, {**common, 'temperature_exponents': a, 'temperature_sha256': sha256(args.temperature_file)},
                'tempered', r, bank)


def evaluate_prepared(*, run_id, arm, probability_file, set_id,
                      prepared, output, temperature_file, map_file=None,
                      grading_agent_sha256=None, grade_map='B',
                      source_run_id=None, authorize_single_validation_read=False):
    """Owner-selected Map B is the sole primary validation grading map.

    The coordinator owns the one validation read and pins the grading-map
    agent's complete development report by SHA256. Both views consume the
    same already-read records, outcomes and probability file. Map A is
    emitted only under comparison-map-A/ and cannot replace primary B.
    No validation archive is opened and tau is never estimated here.
    """
    require(grade_map == 'B', 'owner selected Map B; Map A is comparison only')
    require(authorize_single_validation_read and prepared is not None,
            'externally prepared single-read data and explicit authorization required')
    require(map_file and grading_agent_sha256, 'frozen grading-agent report and SHA256 required')
    output = Path(output)
    # Check provenance and tau before any scoring work. No fallback to the
    # outcome-agent provisional calibration artifact or Map A.
    _, _, prov = prepared
    require(prov['phase'] == 'validation', 'prepared provenance is not validation')
    evidence = ((prov.get('recovery') or {}).get('chronology') or {}).get('classification', 'strict_game_time')
    scope = CUBE if set_id == CUBE else ('regular' if set_id in exp.SELECTABLE else
                                         'strict' if evidence == 'strict_game_time' else 'legacy')
    grading_agent_map(Path(map_file), run_id, arm, scope, grading_agent_sha256)
    args = SimpleNamespace(run_id=run_id, source_run_id=source_run_id, arm=[arm],
        grade_map='B', probability=[Path(probability_file)], set=set_id,
        output=output, map_file=Path(map_file), grading_agent_sha256=grading_agent_sha256,
        temperature_file=Path(temperature_file), wait_temperature_seconds=0,
        dry_run=False, phase='validation', authorize_single_validation_read=True,
        development_report=None, raw_only=False, tempered_only=False, prior=None)
    measure(args, prepared=prepared)
    comparison = SimpleNamespace(**vars(args))
    comparison.grade_map = 'A'
    comparison.output = output / 'comparison-map-A'
    measure(comparison, prepared=prepared)
    return {'primary_grade_map': 'B', 'primary_output': output,
            'comparison_grade_map': 'A', 'comparison_output': comparison.output}



def weighted_profiles(reports):
    """Rarity.separation's fixed within-format decision weights, no estimand substitution."""
    if not all(r['profile_auc']['status'] == 'measured' for r in reports):
        return {'status': 'unavailable', 'reason': 'one or more formats lacks eight-pick profile coverage'}
    w = np.asarray([sum(r['decisions'].values()) for r in reports], dtype=float)
    w /= w.sum()
    profiles = [r['profile_auc'] for r in reports]
    names = list(profiles[0]['point'])
    require(all(set(p['point']) == set(names) for p in profiles), 'profile arm mismatch')
    def mean(xs):
        return {a: float(w @ np.asarray([x[a] for x in xs])) for a in names}
    samples = []
    for j in range(DRAWS):
        x = [p['bootstrap'][j] for p in profiles]
        samples.append(mean(x) if all(v is not None for v in x) else None)
    if sum(x is not None for x in samples) < .9 * DRAWS:
        return {'status': 'unavailable', 'reason': 'insufficient common profile bootstrap draws'}
    return {'status': 'measured', 'point': mean([p['point'] for p in profiles]), 'bootstrap': samples}


def aggregate(args):
    """Require all 31 formats before pooled reporting; per-format files are retained."""
    reports = {'raw': {}, 'tempered': {}}
    banks = {'raw': {}, 'tempered': {}}
    for path in sorted(args.input.rglob('report.json')):
        r = read_json(path)
        if r.get('protocol') != PROTOCOL:
            continue
        if args.phase == 'validation':
            role = 'comparison_only' if args.comparison_only else 'primary'
            if r.get('map_role') != role:
                continue
            require(r['grade_map'] == ('A' if args.comparison_only else 'B'),
                    'validation grade map/role mismatch')
        phase, sid = r['metric_phase'], r['set']
        require(r['run_id'] == args.run_id and r['phase'] == args.phase and r['grade_map'] == args.grade_map
                and r['code_sha256'] == sha256(SOURCE) and sid not in reports[phase],
                'report run/phase/code/identity mismatch')
        bf = path.parent / 'bank.json.gz'
        require(sha256(bf) == r['bank_sha256'], 'score bank digest mismatch')
        b = read_json(bf)
        require(b['set'] == sid, 'score bank format mismatch')
        reports[phase][sid], banks[phase][sid] = r, b['rows']
    selected = ['raw'] if args.raw_only else ['tempered'] if args.tempered_only else ['raw','tempered']
    reports = {k: reports[k] for k in selected}
    banks = {k: banks[k] for k in selected}
    missing = {k: sorted(set(exp.SETS) - set(v)) for k, v in reports.items()}
    require(args.partial or not any(missing.values()), 'incomplete 31-format coverage: ' + str(missing))
    require(all(reports.values()), 'empty metric phase')
    for sid in sorted(set(reports.get('raw',{})) & set(reports.get('tempered',{}))):
        raw, tmp = (reports[p][sid] for p in ('raw', 'tempered'))
        require(raw['probability_sha256'] == tmp['probability_sha256']
                and raw['source_shas'] == tmp['source_shas']
                and raw['decisions'] == tmp['decisions'] and raw['split'] == tmp['split'],
                'raw/tempered row provenance mismatch')
    require('tempered' not in reports or len({r['temperature_sha256'] for r in reports['tempered'].values()}) == 1,
            'inconsistent pooled temperature file')
    require(len(selected)==1 or set(reports['raw'])==set(reports['tempered']), 'phase coverage mismatch')
    scopes = {s: sorted(k for k, v in reports[selected[0]].items() if v['scope'] == s)
              for s in ('strict', 'legacy', CUBE)}
    pooled = {}
    for phase, formats in reports.items():
        pooled[phase] = {}
        for scope, ids in scopes.items():
            if not ids:
                require(args.partial, 'empty scope ' + scope)
                continue
            rs = [formats[s] for s in ids]
            arms = rs[0]['bank_arms']
            require(all(r['bank_arms'] == arms for r in rs), 'inconsistent arm bank')
            weighted = weighted_profiles(rs)
            rows = [row for s in ids for row in simulation_rows(s, banks[phase][s], arms)]
            mixed = profile_many(rows, CUBE if scope == CUBE else 'mixed', arms,
                                 runs=10000, per_draw=2000)
            ref = rs[0]['reference']
            entry = {'sets': ids, 'prediction': {k: pool_bank([r['prediction_banks'][k] for r in rs], ref)
                                                 for k in ('loss', 'top1')},
                     'rarity_weighted_profile_auc': profile_summary(weighted),
                     'combined_mixed_profile_auc': profile_summary(mixed),
                     'combined_reviewed_first_200_draws': profile_summary(mixed, draws=stat.BOOTSTRAP_DRAWS),
                     'profile_contributions': {'rarity_weighted': weighted, 'combined_mixed': mixed},
                     'arms': {}}
            for a in arms:
                entries = [r['arms'][a] for r in rs]
                guard = (pool_guard(entries) if all(x['guard']['status'] == 'measured' for x in entries)
                         else {'status': 'unavailable', 'reason': 'one or more format guards unavailable'})
                # Each outcome contribution has reviewed v6 first and the arm
                # second. Pair with the identical anchor; retrofit can replace
                # the first item in each pair in the final read.
                outcome = exp.combine_outcomes([x['outcome_study'] for x in entries])
                entry['arms'][a] = {'guard': guard, 'guard_safe': rv.safe(guard), 'outcomes_vs_v6': outcome}
            pooled[phase][scope] = entry
    if args.phase == 'validation' and not args.comparison_only:
        require(len({r['map_provenance']['sha256'] for rs in reports.values() for r in rs.values()}) == 1
                and all(r['map_provenance']['source'] == 'grading-map-agent' for rs in reports.values() for r in rs.values()),
                'validation requires one pinned grading-agent report across primary results')
    result = {'protocol': PROTOCOL, 'run_id': args.run_id, 'phase': args.phase,
              'grade_map': args.grade_map, 'map_role': ('comparison_only' if args.comparison_only else 'primary') if args.phase == 'validation' else 'development_comparison',
              'missing_formats': missing, 'partial': any(missing.values()),
              'preliminary': args.phase == 'development', 'release_allowed': False,
              'validation_opened': args.phase == 'validation', 'scopes': scopes, 'pooled': pooled,
              'per_format': {p: {s: {'prediction': r['prediction'], 'profile_auc': r['profile_summary'],
                                     'guardrails': {a: x['guard'] for a, x in r['arms'].items()},
                                     'outcomes': {a: x['outcomes_vs_v6'] for a, x in r['arms'].items()}}
                                 for s, r in v.items()} for p, v in reports.items()}}
    exp.write(args.output, result)
    lines = ['# Development joint metrics — Map ' + args.grade_map if args.phase == 'development' else
             '# Validation joint metrics — Map ' + args.grade_map + (' (comparison only)' if args.comparison_only else ' (primary)'),
             'Missing formats: ' + str(missing),
             '', 'Source run: ' + str(args.run_id) + '. Development tables v2 are not acceptance evidence.' if
             args.run_id == 46265920917 else 'Source run: ' + str(args.run_id) + '.',
             'Grade map is supplied by caller; v6 grades stay as reviewed. No release decision.', '',
             '| View | Scope | Arm | Strong log loss | Top-1 | Profile AUC (weighted / mixed) | Within-skill r | Below 25 |',
             '|---|---|---|---:|---:|---:|---:|---:|']
    def fmt(v):
        return 'n/a' if v is None else f'{v:.5f}'
    for p, scopes_ in pooled.items():
        for s, v in scopes_.items():
            for a in v['prediction']['loss']:
                pa = v['rarity_weighted_profile_auc'].get('arms', {}).get(a, {}).get('auc')
                ma = v['combined_mixed_profile_auc'].get('arms', {}).get(a, {}).get('auc')
                x = v['arms'].get(a, {})
                oc = x.get('outcomes_vs_v6', {})
                g = x.get('guard', {})
                if a == 'v6':
                    control = next(iter(v['arms'].values()))
                    oc = {'skill_aware_r': control['outcomes_vs_v6'].get('v6_r')}
                    g = {'candidate_below_25': control['guard'].get('v6_below_25')}
                lines.append('| ' + ' | '.join([p, s, a, fmt(v['prediction']['loss'][a]['value']),
                    fmt(v['prediction']['top1'][a]['value']), fmt(pa) + ' / ' + fmt(ma),
                    fmt(oc.get('skill_aware_r')), fmt(g.get('candidate_below_25'))]) + ' |')
    args.output.with_suffix('.md').write_text('\n'.join(lines) + '\n')
    print('\n'.join(lines), flush=True)


def self_test():
    import tempfile
    # Full native outcome strata, same draft counts/picks with nonconstant
    # scores and wins. No archive access, no held-out labels.
    records = ([], [])
    outcomes = {}
    for c in range(2):
        for d in range(220):
            source = f'synthetic-{c}-{d}'
            outcomes[source] = ('bucket', d % 8)
            for k in range(1, 9):
                p = (.2 + (d % 7) * .015, .35, .25, .2 - (d % 7) * .015)
                r = Choice(source, '2026-01-01T00:00:00Z', ('A', 'B', 'C', 'D'),
                           p, ((0.,) * len(FEATURES),) * 4, d % 4)
                records[c].append((r, (), k))
    e, o = records
    base = {id(r): weights(r, skill.ZERO) for rs in records for r, _, _ in rs}
    native = exp.outcome_study('dft', e + o, outcomes)
    require(native['status'] == 'complete', 'synthetic outcome coverage')
    guard = rv.guard_only(e)
    with reviewed_adapter(base, 1.):
        equal_tree(exp.outcome_study('dft', e + o, outcomes), native, 'synthetic outcome parity')
        equal_tree(rv.guard_only(e), guard, 'synthetic guard parity')
    g = pool_guard([{'guard': guard, 'guard_sufficient': guard_sufficient(e, base, base)}])
    equal_tree(g, guard, 'synthetic guard pooling parity')
    p = prediction_banks('dft', e, {'v6': base, 'zero': base})
    for k in p:
        z = pool_bank([p[k]], 'v6')['zero']
        require(z['delta'] == 0 and z['ci95'] == [0., 0.], 'synthetic bootstrap zero')
    # Reproduce a real class of floating-point half-up boundary differences.
    # A vector normalized by division is authentic even if the exact
    # reviewed softmax puts a grade on the other side of the boundary.
    v = (.1, .0005263157894736842, .025, .014285714285714287)
    r = Choice('boundary', '2026-01-01T00:00:00Z', ('A','B','C','D'), v,
               ((0.,) * len(FEATURES),) * 4, 1)
    exported = tuple(x / sum(v) for x in v)
    a = defaultdict(int)
    require(v6_export_parity(r, exported, a) == weights(r, skill.ZERO), 'boundary canonicalization')
    require(a['grade_vector_boundary_rows'] == 1 and a['chosen_grade_boundary_rows'] == 1,
            'floating point grade boundary fixture')
    corrupt = list(exported)
    corrupt[0] -= 1e-8
    corrupt[1] += 1e-8
    try:
        v6_export_parity(r, tuple(corrupt), defaultdict(int))
    except ValueError:
        pass
    else:
        raise AssertionError('changed v6 support accepted')
    require(mapped_grade((.5, .25, .25), 1.) == [95, 48, 48], 'grade map rounding')
    require(mapped_grade((.5, .25, .25), .5)[1] > 48, 'grade exponent')
    require(np.allclose(temper((.5, .25, .25), 2.), (2/3, 1/6, 1/6)), 'temperature')
    cohorts, bank = stat.summarize('dft', skill.ZERO, e, o, outcomes, candidate_name='v6-control')
    require(score_bank('dft', records, {'zero': base}, {'zero': 1.}, 'score-bank-v1') == bank,
            'synthetic canonical bank parity')
    rar = rarity_reference_bank('dft', records, bank)
    require(score_bank('dft', records, {'zero': base}, {'zero': 1.}, rarity.PROTOCOL) == rar,
            'synthetic rarity bank parity')
    # Cheap profile check; exact real 400-draw parity is asserted during measure.
    rows = list(simulation_rows('dft', rar, ['zero']))
    scoring.MODELS, scoring.EXPONENTS = ['v6', 'zero'], [1.]
    profile = [[['dft', k, k, 'hard'] for k in range(1, 9)]]
    v, n = scoring.simulate(rows, profile)
    require(n == 1 and all(v[c]['v6|1'] == v[c]['zero|1'] for c in COHORTS), 'synthetic profile zero')
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / 'synthetic.npz'
        rs = [(c, r, k) for c, group in enumerate(records) for r, _, k in group]
        def export(bad=False):
            np.savez_compressed(path, rows=np.arange(len(rs)), draft=np.array([r.source for _, r, _ in rs]),
                pick=np.array([k for _, _, k in rs]), cohort=np.array([c for c, _, _ in rs]),
                chosen=np.array([(r.chosen + int(bad and i == 0)) % 4 for i, (_, r, _) in enumerate(rs)]),
                cand_offsets=np.arange(0, 4 * len(rs) + 1, 4), card=np.array([x for _, r, _ in rs for x in r.candidates]),
                probability=np.array([x for _, r, _ in rs for x in base[id(r)]]),
                v6_probability=np.array([x / sum(r.support) for _, r, _ in rs for x in r.support]))
        export()
        require(load_probabilities(path, records) == base, 'synthetic archive join parity')
        export(True)
        try:
            load_probabilities(path, records)
        except ValueError:
            pass
        else:
            raise AssertionError('misaligned archive label was accepted')
    # The CLI cannot enter the validation path; even an explicitly authorised
    # direct call with no prepared single-read data fails before archive access.
    with patch.object(refit, 'prepare', side_effect=AssertionError('archive opened')):
        try:
            measure(SimpleNamespace(set='dft', arm=['J2'], probability=[Path('unused')],
                phase='validation', authorize_single_validation_read=True, dry_run=False))
        except ValueError as e:
            require('externally prepared' in str(e), 'wrong validation rejection')
        else:
            raise AssertionError('direct validation access accepted')
    # Test the owner-selected validation API without opening any archive.
    import inspect
    require(inspect.signature(evaluate_prepared).parameters['grade_map'].default == 'B',
            'validation default must be Map B')
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / 'grading-agent.json'
        eligible = sorted(set(exp.SETS)-set(exp.SELECTABLE)-{CUBE})
        m = {'phase':'development','validation_opened':False,'release_allowed':False,
             'run_id':46284666821,'mom_run_id':123,'missing_formats':[],
             'table_digests':{s:'synthetic' for s in eligible+[CUBE]},
             'scopes': {k:{'formats':v,'arms':{'J2':{'maps':{'b':{'tau':1.75}}}}}
                        for k,v in [('strict',eligible[:-1]),('legacy',eligible[-1:]),(CUBE,[CUBE])]}}
        f.write_text(json.dumps(m))
        digest = sha256(f)
        tau, provenance = grading_agent_map(f,46284666821,'J2','strict',digest)
        require(tau == 1.75 and provenance['source']=='grading-map-agent', 'agent tau parity')
        base = dict(run_id=46284666821,arm='J2',probability_file=f,set_id=eligible[0],
                    prepared=(records,outcomes,{'phase':'validation'}),output=Path(td)/'result',
                    temperature_file=f,map_file=f,grading_agent_sha256=digest,
                    authorize_single_validation_read=True)
        with patch(__name__ + '.measure') as call:
            # Patch the module by namespace rather than executing validation.
            result = evaluate_prepared(**base)
            require([c.args[0].grade_map for c in call.call_args_list] == ['B','A']
                    and result['comparison_output'].name == 'comparison-map-A',
                    'Map B primary / A comparison contract')
            try:
                evaluate_prepared(**base,grade_map='A')
            except ValueError as ex:
                require('comparison only' in str(ex), 'wrong Map A rejection')
            else:
                raise AssertionError('Map A accepted as primary')
            require(call.call_count == 2, 'rejected primary made measurement call')
        for change in ({'missing_formats':['mom']},{'run_id':46265920917}):
            f.write_text(json.dumps({**m,**change}))
            try:
                grading_agent_map(f,46284666821,'J2','strict',sha256(f))
            except ValueError:
                pass
            else:
                raise AssertionError('incomplete/obsolete map accepted')
    print('Synthetic reviewed metric contracts passed; no archive opened.', flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--aggregate', action='store_true')
    p.add_argument('--set', choices=sorted(exp.SETS))
    p.add_argument('--phase', choices=('development', 'validation'), default='development')
    p.add_argument('--authorize-single-validation-read', action='store_true')
    p.add_argument('--run-id', type=int)
    p.add_argument('--arm', action='append')
    p.add_argument('--probability', type=Path, action='append')
    p.add_argument('--prior', type=Path)
    p.add_argument('--development-report', type=Path)
    p.add_argument('--temperature-file', type=Path)
    p.add_argument('--wait-temperature-seconds', type=int, default=0)
    p.add_argument('--grade-map', choices=('A','B'))
    p.add_argument('--comparison-only', action='store_true', help='aggregate Map A validation comparison, never primary')
    p.add_argument('--map-file', type=Path)
    p.add_argument('--source-run-id', type=int)
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('--partial', action='store_true')
    p.add_argument('--raw-only', action='store_true')
    p.add_argument('--tempered-only', action='store_true')
    p.add_argument('--input', type=Path)
    p.add_argument('--output', type=Path)
    args = p.parse_args()
    if args.self_test:
        self_test()
        return
    require(args.run_id and args.output, '--run-id and --output required')
    require(not (args.raw_only and args.tempered_only), 'conflicting raw/tempered-only flags')
    if args.phase == 'validation':
        require(args.aggregate, 'validation must call evaluate_prepared, not the CLI')
        expected = 'A' if args.comparison_only else 'B'
        require(args.grade_map in (None, expected), 'Map B is primary; Map A requires --comparison-only')
        require(not args.partial, 'validation aggregation must not be partial')
        args.grade_map = expected
    else:
        require(not args.comparison_only, 'comparison-only flag reserved for validation aggregation')
        args.grade_map = args.grade_map or 'A'
    if args.aggregate:
        require(args.input, '--input required')
        aggregate(args)
    else:
        require(args.phase == 'development', 'validation must call evaluate_prepared, not the CLI')
        require(args.set and args.arm and args.probability and args.prior and args.dry_run
                and (args.raw_only or args.temperature_file), 'missing development dry-run parameters')
        require(args.grade_map != 'B' or args.map_file, 'Map B requires --map-file')
        measure(args)


if __name__ == '__main__':
    main()
