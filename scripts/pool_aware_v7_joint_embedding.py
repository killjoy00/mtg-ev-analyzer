#!/usr/bin/env python3
"""Development-only learned pair interaction, issue #1863.

J2-s1 + symmetric low rank dot(candidate, mean(pool)), joint penalized fit.
The count-derived v3 features are fixed inputs. Inner tuning is by whole
draft (existing aux fold 0); its feature construction is conditional on the
outer training window. No outer holdout label participates in model fitting
or rank/ridge selection. The official round-3 J2-s1 losses are the comparator.
"""
import argparse
import copy
import gc
import hashlib
import json
import time
from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.optimize import minimize

import pool_aware_v7_joint_model as j
import pool_aware_v7_joint_aggregate as agg

ARM = 'J2-s1-embedding'
RANKS = (4, 8, 16)
RIDGES = (1., 10., 30., 100.)
GRAD_TOL = 1e-5
STATIONARY_TOL = 1e-8
CHANGE_TOL = 1e-9
CHANGE_WINDOW = 20
PILOT_SETS = {'bro', 'ktk', 'msh', 'powered-cube'}
SEED = 186329
SETS = set('blb bro dft dmu dsk ecl eoe fdn fin fra hbg hob ktk lci ltr mh3 mkm mom msh neo one otj pio powered-cube sir snc sos tdm tla tmt woe'.split())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    with Path(path).open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def verify_metadata(path):
    m = json.loads(path.with_suffix('.json').read_text())
    require(m.get('protocol') == j.PROTOCOL and m.get('schema') == 'v7-joint-tables-v3'
            and m.get('phase') == 'development' and m.get('validation_opened') is False
            and m.get('release_allowed') is False and m.get('set') in SETS,
            'not an authorized v3 development table')
    require(m.get('training_limit') is None, 'training-limited tables not allowed')
    require(sha256(path) == m['tables_sha256'], 'table digest mismatch')
    # Check phase/split BEFORE loading any other arrays or constructing designs.
    with np.load(path, allow_pickle=False) as z:
        p, s = z['row_phase'], z['row_split']
        require(np.isin(p, (0, 1)).all() and np.isin(s, (0, 1)).all()
                and (p[s == 1] == 1).all(), 'non-development rows')
        d = z['row_draft']
        require(not np.intersect1d(d[s == 0], d[s == 1]).size, 'outer draft overlap')
    return m


def subset(t, mask):
    """A compact view preserving card and draft indices and row order."""
    r = np.flatnonzero(mask)
    ci = np.flatnonzero(np.repeat(mask, t.sizes))
    po = t.z['pool_offsets']
    pi = np.flatnonzero(np.repeat(mask, np.diff(po)))
    v = copy.copy(t)
    v.z = {'drafts': t.z['drafts']}
    for key in ('row_draft', 'row_pick', 'row_chosen', 'row_cohort',
                'row_split', 'row_phase', 'row_model', 'row_aux_model'):
        if key in t.z:
            v.z[key] = t.z[key][r]
    for key in ('cand_card', 'cand_v6_reviewed'):
        v.z[key] = t.z[key][ci]
    v.z['pool_card'] = t.z['pool_card'][pi]
    v.z['pool_offsets'] = np.r_[0, np.cumsum(np.diff(po)[r])]
    v.sizes = t.sizes[r]
    v.offsets = np.r_[0, np.cumsum(v.sizes)]
    v.z['cand_offsets'] = v.offsets
    v.R = len(r)
    v.starts = v.offsets[:-1]
    v.row_of = np.repeat(np.arange(v.R), v.sizes)
    v.chosen_index = v.starts + v.z['row_chosen']
    v.y = np.zeros(v.offsets[-1])
    v.y[v.chosen_index] = 1.
    for key in ('pick', 'strong', 'train', 'residual', 'validation', 'production'):
        setattr(v, key, getattr(t, key)[r])
    v.struct = t.struct[ci]
    return v, r, ci


def inner_masks(t):
    require(t.train.all(), 'inner split must receive training rows only')
    # Existing auxiliary folds are draft-level, including ordinary drafters.
    fold = t.z['row_aux_model']
    require(np.isin(fold, np.arange(5)).all(), 'bad training fold')
    tune = fold == 0
    fit = ~tune
    require(not np.intersect1d(t.z['row_draft'][fit], t.z['row_draft'][tune]).size,
            'inner draft overlap')
    require((fit & t.strong).any() and (tune & t.strong).any(), 'empty inner strong split')
    return fit, tune & t.strong


class Interaction:
    def __init__(self, t):
        self.t = t
        po = t.z['pool_offsets']
        size = np.diff(po)
        self.pool = sparse.csr_matrix(
            (np.repeat(1. / np.maximum(size, 1), size),
             t.z['pool_card'], po), shape=(t.R, t.C))
        self.pool.sum_duplicates()
        self.cand = t.z['cand_card']

    def values(self, v):
        m = self.pool @ v
        out = np.empty(len(self.cand))
        # Limit temporaries to block x rank even on the largest tables.
        for a in range(0, len(out), 200000):
            b = min(a + 200000, len(out))
            out[a:b] = np.einsum('ij,ij->i', v[self.cand[a:b]], m[self.t.row_of[a:b]])
        return out, m

    def gradient(self, v, m, residual):
        # Both appearances of the SAME embedding matrix must receive gradients.
        r = sparse.csr_matrix((residual, self.cand, self.t.offsets),
                              shape=(self.t.R, self.t.C))
        return r.T @ m + self.pool.T @ (r @ v)


class EmbeddedDesign(j.Design):
    """Reuse the exact J2-s1 prior and likelihood; extend its utility/gradient."""
    def __init__(self, t, cfg):
        super().__init__(t, cfg)
        self.inter = Interaction(t)
        self.v = None
        self.residual = None

    def select_fit_rows(self, rows):
        require(not np.any(rows & ~self.t.train), 'attempted non-training fit')
        self.fit_rows = rows.copy()
        if self.cfg.skill == 'S':
            self.fit_rows &= self.t.strong
        self.mask = np.repeat(self.fit_rows, self.t.sizes).astype(float)
        self.n_fit = int(self.fit_rows.sum())
        require(self.n_fit > 0, 'empty fit')

    def utilities(self, w):
        u = super().utilities(w)
        if self.v is not None:
            term, self.means = self.inter.values(self.v)
            u += term
        return u

    def probabilities(self, u):
        p, lse = super().probabilities(u)
        if self.v is not None:
            self.residual = (p - self.t.y) * self.mask
        return p, lse

    def joint_objective(self, x, k, ridge):
        self.v = x[self.P:].reshape(self.t.C, k)
        try:
            f, gw = super().objective(x[:self.P])
            v = self.v
            f += .5 * ridge * np.sum(v * v) / self.n_fit
            gv = (self.inter.gradient(v, self.means, self.residual) + ridge * v) / self.n_fit
            return float(f), np.r_[gw, gv.ravel()]
        finally:
            self.v = None
            self.residual = None
            self.means = None

    def scales(self):
        """Diagonal feature-exposure preconditioning, not an objective change."""
        # Sum squares only on the active training candidates. Sparse multiply
        # avoids materialising the design as dense.
        xsq = self.X.power(2).T @ self.mask
        sw = np.sqrt(self.n_fit / np.maximum(np.asarray(xsq).ravel(), 1.))
        sw = np.clip(sw, .05, 30.)
        cand = np.bincount(self.inter.cand, weights=self.mask, minlength=self.t.C)
        pool = np.asarray(self.inter.pool.T @ self.fit_rows.astype(float)).ravel()
        sv = np.clip(np.sqrt(self.n_fit / np.maximum(cand + pool, 1.)), .1, 30.)
        return sw, sv

    def fit_staged(self, w, v, ridge, maxiter, scales):
        """First fit V with baseline coefficients frozen; then refine both."""
        k = v.shape[1]
        sw, sv = scales
        vs = np.repeat(sv, k)
        base = super().utilities(w)
        t = self.t
        def v_objective(flat):
            vec = flat.reshape(t.C, k)
            term, means = self.inter.values(vec)
            u = base + term
            p, lse = j.Design.probabilities(self, u)
            residual = (p - t.y) * self.mask
            f = float(((lse - u[t.chosen_index]) * self.fit_rows).sum()
                      + .5 * ridge * (flat @ flat)) / self.n_fit
            g = (self.inter.gradient(vec, means, residual) + ridge * vec) / self.n_fit
            return f, g.ravel()
        flat, frozen = optimize(v_objective, v.ravel(), vs, maxiter)
        del base
        # Do not promote a V-only fit to a result; even if V-only reaches its
        # iteration cap, use its last finite iterate to initialize refinement.
        x, joint = optimize(lambda x: self.joint_objective(x, k, ridge),
                            np.r_[w, flat], np.r_[sw, vs], maxiter)
        info = dict(converged=bool(joint['converged']),
                    objective=joint['objective'], gradient_inf=joint['gradient_inf'],
                    relative_objective_change_20=joint['relative_objective_change_20'],
                    iterations=frozen['iterations'] + joint['iterations'],
                    fit_seconds=frozen['fit_seconds'] + joint['fit_seconds'],
                    frozen_v=frozen, joint=joint,
                    embedding_norm=float(np.linalg.norm(x[self.P:])))
        return x[:self.P], x[self.P:].reshape(t.C, k), info

    def score(self, w, v):
        return super().utilities(w) + self.inter.values(v)[0]


def optimize(fun, initial, scale, maxiter):
    """L-BFGS in preconditioned coordinates with explicit convergence checks.

    Gradient is checked in the ORIGINAL parameter coordinates. Rotation
    invariance does not require identifying any particular basis. A strict
    stationary solution can pass immediately; otherwise both the gradient
    and 20-iteration relative objective-change thresholds must pass.
    One restart from the last finite iterate is allowed; the trial fails
    closed if neither criterion is met.
    """
    start = time.perf_counter()
    origin = np.array(initial, dtype=float, copy=True)
    history = []
    cache = {}
    iterations = 0
    messages = []
    def evaluate(z):
        x = origin + scale * z
        f, g = fun(x)
        require(np.isfinite(f) and np.isfinite(g).all(), 'non-finite optimizer objective')
        cache.update(z=np.array(z, copy=True), f=float(f), grad=float(np.abs(g).max()))
        return f, g * scale

    def change():
        if len(history) <= CHANGE_WINDOW:
            return None
        old, new = history[-1-CHANGE_WINDOW], history[-1]
        return abs(old-new) / max(abs(old), 1e-12)

    def criterion(grad):
        delta = change()
        if grad <= STATIONARY_TOL:
            return 'strict_gradient'
        if grad <= GRAD_TOL and delta is not None and delta < CHANGE_TOL:
            return 'gradient_and_20_iteration_objective'
        return None

    def callback(intermediate_result):
        nonlocal iterations
        z = intermediate_result.x
        if not np.array_equal(cache.get('z'), z):
            evaluate(z)
        iterations += 1
        history.append(cache['f'])
        if criterion(cache['grad']):
            raise StopIteration

    z0 = np.zeros_like(origin)
    evaluate(z0)
    history.append(cache['f'])
    result = None
    attempts = 0
    for _ in range(2):
        attempts += 1
        result = minimize(evaluate, z0, jac=True, method='L-BFGS-B',
                          callback=callback,
                          options={'maxiter': maxiter, 'maxcor': 30, 'maxls': 40,
                                   'gtol': 1e-10, 'ftol': 0.})
        z0 = result.x
        evaluate(z0)
        messages.append(str(result.message))
        if criterion(cache['grad']):
            break
    why = criterion(cache['grad'])
    x = origin + scale*z0
    return x, dict(objective=cache['f'], gradient_inf=cache['grad'],
                   gradient_pass=bool(cache['grad'] <= GRAD_TOL),
                   relative_objective_change_20=change(),
                   objective_change_pass=bool(change() is not None and change() < CHANGE_TOL),
                   convergence_reason=why, converged=why is not None,
                   iterations=iterations, attempts=attempts,
                   fit_seconds=time.perf_counter()-start, messages=messages)


def raw_loss(t, u, rows):
    return float(-j.log_prob_chosen(t, u)[rows].mean())


def initial_vectors(C, k):
    # Zero initialization is stationary for a bilinear interaction.
    return np.random.default_rng(SEED + k).normal(0., .01, (C, k))


def fit_training(t, cfg, maxiter, report_path=None):
    d = EmbeddedDesign(t, cfg)
    t.struct = None
    fit, tune = inner_masks(t)
    d.select_fit_rows(fit)
    inner_scales = d.scales()
    w_inner, base_inner = optimize(d.objective, np.zeros(d.P), inner_scales[0], maxiter)
    baseline_loss = raw_loss(t, d.score_weights(w_inner), tune) if base_inner['converged'] else None
    report = dict(converged=False, selection=None, trials=[], inner_base=base_inner,
                  inner_baseline_strong_log_loss=baseline_loss,
                  inner_fit_rows=int(fit.sum()), inner_tune_strong=int(tune.sum()),
                  rank_grid=list(RANKS), ridge_grid=list(RIDGES), validation_opened=False,
                  objective_change_tolerance=CHANGE_TOL, objective_change_window=CHANGE_WINDOW,
                  gradient_tolerance=GRAD_TOL, strict_gradient_tolerance=STATIONARY_TOL)
    def checkpoint():
        if report_path:
            report_path.parent.mkdir(parents=True, exist_ok=True)
            report_path.write_text(json.dumps(report, indent=2, sort_keys=True)+'\n')
    checkpoint()
    print(json.dumps(dict(stage='inner_J2-s1', strong_log_loss=baseline_loss, fit=base_inner)), flush=True)
    if not base_inner['converged']:
        return None, None, None, report
    best = None
    for k in RANKS:
        for ridge in RIDGES:
            w, v, info = d.fit_staged(w_inner, initial_vectors(t.C, k), ridge, maxiter, inner_scales)
            loss = raw_loss(t, d.score(w, v), tune) if info['converged'] else None
            trial = dict(rank=k, ridge=ridge, inner_baseline_strong_log_loss=baseline_loss,
                         inner_strong_log_loss=loss,
                         inner_delta_vs_J2_s1=loss-baseline_loss if loss is not None else None, fit=info)
            report['trials'].append(trial)
            checkpoint()
            print(json.dumps(trial), flush=True)
            if info['converged'] and (best is None or (loss, k, -ridge) < best[0]):
                best = ((loss, k, -ridge), v.copy(), trial)
    # A partially converged grid can bias selection; do not produce a result.
    if best is None or not all(x['fit']['converged'] for x in report['trials']):
        checkpoint()
        return None, None, None, report
    _, v0, selected = best
    report['selection'] = selected
    d.select_fit_rows(t.train)
    full_scales = d.scales()
    w_base, base_full = optimize(d.objective, w_inner, full_scales[0], maxiter)
    report['full_base'] = base_full
    checkpoint()
    if not base_full['converged']:
        return None, None, None, report
    w, v, final = d.fit_staged(w_base, v0, selected['ridge'], maxiter, full_scales)
    report['final_fit'] = final
    report['converged'] = final['converged']
    checkpoint()
    print(json.dumps(dict(stage='full_training_refit', fit=final)), flush=True)
    return w_base, w, v, report


def pilot(path, output, config, maxiter):
    """Train only, including final refit; deliberately do not score outer holdout."""
    m = verify_metadata(path)
    require(m['set'] in PILOT_SETS, 'format not in owner-approved pilot')
    frozen = json.loads(config.read_text())
    require(frozen.get('protocol') == j.PROTOCOL and frozen.get('recipe', {}).get('name') == 'J2-s1',
            'wrong frozen recipe')
    cfg = j.Config(**frozen['recipe'])
    t = j.Tables(path)
    train, _, _ = subset(t, t.train)
    del t
    gc.collect()
    report_path = output / 'optimizer-pilot.json'
    _, _, _, r = fit_training(train, cfg, maxiter, report_path)
    r.update(set=m['set'], tables_sha256=m['tables_sha256'],
             phase='training_only_pilot', outer_holdout_scored=False)
    report_path.write_text(json.dumps(r, indent=2, sort_keys=True)+'\n')
    require(r['converged'], 'optimizer pilot did not fully converge; see report')


def load_reference(folder, m, cfg):
    ref = json.loads((folder / 'development.json').read_text())
    require(ref.get('protocol') == j.PROTOCOL and ref.get('validation_opened') is False
            and ref.get('set') == m['set'] and ref.get('tables_sha256') == m['tables_sha256']
            and ref.get('grid') == j.GRID.tolist(), 'wrong round-3 reference')
    expected = j.Config(**ref['arms'][cfg.name]['config'])
    require({k: v for k, v in vars(expected).items() if k != 'export'} ==
            {k: v for k, v in vars(cfg).items() if k != 'export'}, 'reference recipe mismatch')
    with np.load(folder / 'draft-losses.npz', allow_pickle=False) as z:
        vals = {key: z[key] for key in z.files if key.startswith(cfg.name + '__')}
    require(set(vals) == {cfg.name + '__' + p for p in ('ids', 'loss', 'n', 'hits')}, 'missing baseline losses')
    return ref, vals


def develop(path, reference, output, config, maxiter):
    m = verify_metadata(path)
    frozen = json.loads(config.read_text())
    require(frozen.get('protocol') == j.PROTOCOL and frozen.get('recipe', {}).get('name') == 'J2-s1',
            'wrong frozen recipe')
    cfg = j.Config(**frozen['recipe'])
    # Reference losses are NOT read until selection and all fitting are finished.
    t = j.Tables(path)
    train, _, _ = subset(t, t.train)
    hold, original_rows, _ = subset(t, ~t.train)
    del t
    gc.collect()
    # Only compact training view enters fit_training.
    w_base, w, v, report = fit_training(train, cfg, maxiter, output / 'optimizer-report.json')
    require(report['converged'], 'optimizer grid or final fit not converged')
    del train
    gc.collect()
    ref, vals = load_reference(reference, m, cfg)
    d = EmbeddedDesign(hold, cfg)
    u0 = j.Design.utilities(d, w_base)
    u = d.score(w, v)
    rows = hold.strong
    ids, losses0, n, hits0 = j.per_draft(hold, u0, rows)
    require(np.array_equal(ids, vals[cfg.name+'__ids']) and np.array_equal(n, vals[cfg.name+'__n']),
            'official reference draft pairing failure')
    # Compare official comparator, not a potentially better/worse re-fit.
    delta0 = float((losses0 - vals[cfg.name+'__loss'])[:, list(j.GRID).index(1.)].sum() / n.sum())
    require(abs(delta0) <= .0001, 'baseline refit fails round-3 raw loss parity: ' + str(delta0))
    drafts = j.per_draft(hold, u, rows)
    require(np.array_equal(ids, drafts[0]) and np.array_equal(n, drafts[2]), 'challenger pairing failure')
    output.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(output / 'draft-losses.npz', **vals,
                        **{ARM+'__'+key: a for key, a in zip(('ids', 'loss', 'n', 'hits'), drafts)})
    # Exact joint-model export contract, with row indices in original table coordinates.
    p, _ = d.probabilities(u)
    np.savez_compressed(output / ('holdout-probabilities-'+ARM+'.npz'),
                        rows=original_rows, draft=hold.z['drafts'][hold.z['row_draft']],
                        pick=hold.pick, cohort=hold.z['row_cohort'], phase=hold.z['row_phase'],
                        chosen=hold.z['row_chosen'], cand_offsets=hold.offsets,
                        card=hold.cards[hold.z['cand_card']], probability=p,
                        v6_probability=hold.z['cand_v6_reviewed'])
    result = dict(protocol=j.PROTOCOL, tables=str(path), validation_opened=False,
                  set=m['set'], evidence_class=m['provenance']['evidence_class'],
                  tables_sha256=m['tables_sha256'], rows=ref['rows'], cards=hold.C,
                  grid=j.GRID.tolist(),
                  arms={cfg.name:ref['arms'][cfg.name], ARM:{
                      'config': dict(base=vars(cfg), rank=v.shape[1], ridge=report['selection']['ridge']),
                      'fit':report['final_fit'], 'holdout_strong':j.evaluate(hold, u, rows),
                      'selection_details':report, 'base_refit_raw_delta':delta0}})
    (output / 'development.json').write_text(json.dumps(result, indent=2, sort_keys=True)+'\n')
    print(json.dumps({'set':m['set'], 'arm':ARM, 'rank':v.shape[1],
                      'ridge':report['selection']['ridge'], 'baseline_refit_raw_delta':delta0,
                      'holdout_strong':result['arms'][ARM]['holdout_strong']}), flush=True)


def pool(folder, output):
    formats = agg.load(folder)
    require(set(formats) == SETS, 'incomplete coverage: missing ' + str(sorted(SETS-set(formats))))
    require(all(set(arms) == {'J2-s1', ARM} for _, arms in formats.values()), 'incomplete arms')
    report = agg.aggregate(folder, output, 'J2-s1')
    checks = {}
    for scope, limit in [('strict', -.002), ('legacy', -.002), ('powered-cube', 0.)]:
        m = report['arms'][ARM][scope]
        delta = m['delta_tempered']
        checks[scope] = dict(delta=delta, limit=limit,
                             ci95=m['vs_J2-s1']['log_loss_delta_ci95'],
                             pass_bar=bool(delta < limit if scope != 'powered-cube' else delta <= limit))
    decision = dict(development_only=True, validation_opened=False, checks=checks,
                    clears_owner_bar=all(x['pass_bar'] for x in checks.values()),
                    note='Point-estimate bar; paired whole-draft intervals reported, not an extra gate.')
    output.with_name('decision.json').write_text(json.dumps(decision, indent=2)+'\n')
    print(json.dumps(decision, indent=2))


def self_test():
    from types import SimpleNamespace
    # Empty pool, duplicate pool card, and a candidate also in its own pool.
    t = SimpleNamespace(C=4, R=3, sizes=np.array([2, 3, 2]),
                        offsets=np.array([0, 2, 5, 7]),
                        row_of=np.array([0, 0, 1, 1, 1, 2, 2]),
                        z={'pool_offsets':np.array([0, 0, 3, 4]),
                           'pool_card':np.array([0, 0, 2, 1]),
                           'cand_card':np.array([0, 1, 0, 2, 3, 1, 3])})
    model = Interaction(t)
    rng = np.random.default_rng(19)
    v = rng.normal(size=(4, 4))
    r = rng.normal(size=7)
    y, m = model.values(v)
    assert np.array_equal(y[:2], np.zeros(2))
    np.testing.assert_allclose(m[1], (2*v[0]+v[2])/3)
    g = model.gradient(v, m, r)
    for c in range(4):
        for k in range(4):
            e = np.zeros_like(v)
            e[c, k] = 1e-6
            num = ((model.values(v+e)[0]-model.values(v-e)[0]) @ r)/2e-6
            np.testing.assert_allclose(num, g[c, k], atol=1e-8, rtol=1e-7)
    t.train = np.ones(3, dtype=bool)
    t.strong = t.train.copy()
    t.z.update(row_aux_model=np.array([0, 1, 1]), row_draft=np.array([0, 1, 1]))
    fit, tune = inner_masks(t)
    assert np.array_equal(fit, [False, True, True]) and np.array_equal(tune, ~fit)
    x, info = optimize(lambda x: (float(.5*(x @ x)), x), np.array([1., -2.]), np.ones(2), 100)
    assert info['converged'] and np.linalg.norm(x) < 1e-7, info
    assert initial_vectors(4, 4).std() > 0 and np.array_equal(initial_vectors(4, 4), initial_vectors(4, 4))
    print('Embedding contracts passed: both gradients, duplicates, empty pool, draft-level split, optimizer and deterministic nonzero start.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path)
    p.add_argument('--reference', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    p.add_argument('--maxiter', type=int, default=1500)
    p.add_argument('--pilot', action='store_true')
    p.add_argument('--aggregate', type=Path)
    p.add_argument('--self-test', action='store_true')
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.aggregate:
        pool(a.aggregate, a.output)
    elif a.pilot:
        require(a.tables and a.output, 'pilot requires tables and output')
        pilot(a.tables, a.output, a.config, a.maxiter)
    else:
        require(a.tables and a.reference and a.output, 'tables, reference and output required')
        develop(a.tables, a.reference, a.output, a.config, a.maxiter)


if __name__ == '__main__':
    main()
