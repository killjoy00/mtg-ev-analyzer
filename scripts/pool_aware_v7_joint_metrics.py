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
from dataclasses import replace
import hashlib
import json
import math
from pathlib import Path
import random
import subprocess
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

PROTOCOL = 'v7-joint-reviewed-metrics-v3'
FROZEN_ARM = 'J2-s1'
MAIN_RUN = 46284666821
WOE_RUN = 46310120996
MOM_RUN = 46316888773
POOLED_ARTIFACT_SHA256 = '39d42941b65fc0dae93844ea99447af1d6680f284c091e85658c79fc512a34f3'
FROZEN_TEMPERATURES = {'J': {'strict': 1.1, 'legacy': 1.1, 'powered-cube': 1.},
                       'v6': {'strict': 1.75, 'legacy': 1.65, 'powered-cube': 1.75}}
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


def frozen_configuration(path, *, phase, require_tau=True):
    """Read owner configuration, not a locally fitted grade map.

    Development may test recipe-frozen configuration before module pinning;
    the single validation read requires the completed frozen configuration.
    Neither path estimates tau or temperature.
    """
    c = read_json(path)
    require(c.get('protocol') == 'v7-joint-v1' and c.get('issue') == 1863
            and c.get('status') in ('recipe-frozen', 'frozen'), 'frozen recipe configuration required')
    require(c['recipe']['name'] == FROZEN_ARM and c['recipe']['tau_struct'] == 1.,
            'frozen recipe mismatch')
    require(c['development_evidence']['develop_runs'] == {
        'round3_main': MAIN_RUN, 'round3_woe': WOE_RUN,
        'round3_mom_and_31_format_aggregate': MOM_RUN}
        and c['development_evidence']['pooled_artifact_sha256'] == POOLED_ARTIFACT_SHA256,
        'frozen development provenance mismatch')
    for arm, values in FROZEN_TEMPERATURES.items():
        require(c['temperature_exponents'][arm] == values, 'frozen temperature mismatch')
    require('tempered' in c['map_b']['definition'].lower()
            and 'grading-map agent' in c['map_b']['source'].lower(), 'Map B definition/source mismatch')
    if require_tau:
        for k in ('tau_regular', 'tau_powered_cube'):
            v = c['map_b'][k]
            require(isinstance(v,(int,float)) and not isinstance(v,bool) and math.isfinite(v) and v > 0,
                    'grading-agent frozen ' + k + ' unavailable')
    if phase == 'validation':
        require(c['status'] == 'frozen' and c['metrics_module'], 'validation configuration is not frozen')
        pin = c['metrics_module']
        require(isinstance(pin,dict) and (pin.get('sha256') or pin.get('file_sha256')) == sha256(SOURCE),
                'validation metrics module digest mismatch')
    return c


def map_exponent(c, mode, sid):
    if mode == 'A':
        return 1., None
    require(mode == 'B', 'unrecognized grade map')
    key = 'tau_powered_cube' if sid == CUBE else 'tau_regular'
    tau = float(c['map_b'][key])
    return 1. / tau, {'source': 'grading-map-agent', 'tau': {FROZEN_ARM: tau},
                      'scope': 'powered-cube' if sid == CUBE else 'regular',
                      'complete': True}


def frozen_temperatures(c, evidence, sid, path):
    scope = CUBE if sid == CUBE else 'strict' if evidence == 'strict_game_time' else 'legacy'
    t = read_json(path)
    require(t['protocol'] == 'v7-joint-v1' and t['phase'] == 'development'
            and t['validation_opened'] is False and set(t['formats']) == set(exp.SETS),
            'complete corrected round-3 pooled temperature artifact required')
    # The artifact is downloaded by pinned ID and authenticated by ZIP digest
    # in the dry run. For validation the coordinator pins the same artifact.
    require(all(float(t['arms'][arm][k]['temperature_exponent']) == v
                for arm, values in (('v6',FROZEN_TEMPERATURES['v6']),(FROZEN_ARM,FROZEN_TEMPERATURES['J']))
                for k,v in values.items()), 'pooled/frozen temperature mismatch')
    return scope, {'v6': c['temperature_exponents']['v6'][scope],
                   FROZEN_ARM: c['temperature_exponents']['J'][scope]}


def measure(args, prepared=None):
    """Shared validation-callable core. Validation caller supplies already-read data.

    Prepared = (records, outcomes, provenance); records are the two reviewed
    cohorts, not raw archives. This function never reopens the validation window.
    Source run ID identifies the frozen development recipe, source_run_id
    identifies the actual probability export run. Map B is never fitted here.
    """
    sid = args.set
    require(args.arm == [FROZEN_ARM] and len(args.probability) == 1 and args.run_id == MAIN_RUN,
            'only the frozen J2-s1 recipe and main development identity are accepted')
    require(args.phase != 'validation' or (args.authorize_single_validation_read and prepared is not None),
            'validation requires externally prepared single-read data and explicit authorization')
    require(not args.dry_run or (args.phase == 'development' and prepared is None
                                 and not args.authorize_single_validation_read), 'dry-run is development only')
    c = frozen_configuration(args.config_file, phase=args.phase, require_tau=args.grade_map == 'B')
    require(args.grade_map == 'B' or args.phase == 'development', 'Map B is the primary validation map')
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
    temperature_scope, a = frozen_temperatures(c, evidence, sid, args.temperature_file)
    common = {'protocol': PROTOCOL, 'run_id': args.run_id, 'source_run_id': args.source_run_id or args.run_id,
              'phase': args.phase, 'set': sid, 'config_sha256': sha256(args.config_file),
              'temperature_scope': temperature_scope, 'temperature_exponents': a,
              'temperature_sha256': sha256(args.temperature_file), 'pooled_artifact_sha256': POOLED_ARTIFACT_SHA256,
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
        require(args.phase == 'development' and source['protocol'] == 'v7-joint-v1'
                and source['validation_opened'] is False
                and source['set'] == sid and source['evidence_class'] == evidence
                and source['rows']['holdout_strong'] == len(elite)
                and source['rows']['holdout_ordinary'] == len(ordinary), 'development artifact identity mismatch')
        actual_recipe = source['arms'][FROZEN_ARM]['config']
        require(all(actual_recipe[k] == v for k,v in c['recipe'].items()), 'export recipe mismatch')
        require(args.source_run_id == (MOM_RUN if sid == 'mom' else WOE_RUN if sid == 'woe' else MAIN_RUN),
                'format source run mismatch')
        common['tables_sha256'] = source['tables_sha256']
        # Compare against the fit's independently exported raw and grid-loss
        # sufficient statistics, with no matching/rounding of chosen labels.
        with np.load(args.development_report.parent / 'draft-losses.npz', allow_pickle=False) as z:
            grid = list(source['grid'])
            expected = {}
            for arm in ('v6', FROZEN_ARM):
                require(int(z[arm+'__n'].sum()) == len(elite), 'official strong count mismatch')
                expected[arm] = {kind: float(z[arm+'__loss'][:,grid.index(t)].sum()/len(elite))
                    for kind,t in (('raw',1.),('tempered',a[arm]))}
        common['official_loss_parity'] = expected
    raw = {'v6-control': baseline, **probs}
    tp = {'v6-tempered': {k: temper(p, a['v6']) for k, p in baseline.items()},
          **{n: {k: temper(p, a[n]) for k, p in probs[n].items()} for n in args.arm}}
    # Single preparation, both grades. Map B on tempered probabilities is
    # the owner-selected score; raw Map B is only a sensitivity view.
    for mode in (('B','A') if args.grade_map == 'B' else ('A',)):
        exponent, map_prov = map_exponent(c, mode, sid)
        out = args.output if mode == args.grade_map else args.output / 'comparison-map-A'
        view = {**common, 'grade_map': mode, 'map_provenance': map_prov,
                'map_role': 'primary' if mode == 'B' else 'comparison_only'}
        for metric_phase, ps, control, ref, skip in (
                ('raw',raw,'v6-control','v6',args.tempered_only),
                ('tempered',tp,'v6-tempered','v6-tempered',args.raw_only)):
            if skip:
                continue
            r, bank = measure_phase(sid, records, outcomes, ps, {control:1.,FROZEN_ARM:exponent},
                                    native, native_profile, ref)
            if args.development_report:
                for arm,key in (('v6',ref),(FROZEN_ARM,FROZEN_ARM)):
                    require(abs(r['prediction']['loss'][key]['value']-expected[arm][metric_phase]) < 1e-8,
                            'official exported loss parity mismatch ' + arm + ' ' + metric_phase)
            write_phase(out, {**view, 'acceptance_grade_view': mode == 'B' and metric_phase == 'tempered'},
                        metric_phase, r, bank)
    return {'primary_grade_map': args.grade_map, 'primary_output': args.output,
            'comparison_grade_map': 'A' if args.grade_map == 'B' else None,
            'comparison_output': args.output / 'comparison-map-A' if args.grade_map == 'B' else None}


def evaluate_prepared(*, run_id, arm, probability_file, set_id,
                      prepared, output, temperature_file, config_file, grade_map='B',
                      source_run_id=None, authorize_single_validation_read=False):
    """The single-read coordinator supplies reviewed records, outcomes and provenance.

    The owner configuration is authoritative: J2-s1, fixed temperatures, agent
    tau for regular/Cube, and this module's SHA256. Map A is emitted only as
    a comparison. No archive reader or fitting is invoked by this entrypoint.
    The prepared provenance must identify the validation window. The caller
    is responsible for authenticating the probability export and pooled ZIP.
    """
    require(grade_map == 'B', 'owner selected Map B; Map A is comparison only')
    require(authorize_single_validation_read and prepared is not None,
            'externally prepared single-read data and explicit authorization required')
    args = SimpleNamespace(run_id=run_id, source_run_id=source_run_id, arm=[arm],
        grade_map='B', probability=[Path(probability_file)], set=set_id,
        output=Path(output), config_file=Path(config_file),
        temperature_file=Path(temperature_file),
        dry_run=False, phase='validation', authorize_single_validation_read=True,
        development_report=None, raw_only=False, tempered_only=False, prior=None)
    return measure(args, prepared=prepared)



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
        if r.get('grade_map') != args.grade_map:
            continue
        require(r.get('map_role') == ('primary' if args.grade_map == 'B' else 'comparison_only'),
                'grade map/role mismatch')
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
    require(len({r['config_sha256'] for rs in reports.values() for r in rs.values()}) == 1,
            'mixed frozen configurations')
    if args.grade_map == 'B':
        require(all(r['map_provenance']['source'] == 'grading-map-agent'
                    for rs in reports.values() for r in rs.values()),
                'primary Map B requires agent-supplied tau')
        for scope in ('regular', CUBE):
            tau = {r['map_provenance']['tau'][FROZEN_ARM] for rs in reports.values() for r in rs.values()
                   if r['map_provenance']['scope'] == scope}
            require(len(tau) == 1 or (args.partial and not tau), 'inconsistent frozen tau')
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
            measure(SimpleNamespace(set='dft', arm=[FROZEN_ARM], run_id=MAIN_RUN, probability=[Path('unused')],
                phase='validation', authorize_single_validation_read=True, dry_run=False))
        except ValueError as e:
            require('externally prepared' in str(e), 'wrong validation rejection')
        else:
            raise AssertionError('direct validation access accepted')
    # Exercise the frozen config, two-scope tau, selectable-only temperature
    # rule, and the validation entrypoint without opening any archives.
    import inspect
    require(inspect.signature(evaluate_prepared).parameters['grade_map'].default == 'B',
            'validation default must be Map B')
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / 'config.json'
        t = Path(td) / 'pooled.json'
        m = {'protocol':'v7-joint-v1','issue':1863,'status':'recipe-frozen',
             'recipe':{'name':FROZEN_ARM,'tau_struct':1.},
             'development_evidence':{'develop_runs':{'round3_main':MAIN_RUN,'round3_woe':WOE_RUN,
                 'round3_mom_and_31_format_aggregate':MOM_RUN},'pooled_artifact_sha256':POOLED_ARTIFACT_SHA256},
             'temperature_exponents':FROZEN_TEMPERATURES,
             'map_b':{'definition':'tempered','source':'grading-map agent','tau_regular':1.6,'tau_powered_cube':1.8},
             'metrics_module':None}
        f.write_text(json.dumps(m))
        c = frozen_configuration(f,phase='development')
        require(map_exponent(c,'B','hbg')[0] == map_exponent(c,'B','dft')[0] == 1/1.6
                and map_exponent(c,'B',CUBE)[0] == 1/1.8, 'two-scope tau parity')
        t.write_text(json.dumps({'protocol':'v7-joint-v1','phase':'development','validation_opened':False,
            'formats':sorted(exp.SETS),'arms':{n:{k:{'temperature_exponent':v} for k,v in FROZEN_TEMPERATURES[a].items()}
                for n,a in [('v6','v6'),(FROZEN_ARM,'J')]}}))
        require(frozen_temperatures(c,'legacy_archive','hbg',t) == ('legacy',{'v6':1.65,FROZEN_ARM:1.1}),
                'selectable-only temperature scope')
        try:
            frozen_configuration(f,phase='validation')
        except ValueError as ex:
            require('not frozen' in str(ex), 'incorrect pre-freeze rejection')
        else:
            raise AssertionError('unfrozen config accepted for validation')
        m['status']='frozen';m['metrics_module']={'sha256':sha256(SOURCE)}
        f.write_text(json.dumps(m))
        require(frozen_configuration(f,phase='validation')['recipe']['name']==FROZEN_ARM, 'module pin parity')
        base = dict(run_id=MAIN_RUN,arm=FROZEN_ARM,probability_file=f,set_id='dft',
                    prepared=(records,outcomes,{'phase':'validation'}),output=Path(td)/'result',
                    temperature_file=t,config_file=f,authorize_single_validation_read=True)
        with patch(__name__ + '.measure') as call:
            evaluate_prepared(**base)
            require(call.call_args.args[0].grade_map == 'B', 'Map B primary dispatch')
            try:
                evaluate_prepared(**base,grade_map='A')
            except ValueError as ex:
                require('comparison only' in str(ex), 'wrong Map A rejection')
            else:
                raise AssertionError('Map A accepted as primary')
            require(call.call_count == 1, 'rejected primary made measurement call')
        m['map_b']['tau_regular']=None
        f.write_text(json.dumps(m))
        try:
            frozen_configuration(f,phase='development')
        except ValueError:
            pass
        else:
            raise AssertionError('missing agent tau accepted')
        require(frozen_configuration(f,phase='development',require_tau=False)['recipe']['name']==FROZEN_ARM,
                'comparison-only dry run should not require tau')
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
    p.add_argument('--grade-map', choices=('A','B'))
    p.add_argument('--comparison-only', action='store_true', help='aggregate Map A validation comparison, never primary')
    p.add_argument('--config-file', type=Path)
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
    require(args.run_id == MAIN_RUN and args.output, 'frozen main --run-id and --output required')
    require(not (args.raw_only and args.tempered_only), 'conflicting raw/tempered-only flags')
    if args.phase == 'validation':
        require(args.aggregate, 'validation must call evaluate_prepared, not the CLI')
        expected = 'A' if args.comparison_only else 'B'
        require(args.grade_map in (None, expected), 'Map B is primary; Map A requires --comparison-only')
        require(not args.partial, 'validation aggregation must not be partial')
        args.grade_map = expected
    else:
        require(not args.comparison_only, 'comparison-only flag reserved for validation aggregation')
        args.grade_map = args.grade_map or 'B'
    if args.aggregate:
        require(args.input, '--input required')
        aggregate(args)
    else:
        require(args.phase == 'development', 'validation must call evaluate_prepared, not the CLI')
        require(args.set and args.arm and args.probability and args.prior and args.dry_run
                and args.temperature_file and args.config_file, 'missing frozen development dry-run parameters')
        measure(args)


if __name__ == '__main__':
    main()
