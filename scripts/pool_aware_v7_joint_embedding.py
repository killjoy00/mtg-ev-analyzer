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
from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.optimize import minimize

import pool_aware_v7_joint_model as j
import pool_aware_v7_joint_aggregate as agg

ARM = 'J2-s1-embedding'
RANKS = (4, 8, 16)
RIDGES = (1., 10., 100.)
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

    def fit_joint(self, w, v, ridge, maxiter):
        k = v.shape[1]
        r = minimize(self.joint_objective, np.r_[w, v.ravel()], args=(k, ridge),
                     jac=True, method='L-BFGS-B',
                     options={'maxiter': maxiter, 'maxcor': 15, 'gtol': 1e-7, 'ftol': 1e-12})
        f, g = self.joint_objective(r.x, k, ridge)
        info = dict(objective=f, gradient_inf=float(np.abs(g).max()),
                    iterations=int(r.nit), converged=bool(r.success or np.abs(g).max() < 1e-5),
                    message=str(r.message))
        require(np.isfinite(r.x).all() and np.isfinite(f), 'non-finite fit')
        return r.x[:self.P], r.x[self.P:].reshape(self.t.C, k), info

    def score(self, w, v):
        return super().utilities(w) + self.inter.values(v)[0]


def raw_loss(t, u, rows):
    return float(-j.log_prob_chosen(t, u)[rows].mean())


def initial_vectors(C, k):
    # Zero initialization is stationary for a bilinear interaction.
    return np.random.default_rng(SEED + k).normal(0., .1 / np.sqrt(k), (C, k))


def fit_training(t, cfg, maxiter):
    d = EmbeddedDesign(t, cfg)
    t.struct = None  # The design owns its CSR matrix; free the input copy.
    fit, tune = inner_masks(t)
    d.select_fit_rows(fit)
    w_inner, base_inner = d.fit()
    require(base_inner['converged'], 'inner base fit not converged')
    trials, best = [], None
    for k in RANKS:
        for ridge in RIDGES:
            w, v, info = d.fit_joint(w_inner, initial_vectors(t.C, k), ridge, maxiter)
            loss = raw_loss(t, d.score(w, v), tune)
            trial = dict(rank=k, ridge=ridge, inner_strong_log_loss=loss, fit=info)
            trials.append(trial)
            print(json.dumps(trial), flush=True)
            # Inner strong raw log loss only, deterministic tie order.
            if info['converged'] and (best is None or (loss, k, -ridge) < best[0]):
                best = ((loss, k, -ridge), v.copy(), trial)
    require(best is not None, 'no converged tuning trial')
    _, v0, selected = best
    d.select_fit_rows(t.train)
    w_base, base_full = d.fit(w_inner)
    require(base_full['converged'], 'full base fit not converged')
    w, v, final = d.fit_joint(w_base, v0, selected['ridge'], maxiter)
    require(final['converged'], 'full embedding fit not converged')
    return w_base, w, v, dict(selection=selected, trials=trials, inner_base=base_inner,
                              full_base=base_full, final_fit=final,
                              inner_fit_rows=int(fit.sum()), inner_tune_strong=int(tune.sum()))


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
    w_base, w, v, report = fit_training(train, cfg, maxiter)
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
    print('Embedding contracts passed: both gradients, duplicates, empty pool, draft-level split.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path)
    p.add_argument('--reference', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    p.add_argument('--maxiter', type=int, default=1000)
    p.add_argument('--aggregate', type=Path)
    p.add_argument('--self-test', action='store_true')
    a = p.parse_args()
    if a.self_test:
        self_test()
    elif a.aggregate:
        pool(a.aggregate, a.output)
    else:
        require(a.tables and a.reference and a.output, 'tables, reference and output required')
        develop(a.tables, a.reference, a.output, a.config, a.maxiter)


if __name__ == '__main__':
    main()
