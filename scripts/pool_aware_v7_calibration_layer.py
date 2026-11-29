#!/usr/bin/env python3
"""Issue #1863: v7 second-colour calibration layer on v6 support.

The A/B gate (run 46208605290) showed that half-scaled, clipped context
features cannot undo v6's second-colour miscalibration: v6's commitment
buckets put one and two shared-colour pool cards together ("1-2") and count a
multicolour pool card in full toward every colour it shares. This layer is a
v7 component, not a v6 change: a small conditional-logit recalibration of v6
support, fitted at full scale on strong drafters' residual-window choices.

Fixed, predeclared design (owner-approved, issue #1863):
- Strata come from the unchanged gold diagnostic (`strata_offers`). Each
  candidate falls in at most one of ten cells: k1_gold_MX, k1_mono_X,
  k1_other_multicolor, k2, k3plus, each crossed with single-X / multi-X. All
  other candidates are the reference (weight 0).
- One conditional multinomial logit, offset log v6 support, strong cohort,
  full residual windows, all served Pack 1 picks. Total negative log
  likelihood plus 0.5 * ||w||^2 (a light ridge: prior sd 1 log unit). No card
  or context terms. Amended before any real-data fit: the prompt's 0.02
  penalty on the mean-loss scale (copied from the context recipe) is a prior
  precision of about 0.02 * n, which shrinks rare cells such as off-main gold
  by most of their effect; the synthetic recovery contract exposed this.
- One pooled weight set for the 30 non-Cube formats; a separate Powered Cube
  set. New sets use the pooled set.
- Full scale, unclipped. Fit sanity bound |w| < ln(2): a weight at or past
  the bound marks the fit as failed and is reported, never clipped. Amended
  before any real-data fit from the prompt's ln(1.5): the already-measured
  off-main gold miscalibration (v6 O/E 0.676, i.e. log -0.39) sits at ln(1.5),
  so that bound could reject the very effect it exists to protect. The bound
  is a bug guard, not an effect-size limit.
- Leave-one-format-out: refit the pooled set excluding each regular format;
  excluding Cube is the pooled fit itself (31 refits in total).

Residual-window fit quality is NOT evidence: these strata were examined on the
residual window. Acceptance happens only in the single combined validation.
Only anonymous numeric banks (log support, stratum id, chosen index) leave a
format job, with one-day retention; no draft IDs, card names or outcomes.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.special import logsumexp

import pool_aware_gold_second_color_diagnostic as gold
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2

PROTOCOL = 'v7-second-colour-calibration-layer-v1'
PREDECLARATION = 'issue #1863 calibration-layer prompt, owner-approved stability amendment'
SUBTYPES = ('k1_gold_MX', 'k1_mono_X', 'k1_other_multicolor', 'k2', 'k3plus')
CELLS = tuple(f'{s}/{c}' for s in SUBTYPES for c in gold.CLASSES)
REFERENCE = len(CELLS)
PRIOR_PRECISION = 1.0   # on the total log-likelihood scale
SANITY = math.log(2.)
CUBE = 'powered-cube'
SOURCE = Path(__file__).resolve()
_GOLD_INDEX = {f'{s}/{c}': i for i, (s, c) in enumerate(gold.CELLS)}
_TO_LAYER = {_GOLD_INDEX[cell]: i for i, cell in enumerate(CELLS)}


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def code_identity():
    return {'layer_sha256': sha256(SOURCE),
            'diagnostic_sha256': sha256(Path(gold.__file__)),
            'mana_final_sha256': sha256(Path(mana.__file__)),
            'parser_v2_sha256': sha256(Path(v2.__file__))}


def strata(pool, candidates, rules_v2, rules_final):
    """Layer cell per candidate (REFERENCE when outside every cell).

    Uses the diagnostic's own classification, keeping only the k1 subtype,
    k2 and k3plus cells; the aggregate 'k1' cell duplicates its subtypes.
    """
    out = [REFERENCE] * len(candidates)
    for cell, i in gold.strata_offers(pool, candidates, rules_v2, rules_final):
        if cell not in _TO_LAYER:
            continue
        if out[i] != REFERENCE:
            raise ValueError('candidate classified into two layer cells')
        out[i] = _TO_LAYER[cell]
    return out


def log_weights(pool, candidates, rules_v2, rules_final, weights):
    """Per-candidate calibration log multiplier for one pack (for integration)."""
    w = np.append(np.asarray(weights, dtype=float), 0.)
    if w.shape != (REFERENCE + 1,):
        raise ValueError('expected ten calibration weights')
    return tuple(float(w[s]) for s in strata(pool, candidates, rules_v2, rules_final))


def calibrated_support(support, pool, candidates, rules_v2, rules_final, weights):
    """v6 support x exp(calibration weight), renormalized over the pack."""
    lw = log_weights(pool, candidates, rules_v2, rules_final, weights)
    logits = [math.log(p) + x for p, x in zip(support, lw)]
    peak = max(logits)
    e = [math.exp(x - peak) for x in logits]
    t = sum(e)
    return tuple(x / t for x in e)


# --------------------------------------------------------------------------
# per-format anonymous bank
# --------------------------------------------------------------------------

def bank_from_records(records, metadata, max_pick):
    rules_v2, rules_final = v2.index(metadata), mana.index(metadata)
    rows = []
    for row, pool, pick in records:
        if not 1 <= pick <= max_pick:
            continue
        support = np.asarray(row.support, dtype=float)
        if not np.all(np.isfinite(support)) or np.any(support <= 0):
            raise ValueError('invalid v6 support')
        rows.append((np.log(support / support.sum()),
                     np.asarray(strata(pool, row.candidates, rules_v2, rules_final), dtype=np.int8),
                     int(row.chosen)))
    if not rows:
        raise ValueError('empty strong residual bank')
    width = max(len(r[0]) for r in rows)
    offset = np.full((len(rows), width), -np.inf)
    cell = np.full((len(rows), width), REFERENCE, dtype=np.int8)
    chosen = np.empty(len(rows), dtype=np.int32)
    for i, (o, c, k) in enumerate(rows):
        offset[i, :len(o)] = o
        cell[i, :len(c)] = c
        chosen[i] = k
    return {'offset': offset, 'cell': cell, 'chosen': chosen}


def save_bank(path, sid, bank):
    buf = io.BytesIO()
    np.savez_compressed(buf, offset=bank['offset'], cell=bank['cell'], chosen=bank['chosen'],
                        set=np.array(sid))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(buf.getvalue())


def load_bank(path):
    with np.load(path, allow_pickle=False) as z:
        return str(z['set']), {'offset': z['offset'], 'cell': z['cell'], 'chosen': z['chosen']}


def stratum_table(bank, weights=None):
    """Offers, observed choices and expected choices per cell (+ reference)."""
    offset, cell, chosen = bank['offset'], bank['cell'], bank['chosen']
    valid = np.isfinite(offset)
    w = np.zeros(REFERENCE + 1) if weights is None else np.append(np.asarray(weights, float), 0.)
    logits = np.where(valid, offset + w[cell.astype(np.intp)], -np.inf)
    probs = np.exp(logits - logsumexp(logits, axis=1)[:, None])
    picked = np.zeros_like(valid)
    picked[np.arange(len(chosen)), chosen] = True
    result = {}
    for j, name in enumerate(CELLS + ('reference',)):
        m = valid & (cell == j)
        o, e = int(picked[m].sum()), float(probs[m].sum())
        result[name] = {'offers': int(m.sum()), 'O': o, 'E': e, 'O/E': (o / e) if e > 0 else None}
    return result


# --------------------------------------------------------------------------
# pooled fit
# --------------------------------------------------------------------------

def stack(banks):
    width = max(b['offset'].shape[1] for b in banks)
    def pad(a, fill):
        out = np.full((a.shape[0], width), fill, dtype=a.dtype)
        out[:, :a.shape[1]] = a
        return out
    return {'offset': np.concatenate([pad(b['offset'], -np.inf) for b in banks]),
            'cell': np.concatenate([pad(b['cell'], REFERENCE) for b in banks]),
            'chosen': np.concatenate([b['chosen'] for b in banks])}


def fit(banks):
    data = stack(banks)
    offset, cell, chosen = data['offset'], data['cell'].astype(np.intp), data['chosen']
    n = len(chosen)
    valid = np.isfinite(offset)
    ix = np.arange(n)
    if not np.all(valid[ix, chosen]):
        raise ValueError('chosen candidate outside pack')
    chosen_cell = cell[ix, chosen]
    observed = np.bincount(chosen_cell, minlength=REFERENCE + 1)[:REFERENCE] / n
    flat_cell = cell[valid]
    penalty = PRIOR_PRECISION / n   # same ridge expressed on the mean-loss scale
    def objective(w):
        full = np.append(w, 0.)
        logits = np.where(valid, offset + full[cell], -np.inf)
        norm = logsumexp(logits, axis=1)
        probs = np.exp(logits - norm[:, None])
        loss = float((norm - logits[ix, chosen]).mean() + .5 * penalty * w.dot(w))
        expected = np.bincount(flat_cell, weights=probs[valid], minlength=REFERENCE + 1)[:REFERENCE] / n
        return loss, expected - observed + penalty * w
    res = minimize(objective, np.zeros(REFERENCE), jac=True, method='L-BFGS-B',
                   options={'maxiter': 2000, 'gtol': 1e-10, 'ftol': 1e-16})
    loss, grad = objective(res.x)
    gnorm = float(np.linalg.norm(grad))
    if not math.isfinite(loss) or gnorm > 1e-7:
        raise RuntimeError(f'calibration fit did not converge: gradient {gnorm}')
    w = [float(x) for x in res.x]
    zero_loss = objective(np.zeros(REFERENCE))[0]
    return {'weights': dict(zip(CELLS, w)), 'vector': w, 'decisions': int(n),
            'objective': loss, 'objective_at_zero': zero_loss, 'iterations': int(res.nit),
            'gradient_norm': gnorm,
            'sanity_bound': SANITY, 'sanity_violations': [c for c, x in zip(CELLS, w) if abs(x) >= SANITY]}


def aggregate(bank_dir, output, summary):
    banks = {}
    for path in sorted(bank_dir.rglob('bank-*.npz')):
        sid, bank = load_bank(path)
        if sid in banks:
            raise ValueError('duplicate format bank: ' + sid)
        banks[sid] = (bank, sha256(path))
    reports = {}
    for path in sorted(bank_dir.rglob('format-*.json')):
        r = json.loads(path.read_text())
        reports[r['set']] = r
    missing = sorted(set(reports) ^ set(banks))
    if missing:
        raise ValueError('bank/report mismatch: ' + str(missing))
    for sid, (bank, digest) in banks.items():
        r = reports[sid]
        if r['bank_sha256'] != digest or r['code'] != code_identity():
            raise ValueError('bank or code identity mismatch: ' + sid)
    if CUBE not in banks:
        raise ValueError('Powered Cube bank missing')
    regular = sorted(s for s in banks if s != CUBE)
    pooled = fit([banks[s][0] for s in regular])
    cube = fit([banks[CUBE][0]])
    lofo = {CUBE: pooled['vector']}
    for sid in regular:
        lofo[sid] = fit([banks[s][0] for s in regular if s != sid])['vector']
    signs = {}
    for j, name in enumerate(CELLS):
        ref = np.sign(pooled['vector'][j])
        agree = sum(int(np.sign(v[j]) == ref) for v in lofo.values())
        vals = [v[j] for v in lofo.values()]
        signs[name] = {'pooled_sign': int(ref), 'agreeing_refits': agree, 'refits': len(lofo),
                       'min': min(vals), 'max': max(vals)}
    sanity_ok = not pooled['sanity_violations'] and not cube['sanity_violations']
    in_sample = {'regular_pooled': {
                     'v6': stratum_table(stack([banks[s][0] for s in regular])),
                     'calibrated': stratum_table(stack([banks[s][0] for s in regular]), pooled['vector'])},
                 CUBE: {'v6': stratum_table(banks[CUBE][0]),
                        'calibrated': stratum_table(banks[CUBE][0], cube['vector'])}}
    result = {'protocol': PROTOCOL, 'predeclaration': PREDECLARATION, 'release_allowed': False,
              'phase': 'residual', 'cohort': 'strong (elite) only',
              'evidence_note': 'Residual-window fit quality is not evidence; these strata were examined on '
                               'the residual window. Acceptance is evaluated only in the single combined validation.',
              'cells': list(CELLS), 'reference': 'all other candidates, weight 0',
              'prior_precision_total_loss_scale': PRIOR_PRECISION, 'scale': 'full (no lambda), unclipped', 'code': code_identity(),
              'formats': {s: {'bank_sha256': banks[s][1], 'decisions': reports[s]['decisions'],
                              'drafts': reports[s]['drafts'], 'input_identity': reports[s]['input_identity']}
                          for s in sorted(banks)},
              'pooled_regular': pooled, 'powered_cube': cube,
              'new_set_weights': 'pooled_regular',
              'fit_sanity_passed': sanity_ok,
              'leave_one_format_out': {'refits': lofo, 'sign_stability': signs,
                                       'criterion_8_preview_note': 'criterion 8 (same sign in >= 29 of 31) '
                                       'is part of combined acceptance; reported here for transparency'},
              'in_sample_residual_tables_not_evidence': in_sample}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    summary.write_text(markdown(result))
    print(json.dumps({'pooled_regular': pooled['weights'], 'powered_cube': cube['weights'],
                      'fit_sanity_passed': sanity_ok,
                      'sign_stability': {k: v['agreeing_refits'] for k, v in signs.items()}}, indent=2))


def markdown(r):
    def f(x):
        return 'NA' if x is None else f'{x:+.4f}'
    lines = ['# v7 second-colour calibration layer: residual-only fit', '',
             'Release not allowed. Residual-window tables are not evidence; acceptance happens in the combined validation.', '',
             f"Fit sanity (|w| < ln 2): {'passed' if r['fit_sanity_passed'] else 'FAILED'}", '',
             '| Cell | Pooled weight | Multiplier | Cube weight | LOFO sign agreement | LOFO range |',
             '|---|---:|---:|---:|---:|---|']
    for c in CELLS:
        p, q = r['pooled_regular']['weights'][c], r['powered_cube']['weights'][c]
        s = r['leave_one_format_out']['sign_stability'][c]
        lines.append(f"| {c} | {f(p)} | {math.exp(p):.3f} | {f(q)} | {s['agreeing_refits']}/{s['refits']} | "
                     f"[{s['min']:+.4f}, {s['max']:+.4f}] |")
    for scope, t in r['in_sample_residual_tables_not_evidence'].items():
        lines += ['', f'## In-sample residual O/E, {scope} (not evidence)', '',
                  '| Cell | Offers | O | v6 O/E | Calibrated O/E |', '|---|---:|---:|---:|---:|']
        for c in CELLS + ('reference',):
            a, b = t['v6'][c], t['calibrated'][c]
            lines.append(f"| {c} | {a['offers']} | {a['O']} | "
                         f"{'NA' if a['O/E'] is None else format(a['O/E'], '.4f')} | "
                         f"{'NA' if b['O/E'] is None else format(b['O/E'], '.4f')} |")
    return '\n'.join(lines) + '\n'


# --------------------------------------------------------------------------
# per-format stage (runner only; needs restored archives)
# --------------------------------------------------------------------------

def measure(sid, prior_folder, output_dir):
    import pool_aware_skill_expansion as exp
    import pool_aware_skill_reviewed_validation as reviewed
    import pool_aware_v7_refit as refit
    prior = reviewed.frozen_prior(prior_folder, sid)
    elite, _, metadata, _, prov, _, _, _ = refit.prepare(
        sid, exp.directory(sid) / 'manifest.json', prior, 'residual')
    if prov['phase'] != 'residual':
        raise ValueError('calibration layer must use residual choices only')
    if len(elite) != prior['fit']['elite']['decisions']:
        raise ValueError('frozen strong residual cohort parity failure')
    bank = bank_from_records(elite, metadata, 11 if sid == CUBE else 10)
    bank_path = output_dir / f'bank-{sid}.npz'
    save_bank(bank_path, sid, bank)
    ident = hashlib.sha256(json.dumps(prov, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    report = {'protocol': PROTOCOL, 'set': sid, 'phase': 'residual', 'cohort': 'elite',
              'decisions': int(len(bank['chosen'])), 'drafts': len({r.source for r, _, _ in elite}),
              'bank_sha256': sha256(bank_path), 'code': code_identity(),
              'input_identity': {'provenance_sha256': ident, 'sources': prov['sources'],
                                 'windows': prov['windows'], 'baseline_cutoff': prov['baseline_cutoff']},
              'table_v6': stratum_table(bank)}
    (output_dir / f'format-{sid}.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n')
    print(json.dumps({'set': sid, 'decisions': report['decisions'],
                      'offers_by_cell': {k: v['offers'] for k, v in report['table_v6'].items()}}))


# --------------------------------------------------------------------------
# contracts
# --------------------------------------------------------------------------

def self_test():
    gold.self_test()

    def spell(cost):
        return {'layout': 'normal', 'type_line': 'Creature', 'mana_cost': cost, 'oracle_text': ''}
    m = {'w': spell('{W}'), 'wu': spell('{W}{U}'), 'ub': spell('{U}{B}'), 'u': spell('{3}{U}'),
         'uu': spell('{2}{U}{U}'), 'b': spell('{B}'), 'r': spell('{R}'), 'wr': spell('{W}{R}')}
    rv, rf = v2.index(m), mana.index(m)
    cands = ('u', 'uu', 'b', 'r', 'w')
    def cells(pool):
        return [CELLS[s] if s != REFERENCE else 'ref' for s in strata(pool, cands, rv, rf)]
    assert cells(('w',) * 5 + ('wu',)) == ['k1_gold_MX/single-X', 'k1_gold_MX/multi-X', 'ref', 'ref', 'ref']
    assert cells(('w',) * 5 + ('u',))[:2] == ['k1_mono_X/single-X', 'k1_mono_X/multi-X']
    assert cells(('w',) * 5 + ('ub',))[:3] == ['k1_other_multicolor/single-X', 'k1_other_multicolor/multi-X',
                                              'k1_other_multicolor/single-X']
    assert cells(('w',) * 5 + ('u', 'u'))[:2] == ['k2/single-X', 'k2/multi-X']
    assert cells(('w',) * 5 + ('u',) * 3)[:2] == ['k3plus/single-X', 'k3plus/multi-X']
    assert cells(('w', 'u')) == ['ref'] * 5          # tie: no main colour, no layer cell
    assert cells(()) == ['ref'] * 5
    assert log_weights(('w',) * 5 + ('u', 'u'), cands, rv, rf, [0.] * 6 + [.2, -.1, 0., 0.])[:2] == (.2, -.1)
    p = calibrated_support((.2,) * 5, ('w',) * 5 + ('u', 'u'), cands, rv, rf, [0.] * 6 + [.2, 0., 0., 0.])
    assert abs(sum(p) - 1) < 1e-12 and p[0] > p[2]

    # Synthetic recovery: true weights reproduced, zero weights at zero, reference untouched.
    rng = np.random.default_rng(20261129)
    true = np.array([.08, .0, -.35, -.30, -.39, -.30, .22, .18, .22, .15])
    def synth(n):
        width = 8
        offset = rng.normal(0, 1, size=(n, width))
        offset -= logsumexp(offset, axis=1)[:, None]
        cell = rng.choice(REFERENCE + 1, size=(n, width), p=[.03] * 10 + [.7]).astype(np.int8)
        logits = offset + np.append(true, 0.)[cell.astype(np.intp)]
        probs = np.exp(logits - logsumexp(logits, axis=1)[:, None])
        chosen = np.array([rng.choice(width, p=row) for row in probs], dtype=np.int32)
        return {'offset': offset, 'cell': cell, 'chosen': chosen}
    est = fit([synth(60000), synth(60000)])
    assert np.max(np.abs(np.array(est['vector']) - true)) < .06, est['vector']
    assert not est['sanity_violations']
    t = stratum_table(synth(20000), true)
    assert all(v['O/E'] is None or .85 < v['O/E'] < 1.15 for v in t.values())
    # Sanity bound is reported, never clipped.
    big = synth(30000)
    big['cell'][:, 0] = 0
    big['chosen'][:] = 0
    assert fit([big])['sanity_violations'] == ['k1_gold_MX/single-X']
    print('Calibration layer strata, weights, renormalization, synthetic recovery and sanity-bound contracts passed.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--set')
    p.add_argument('--prior', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--aggregate', type=Path)
    p.add_argument('--summary', type=Path)
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.aggregate:
        aggregate(a.aggregate, a.output, a.summary)
    elif a.set:
        measure(a.set, a.prior, a.output)
    else:
        p.error('stage required')


if __name__ == '__main__':
    main()
