#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: the joint conditional-choice model J.

One softmax over the offered pack, u = card strength (main + pick-band
deviation, prior mean = rarity-group mean + gamma * Model C strength) + colour
cells + top-colour indicators + gold-count terms + pair context + deck-play
colour shift + the six reviewed mana features. Penalised maximum likelihood
(Gaussian priors on the total-likelihood scale), L-BFGS with analytic
gradients over a sparse design. Development only: fits on training rows of
the tables, scores the holdout rows. Never opens validation.
"""
import argparse
import contextlib
import copy
from dataclasses import dataclass, asdict
import hashlib
import json
from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.optimize import minimize

PROTOCOL = 'v7-joint-v1'
CARD_BANDS = ((1, 3), (4, 6), (7, 11))          # by pick number
POOL_BANDS = ((1, 3), (4, 6), (7, 10))          # by pool size
MONO_BUCKETS = ((0, 0), (1, 1), (2, 2), (3, 3), (4, 5), (6, 99))
CLASSES = ('mono', 'gold')
TOP = ('includes_top', 'includes_second', 'outside_top_two')
STRUCT_NAMES = (
    [f'cell:{c}:b{b}:m{m}' for c in CLASSES for b in range(3) for m in range(len(MONO_BUCKETS))]
    + [f'cell:unknown:b{b}' for b in range(3)] + [f'cell:colourless:b{b}' for b in range(3)]
    + [f'gold_count:b{b}' for b in range(3)]
    + [f'{t}:{pip}:b{b}' for t in TOP for pip in ('single', 'multi') for b in range(3)]
    + ['pair_context', 'colour_shift']
    + [f'feature:{i}' for i in range(6)]
    + [f'pair_raw:b{b}' for b in range(3)] + ['pair_x_evidence', 'logit_base']
    + ['pair_max', 'pair_min', 'pair_pos', 'pair_neg']
    + ['aux_logit_base'] + [f'aux_context:b{b}' for b in range(3)] + ['aux_x_evidence']
    + ['aux_max', 'aux_min', 'aux_pos', 'aux_neg'])
N_STRUCT = len(STRUCT_NAMES)
COLOUR_SLICE = slice(0, STRUCT_NAMES.index('pair_context'))   # cells, gold counts, top indicators
PAIR, SHIFT = STRUCT_NAMES.index('pair_context'), STRUCT_NAMES.index('colour_shift')
FEATURES = slice(STRUCT_NAMES.index('feature:0'), STRUCT_NAMES.index('feature:5') + 1)
PAIR_BANDS = slice(STRUCT_NAMES.index('pair_raw:b0'), STRUCT_NAMES.index('pair_raw:b2') + 1)
PAIR_EVIDENCE, BASE = STRUCT_NAMES.index('pair_x_evidence'), STRUCT_NAMES.index('logit_base')
PAIR_SUMMARY = slice(STRUCT_NAMES.index('pair_max'), STRUCT_NAMES.index('pair_neg') + 1)
AUX = slice(STRUCT_NAMES.index('aux_logit_base'), STRUCT_NAMES.index('aux_x_evidence') + 1)
AUX_SUMMARY = slice(STRUCT_NAMES.index('aux_max'), STRUCT_NAMES.index('aux_neg') + 1)
MIN_PROB = 1e-12


def band(value, bands):
    for i, (lo, hi) in enumerate(bands):
        if lo <= value <= hi:
            return i
    raise ValueError('value outside bands')


def popcount(x):
    return bin(int(x)).count('1')


@dataclass(frozen=True)
class Config:
    name: str
    skill: str = 'S'                 # 'S' strong only, 'H' hierarchical strong+ordinary
    tau_card: float = 1.0            # card main effect around its group prior mean
    tau_band: float = 3.0            # pick-band deviation around the main effect
    tau_skill: float = 3.0           # strong deviation (H only)
    tau_struct: float = 1e-3         # structural terms around their prior mean
    colour: bool = True
    pair: bool = True
    shift: bool = True
    features: bool = True
    outcome: bool = True
    pair_bands: bool = False         # raw pair context with a coefficient per pick band
    pair_evidence: bool = False      # pair context x log(1 + evidence weight)
    base: bool = False               # v6's marginal logit base tendency
    pair_summary: bool = False       # strong-count pair max/min/positive/negative sums
    aux: bool = False                # all-drafter Pack One counts: base, context by band, evidence
    aux_summary: bool = False        # all-drafter pair max/min/positive/negative sums
    export: bool = False             # write this arm's holdout probabilities
    card_stage: str = 'bands'        # 'bands' (picks 1-3/4-6/7-11) or 'picks' (one deviation per pick)
    colour_source: str = 'inferred'  # 'inferred' (v6 deck-play colours) or 'printed' (mana-cost pips)
    shared_prior: bool = False       # structural prior mean = cross-format shared estimate (else 0)
    half_life_days: float = 0.       # drift: training rows weighted 0.5 ** (age / half-life), age measured
                                     # back from the training end (tables v4); 0 = no age weighting
    weight_mode: str = 'decay'       # with half_life_days: 'decay' (unnormalised age weights), 'normalised'
                                     # (same weights rescaled to mean 1 on fit rows: recency only, no extra
                                     # prior pull) or 'uniform' (every fit row at the decay weights' mean:
                                     # the same prior pull, no recency). Round 5 controls.
    embedding: bool = False          # learned low-rank pair interaction (pool_aware_v7_joint_embedding):
                                     # rank/ridge chosen on an inner draft split of training rows, then refit
    embedding_ridges: tuple = ()     # embedding ridge grid; () = the vendored module's (1, 10, 30, 100)


class Tables:
    """Loaded per-format tables plus derived per-candidate structure."""

    def __init__(self, path):
        z = np.load(path, allow_pickle=False)
        self.z = {k: z[k] for k in z.files}
        z = self.z
        self.cards = z['cards']
        self.C = len(self.cards)
        self.offsets = z['cand_offsets']
        self.R = len(self.offsets) - 1
        self.starts = self.offsets[:-1]
        self.sizes = np.diff(self.offsets)
        self.row_of = np.repeat(np.arange(self.R), self.sizes)
        self.chosen_index = self.starts + z['row_chosen']
        self.y = np.zeros(self.offsets[-1])
        self.y[self.chosen_index] = 1.
        self.pick = z['row_pick']
        self.strong = z['row_cohort'] == 0
        self.train = z['row_split'] == 0
        self.residual = z['row_phase'] == 1
        self.validation = z['row_phase'] == 2
        self.production = z['row_phase'] == 3
        self.traditional = z['row_phase'] == 4
        self.draft_time = z.get('draft_time')                         # tables v4
        self.training_end = float(z['training_end_time']) if 'training_end_time' in z else float('nan')
        # tables v5: shadow rows' source-draft training fold (-1: no training source)
        self.isolation = z['row_isolation'] if 'row_isolation' in z else np.full(self.R, -1, dtype=np.int32)
        groups = z['card_group']
        self.group_names = sorted(set(groups.tolist()))
        self.group = np.array([self.group_names.index(g) for g in groups])
        s = z['card_strength']
        self.has_strength = np.isfinite(s)
        self.strength = np.where(self.has_strength, s, 0.)
        self._structs = {}
        self.struct = self.structure('inferred')

    def printed_colours(self):
        """Colour codes from printed mana-cost pips (-1 unreadable/missing, 0 colourless)."""
        z = self.z
        pips = z['card_pips'].astype(int)
        code = (pips > 0).astype(int) @ np.array([1, 2, 4, 8, 16])
        unknown = np.isin(z['card_status'], ['missing', 'unreadable'])
        code = np.where(unknown, -1, code)
        return np.tile(code.astype(np.int8), (z['card_colours'].shape[0], 1))

    def structure(self, source='inferred'):
        if source not in self._structs:
            if source not in ('inferred', 'printed'):
                raise ValueError('unknown colour source')
            self._structs.clear()          # one structure in memory at a time (MOM round 4 ran out)
            colours = self.z['card_colours'] if source == 'inferred' else self.printed_colours()
            self._structs[source] = self._structure(colours)
        return self._structs[source]

    def _structure(self, colours, block_rows=20000):
        """Sparse (CSR) per-candidate structural design (N x N_STRUCT), built in row blocks."""
        z = self.z
        pips = z['card_pips']
        multi = (pips.max(axis=1) >= 2)
        pool, poff = z['pool_card'], z['pool_offsets']
        cand, model = z['cand_card'], z['row_model']
        bits = np.array([1, 2, 4, 8, 16])
        pick_all = np.repeat(self.pick, self.sizes)
        has_evidence = 'cand_pair_evidence_weight' in z
        blocks = []
        for r0 in range(0, self.R, block_rows):
            r1 = min(self.R, r0 + block_rows)
            a0, a1 = self.offsets[r0], self.offsets[r1]
            X = np.zeros((a1 - a0, N_STRUCT), dtype=np.float32)
            for r in range(r0, r1):
                a, b = self.offsets[r], self.offsets[r + 1]
                p = pool[poff[r]:poff[r + 1]]
                if not len(p):
                    continue
                cards = cand[a:b]
                col = colours[model[r], cards].astype(np.int64)
                pc = colours[model[r], p].astype(np.int64)
                known = pc > 0
                mono = known & np.array([popcount(x) == 1 for x in pc], dtype=bool)
                gold = known & ~mono
                mono_bits, gold_bits = pc[mono], pc[gold]
                profile = np.array([((pc[known] & bit) > 0).sum() for bit in bits])
                order = np.argsort(-profile, kind='stable')
                top = bits[order[0]] if profile[order[0]] else 0
                second = bits[order[1]] if profile[order[1]] else 0
                pb = band(len(p), POOL_BANDS)
                for i in range(b - a):
                    c = col[i]
                    row = X[a - a0 + i]
                    if c < 0:
                        row[2 * 3 * len(MONO_BUCKETS) + pb] = 1.
                        continue
                    if c == 0:
                        row[2 * 3 * len(MONO_BUCKETS) + 3 + pb] = 1.
                        continue
                    k = 0 if popcount(c) == 1 else 1
                    m = int(((mono_bits & c) > 0).sum())
                    row[(k * 3 + pb) * len(MONO_BUCKETS) + band(m, MONO_BUCKETS)] = 1.
                    row[2 * 3 * len(MONO_BUCKETS) + 6 + pb] = float(((gold_bits & c) > 0).sum())
                    base = 2 * 3 * len(MONO_BUCKETS) + 9
                    pip = int(multi[cards[i]])
                    flags = (bool(c & top), bool(c & second),
                             len(p) >= 3 and top and not (c & (top | second)))
                    for t, on in enumerate(flags):
                        if on:
                            row[base + (t * 2 + pip) * 3 + pb] = 1.
            sl = slice(a0, a1)
            ctx = z['cand_context'][sl]
            X[:, PAIR] = ctx * z['cand_context_weight'][sl]
            X[:, SHIFT] = z['cand_shift'][sl]
            X[:, FEATURES] = z['cand_features'][sl]
            cb = np.select([pick_all[sl] <= 3, pick_all[sl] <= 6], [0, 1], 2)
            for k in range(3):
                X[:, PAIR_BANDS.start + k] = np.where(cb == k, ctx, 0.)
            if has_evidence:
                X[:, PAIR_EVIDENCE] = ctx * np.log1p(z['cand_pair_evidence_weight'][sl])
            X[:, BASE] = z['cand_logit_base'][sl]
            if 'cand_pair_max' in z:
                for k, name in enumerate(('pair_max', 'pair_min', 'pair_pos', 'pair_neg')):
                    X[:, PAIR_SUMMARY.start + k] = z['cand_' + name][sl]
                actx = z['cand_aux_context'][sl]
                X[:, AUX.start] = z['cand_aux_logit_base'][sl]
                for k in range(3):
                    X[:, AUX.start + 1 + k] = np.where(cb == k, actx, 0.)
                X[:, AUX.start + 4] = actx * np.log1p(z['cand_aux_weight'][sl])
                for k, name in enumerate(('aux_max', 'aux_min', 'aux_pos', 'aux_neg')):
                    X[:, AUX_SUMMARY.start + k] = z['cand_' + name][sl]
            blocks.append(sparse.csr_matrix(X))
            del X
        return sparse.vstack(blocks, format='csr')


class Design:
    """Sparse design for one configuration; parameters laid out in blocks."""

    def __init__(self, t, cfg, shared=None):
        self.t, self.cfg = t, cfg
        C, G = t.C, len(t.group_names)
        if cfg.card_stage not in ('bands', 'picks'):
            raise ValueError('unknown card stage')
        nb = 3 if cfg.card_stage == 'bands' else 11
        struct = t.structure(cfg.colour_source)
        self.block = {}
        pos = 0
        for name, size in (('card', C), ('band', nb * C), ('struct', N_STRUCT), ('group', G), ('gamma', 1),
                           ('skill_card', C if cfg.skill == 'H' else 0),
                           ('skill_struct', N_STRUCT if cfg.skill == 'H' else 0)):
            self.block[name] = slice(pos, pos + size)
            pos += size
        self.P = pos
        cand = t.z['cand_card']
        n = len(cand)
        ones = np.ones(n)
        rng = np.arange(n)
        card = sparse.csr_matrix((ones, (rng, cand)), shape=(n, C))
        pick = np.repeat(t.pick, t.sizes)
        bands = np.select([pick <= 3, pick <= 6], [0, 1], 2) if nb == 3 else np.minimum(pick, 11) - 1
        band_m = sparse.csr_matrix((ones, (rng, cand * nb + bands)), shape=(n, nb * C))
        keep = np.ones(N_STRUCT)
        for on, cols in ((cfg.colour, COLOUR_SLICE), (cfg.pair, PAIR), (cfg.shift, SHIFT),
                         (cfg.features, FEATURES), (cfg.pair_bands, PAIR_BANDS),
                         (cfg.pair_evidence, PAIR_EVIDENCE), (cfg.base, BASE),
                         (cfg.pair_summary, PAIR_SUMMARY), (cfg.aux, AUX), (cfg.aux_summary, AUX_SUMMARY)):
            if not on:
                keep[cols] = 0.
        S = (struct @ sparse.diags(keep)).tocsr()
        S.eliminate_zeros()
        blocks = [card, band_m, S, sparse.csr_matrix((n, G + 1))]
        if cfg.skill == 'H':
            strong = sparse.diags(np.repeat(t.strong, t.sizes).astype(float))
            skill_keep = keep.copy()
            skill_keep[COLOUR_SLICE.stop:] = 0.       # strong deviations on colour terms only
            sk = (strong @ struct @ sparse.diags(skill_keep)).tocsr()
            sk.eliminate_zeros()
            blocks += [(strong @ card).tocsr(), sk]
        self.X = sparse.hstack(blocks, format='csr')
        del blocks, S
        if cfg.skill == 'S':
            self.fit_rows = t.train & t.strong
        else:
            self.fit_rows = t.train.copy()
        self.n_fit = int(self.fit_rows.sum())
        self.fit_rows = self.age_weighted(self.fit_rows)
        self.mask = np.repeat(self.fit_rows, t.sizes).astype(float)
        self.prior_mean_struct = np.zeros(N_STRUCT)
        if cfg.shared_prior:
            if shared is None:
                raise ValueError('shared_prior requires a shared structural estimate')
            self.prior_mean_struct = np.array([float(shared.get(k, 0.)) for k in STRUCT_NAMES]) * keep

    def age_weighted(self, rows):
        """Boolean fit rows -> likelihood weights (cfg.half_life_days, cfg.weight_mode).

        Age is measured back from the training end (tables v4). 'decay' is
        unnormalised (old evidence counts less, so priors weigh relatively
        more); 'normalised' rescales the same weights to mean 1 on the fit
        rows (recency only); 'uniform' gives every fit row the decay weights'
        mean (prior pull only). The normaliser n_fit stays the row count.
        """
        t, cfg = self.t, self.cfg
        if not cfg.half_life_days:
            if cfg.weight_mode != 'decay':
                raise ValueError('weight_mode needs half_life_days')
            return rows
        if rows.dtype != bool:
            raise ValueError('age weighting takes boolean fit rows')
        if not rows.any():                       # held-out scoring view: nothing is fitted
            return rows.astype(float)
        if t.draft_time is None or not np.isfinite(t.training_end):
            raise ValueError('age weighting needs tables v4 (draft_time, training_end_time)')
        dt = t.draft_time[t.z['row_draft']]
        if not np.isfinite(dt[rows]).all():
            raise ValueError('training row without a draft time')
        age = np.where(rows, (t.training_end - np.nan_to_num(dt)) / 86400., 0.)
        if (age[rows] < -1e-6).any():
            raise ValueError('training draft after the training end')
        w = rows * .5 ** (np.maximum(age, 0.) / cfg.half_life_days)
        mean_w = float(w[rows].mean())
        self.mean_age_weight, self.base_fit_rows = mean_w, rows
        if cfg.weight_mode == 'decay':
            return w
        if cfg.weight_mode == 'normalised':
            return w / mean_w
        if cfg.weight_mode == 'uniform':
            return rows * mean_w
        raise ValueError(f'unknown weight_mode {cfg.weight_mode!r}')

    def utilities(self, w):
        return self.X @ w

    def probabilities(self, u):
        t = self.t
        m = np.maximum.reduceat(u, t.starts)
        e = np.exp(u - m[t.row_of])
        s = np.add.reduceat(e, t.starts)
        return e / s[t.row_of], m + np.log(s)

    def objective(self, w):
        t, cfg, B = self.t, self.cfg, self.block
        u = self.utilities(w)
        p, lse = self.probabilities(u)
        row_loss = lse - u[t.chosen_index]
        loss = float((row_loss * self.fit_rows).sum())
        g = self.X.T @ ((p - t.y) * self.mask)
        # Card main effect around its group mean + gamma * outcome strength.
        theta, mu, gamma = w[B['card']], w[B['group']], w[B['gamma']][0]
        prior = mu[t.group] + (gamma * t.strength if cfg.outcome else 0.)
        d = theta - prior
        loss += .5 * cfg.tau_card * float(d @ d)
        g[B['card']] += cfg.tau_card * d
        g[B['group']] -= cfg.tau_card * np.bincount(t.group, weights=d, minlength=len(mu))
        if cfg.outcome:
            g[B['gamma']] -= cfg.tau_card * float(d @ t.strength)
        weak = 1e-4
        loss += .5 * weak * (float(mu @ mu) + gamma * gamma)
        g[B['group']] += weak * mu
        g[B['gamma']] += weak * gamma
        for name, tau, mean in (('band', cfg.tau_band, 0.), ('struct', cfg.tau_struct, self.prior_mean_struct),
                                ('skill_card', cfg.tau_skill, 0.), ('skill_struct', cfg.tau_skill, 0.)):
            v = w[B[name]] - mean
            if v.size:
                loss += .5 * tau * float(v @ v)
                g[B[name]] += tau * v
        return loss / self.n_fit, g / self.n_fit

    def fit(self, w0=None, maxiter=3000):
        w0 = np.zeros(self.P) if w0 is None else w0
        r = minimize(self.objective, w0, jac=True, method='L-BFGS-B',
                     options={'maxiter': maxiter, 'maxcor': 30, 'gtol': 1e-7, 'ftol': 1e-13})
        loss, g = self.objective(r.x)
        return r.x, {'objective': loss, 'gradient_inf': float(np.abs(g).max()), 'iterations': int(r.nit),
                     'converged': bool(r.success) or float(np.abs(g).max()) < 1e-5, 'message': str(r.message)}

    def strong_scoring_correction(self, w):
        """Per candidate: the strong-drafter deviations that ordinary rows lack.

        The design applies J-H's strong-specific card and colour deviations only
        to strong rows (so ordinary rows are fitted as ordinary drafters). The
        protocol scores every row with the strong utilities: an ordinary
        drafter's pick is graded against the same strong-player distribution
        as a strong drafter's. Zero for J-S and for strong rows.
        """
        t, B = self.t, self.block
        if self.cfg.skill != 'H':
            return 0.
        ordinary = ~np.repeat(t.strong, t.sizes)
        if not ordinary.any():
            return 0.
        ws = np.zeros(N_STRUCT)
        ws[COLOUR_SLICE] = w[B['skill_struct']][COLOUR_SLICE]   # the deviations cover colour terms only
        dev = w[B['skill_card']][t.z['cand_card']] + self.X[:, B['struct']] @ ws
        return np.where(ordinary, dev, 0.)

    def score_weights(self, w):
        """Utilities as scored for a strong drafter (H: shared + strong deviation), every row."""
        return self.utilities(w) + self.strong_scoring_correction(w)


def row_losses(t, logp_chosen, rows):
    return -logp_chosen[rows]


def log_prob_chosen(t, u, a=1.):
    m = np.maximum.reduceat(a * u, t.starts)
    s = np.add.reduceat(np.exp(a * u - m[t.row_of]), t.starts)
    return a * u[t.chosen_index] - m - np.log(s)


def top1(t, u, rows):
    """Top-1 accuracy with ties at the top sharing one hit (1/k credit)."""
    best = np.maximum.reduceat(u, t.starts)
    at_top = np.add.reduceat((u >= best[t.row_of]).astype(float), t.starts)
    hit = (u[t.chosen_index] >= best).astype(float)
    return np.divide(hit, at_top, out=np.zeros_like(hit), where=at_top > 0)[rows]


def temperature(t, u, rows):
    """Pooled exponent a on log-scores maximising holdout likelihood (fair comparison)."""
    from scipy.optimize import minimize_scalar
    r = minimize_scalar(lambda a: -log_prob_chosen(t, u, a)[rows].sum(), bounds=(.2, 5.), method='bounded',
                        options={'xatol': 1e-5})
    return float(r.x)


def evaluate(t, u, rows, fitted_a=None):
    lp = log_prob_chosen(t, u)
    a = temperature(t, u, rows) if fitted_a is None else fitted_a
    lpa = log_prob_chosen(t, u, a)
    return {'decisions': int(rows.sum()), 'log_loss': float(-lp[rows].mean()),
            'log_loss_tempered': float(-lpa[rows].mean()), 'temperature_exponent': a,
            'top1': float(top1(t, u, rows).mean())}


FOLDS = 5   # build_replays.stable_fold folds (v6 production isolation, tables' fold builds)
GRID = np.round(np.arange(.5, 3.0001, .05), 2)   # temperature exponents for pooled fitting


def per_draft(t, u, rows):
    """Per holdout draft: summed loss at every grid exponent, decisions, top-1 hits."""
    d = t.z['row_draft'][rows]
    keep = np.bincount(d, minlength=len(t.z['drafts'])) > 0
    ids = np.nonzero(keep)[0]
    loss = np.empty((len(ids), len(GRID)))
    for j, a in enumerate(GRID):
        lp = log_prob_chosen(t, u, a)
        loss[:, j] = np.bincount(d, weights=-lp[rows], minlength=len(t.z['drafts']))[keep]
    n = np.bincount(d, minlength=len(t.z['drafts']))[keep]
    hits = np.bincount(d, weights=top1(t, u, rows).astype(float), minlength=len(t.z['drafts']))[keep]
    return ids, loss, n, hits


def v6_utilities(t, column='cand_v6_reviewed'):
    v = t.z[column]
    return np.log(np.maximum(v, 1e-300))


EXPORT = ('J1', 'J2')     # arms whose holdout probabilities are exported for downstream audits


def export_probabilities(t, u, path, mask=None):
    """Per-candidate holdout probabilities (strong and ordinary rows) plus v6 for the same rows.

    `mask` restricts the exported rows (final: validation and shadow rows in
    one file, Traditional rows in another, as the acceptance scorer requires).
    """
    rows = np.nonzero(~t.train if mask is None else mask)[0]
    a, b = t.offsets[rows], t.offsets[rows + 1]
    idx = np.concatenate([np.arange(x, y) for x, y in zip(a, b)])
    p, _ = Design.probabilities(type('D', (), {'t': t})(), u)
    v6 = t.z['cand_v6_reviewed']
    np.savez_compressed(path, rows=rows, draft=t.z['drafts'][t.z['row_draft'][rows]], pick=t.pick[rows],
                        cohort=t.z['row_cohort'][rows], phase=t.z['row_phase'][rows], chosen=t.z['row_chosen'][rows],
                        cand_offsets=np.concatenate([[0], np.cumsum(b - a)]),
                        card=t.cards[t.z['cand_card'][idx]], probability=p[idx], v6_probability=v6[idx])


def develop(tables_path, configs, output, shared=None):
    t = Tables(tables_path)
    hold_strong = (~t.train) & t.strong
    if not t.residual[hold_strong].all():
        raise ValueError('holdout must be residual rows')
    result = {'protocol': PROTOCOL, 'tables': str(tables_path), 'validation_opened': False,
              'rows': {'train_strong': int((t.train & t.strong).sum()), 'train_ordinary': int((t.train & ~t.strong).sum()),
                       'holdout_strong': int(hold_strong.sum()), 'holdout_ordinary': int(((~t.train) & ~t.strong).sum())},
              'cards': t.C, 'arms': {}, 'grid': GRID.tolist()}
    meta = Path(str(tables_path)[:-4] + '.json')
    if meta.exists():
        m = json.loads(meta.read_text())
        result.update({'set': m['set'], 'evidence_class': m['provenance']['evidence_class'],
                       'tables_sha256': m['tables_sha256']})
    u6 = v6_utilities(t)
    result['arms']['v6'] = {'holdout_strong': evaluate(t, u6, hold_strong)}
    ux = v6_utilities(t, 'cand_v6_xf')
    result['arms']['v6_crossfit'] = {'holdout_strong': evaluate(t, ux, hold_strong)}
    drafts = {'v6': per_draft(t, u6, hold_strong), 'v6_crossfit': per_draft(t, ux, hold_strong)}
    warm = {}
    for cfg in configs:
        d = Design(t, cfg, shared)
        w, info = d.fit(warm.get((d.P, cfg.colour_source)))
        warm.setdefault((d.P, cfg.colour_source), w)
        u = d.score_weights(w)
        ev = evaluate(t, u, hold_strong)
        B = d.block
        struct = dict(zip(STRUCT_NAMES, map(float, w[B['struct']])))
        result['arms'][cfg.name] = {'config': asdict(cfg), 'fit': info, 'holdout_strong': ev,
                                    'train_strong': evaluate(t, u, t.train & t.strong, 1.),
                                    'gamma': float(w[B['gamma']][0]),
                                    'group_means': dict(zip(t.group_names, map(float, w[B['group']]))),
                                    'struct': struct}
        drafts[cfg.name] = per_draft(t, u, hold_strong)
        if cfg.export or cfg.name in EXPORT:
            output.mkdir(parents=True, exist_ok=True)
            export_probabilities(t, u, output / f'holdout-probabilities-{cfg.name}.npz')
        del d, u, w                        # free this design before building the next
        print(json.dumps({'arm': cfg.name, **ev, 'converged': info['converged'], 'iterations': info['iterations']}),
              flush=True)
    output.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(output / 'draft-losses.npz',
                        **{f'{k}__{part}': v for k, vals in drafts.items() for part, v in zip(('ids', 'loss', 'n', 'hits'), vals)})
    (output / 'development.json').write_text(json.dumps(result, indent=2, sort_keys=True) + '\n')
    return result


def self_test():
    rng = np.random.default_rng(7)
    import tempfile
    # Synthetic tables: 40 cards, true strengths, recover ordering via J-S.
    C, R = 40, 3000
    strength = rng.normal(size=C)
    cand, offs, chosen, pick, cohort, split = [], [0], [], [], [], []
    for r in range(R):
        k = rng.integers(4, 10)
        cs = rng.choice(C, size=k, replace=False)
        u = strength[cs] * 1.5
        p = np.exp(u - u.max()); p /= p.sum()
        chosen.append(int(rng.choice(k, p=p)))
        cand.extend(cs); offs.append(len(cand))
        pick.append(int(rng.integers(1, 11))); cohort.append(0); split.append(int(r >= 2400))
    n = len(cand)
    arrays = {'cards': np.array([f'c{i}' for i in range(C)]), 'drafts': np.array([f'd{i}' for i in range(R)]),
              'card_group': np.array(['common'] * C), 'card_strength': np.full(C, np.nan),
              'card_status': np.array(['readable'] * C), 'card_pips': np.zeros((C, 5), dtype=np.int8),
              'card_colours': np.full((6, C), -1, dtype=np.int8), 'cand_offsets': np.array(offs),
              'pool_offsets': np.zeros(R + 1, dtype=np.int64), 'pool_card': np.zeros(0, dtype=np.int32),
              'row_draft': np.arange(R), 'row_cohort': np.array(cohort), 'row_split': np.array(split),
              'row_phase': np.ones(R, dtype=np.int32), 'row_pick': np.array(pick), 'row_chosen': np.array(chosen),
              'row_model': np.full(R, 5), 'cand_card': np.array(cand), 'cand_logit_base': np.zeros(n),
              'cand_shift': np.zeros(n), 'cand_context': np.zeros(n), 'cand_context_weight': np.zeros(n),
              'cand_v6_xf': np.full(n, .1), 'cand_v6_reviewed': np.full(n, .1), 'cand_features': np.zeros((n, 6))}
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / 't.npz'
        np.savez_compressed(path, **arrays)
        t = Tables(path)
        # Scoring cohort (review finding C3): J-H fits ordinary rows as ordinary
        # drafters but scores every row as a strong drafter. The same rows
        # relabelled all-strong must get identical scoring utilities.
        mixed = {**arrays, 'row_cohort': (np.arange(len(arrays['row_cohort'])) % 2).astype(arrays['row_cohort'].dtype)}
        allstrong = {**arrays, 'row_cohort': np.zeros(len(arrays['row_cohort']), dtype=arrays['row_cohort'].dtype)}
        for name, a in (('t_mixed.npz', mixed), ('t_strong.npz', allstrong)):
            np.savez_compressed(Path(d) / name, **a)
        hd = Design(Tables(Path(d) / 't_mixed.npz'), Config('h', skill='H', tau_card=.1, tau_band=10.))
        hs = Design(Tables(Path(d) / 't_strong.npz'), Config('h', skill='H', tau_card=.1, tau_band=10.))
        wh = rng.normal(size=hd.P) * .3
        assert np.allclose(hd.score_weights(wh), hs.utilities(wh), atol=1e-10), 'ordinary rows not scored as strong'
        assert not np.allclose(hd.utilities(wh), hs.utilities(wh)), 'fixture must exercise the strong deviations'
        del hd, hs
        des = Design(t, Config('s', tau_card=.1, tau_band=10.))
        # Gradient check.
        w = rng.normal(size=des.P) * .1
        f0, g0 = des.objective(w)
        for j in rng.choice(des.P, 8, replace=False):
            e = np.zeros(des.P); e[j] = 1e-6
            num = (des.objective(w + e)[0] - des.objective(w - e)[0]) / 2e-6
            assert abs(num - g0[j]) < 1e-6 * max(1, abs(num)), (j, num, g0[j])
        w, info = des.fit()
        assert info['converged'], info
        est = w[des.block['card']]
        corr = np.corrcoef(est, strength)[0, 1]
        assert corr > .95, corr
        hold = ~t.train
        ev = evaluate(t, des.score_weights(w), hold)
        uni = evaluate(t, np.zeros(n), hold)
        assert ev['log_loss'] < uni['log_loss'] - .1 and .7 < ev['temperature_exponent'] < 1.4, (ev, uni)
        dh = Design(t, Config('h', skill='H'))
        f0, g0 = dh.objective(rng.normal(size=dh.P) * .1)
        # Drift: age weighting recovers late strengths after a planted drift.
        times = np.sort(rng.uniform(0, 100, R)) * 86400.
        late = rng.normal(size=C)
        drift = {**arrays, 'draft_time': times, 'training_end_time': np.array(times[2399])}
        cand_d, chosen_d = [], []
        for r in range(R):
            wgt = min(1., times[r] / (60 * 86400.))
            cs = drift['cand_card'][drift['cand_offsets'][r]:drift['cand_offsets'][r + 1]]
            uu = ((1 - wgt) * strength + wgt * late)[cs] * 1.5
            pp = np.exp(uu - uu.max()); pp /= pp.sum()
            chosen_d.append(int(rng.choice(len(cs), p=pp)))
        drift['row_chosen'] = np.array(chosen_d)
        dpath = Path(d) / 'drift.npz'
        np.savez_compressed(dpath, **drift)
        td = Tables(dpath)
        losses = {}
        for hl in (0., 20.):
            dd = Design(td, Config('d', tau_card=.3, tau_band=10., half_life_days=hl))
            if hl:
                wv = rng.normal(size=dd.P) * .1
                f0, g0 = dd.objective(wv)
                for jj in rng.choice(dd.P, 6, replace=False):
                    e = np.zeros(dd.P); e[jj] = 1e-6
                    num = (dd.objective(wv + e)[0] - dd.objective(wv - e)[0]) / 2e-6
                    assert abs(num - g0[jj]) < 1e-6 * max(1, abs(num)), (jj, num, g0[jj])
            wv, inf = dd.fit()
            assert inf['converged'], inf
            losses[hl] = evaluate(td, dd.score_weights(wv), ~td.train)['log_loss']
        assert losses[20.] < losses[0.] - .01, losses
        dec = Design(td, Config('d', tau_card=.3, tau_band=10., half_life_days=20.))
        nrm = Design(td, Config('d', tau_card=.3, tau_band=10., half_life_days=20., weight_mode='normalised'))
        uni = Design(td, Config('d', tau_card=.3, tau_band=10., half_life_days=20., weight_mode='uniform'))
        fr = dec.base_fit_rows
        assert fr.dtype == bool and abs(nrm.fit_rows[fr].mean() - 1) < 1e-12
        assert np.allclose(nrm.fit_rows, dec.fit_rows / dec.mean_age_weight)
        assert np.allclose(uni.fit_rows[fr], dec.mean_age_weight) and not uni.fit_rows[~fr].any()
        assert abs(uni.fit_rows.sum() - dec.fit_rows.sum()) < 1e-9 * dec.fit_rows.sum()
        for name, dd in (('normalised', nrm), ('uniform', uni)):
            wv, inf = dd.fit()
            assert inf['converged'], inf
            losses[name] = evaluate(td, dd.score_weights(wv), ~td.train)['log_loss']
        assert losses['normalised'] < losses['uniform'] - .01, losses   # synthetic drift is recency, not shrinkage
    print(f'Joint model contracts passed: analytic gradient, strength recovery r={corr:.3f}, '
          f'holdout temperature {ev["temperature_exponent"]:.2f}, drift weighting {losses[0.]:.3f} -> {losses[20.]:.3f} '
          f'(normalised {losses["normalised"]:.3f}, uniform {losses["uniform"]:.3f}).')
    split_self_test()


def split_self_test():
    """shadow_final split into fold jobs and a join job scores every stored
    puzzle exactly as the single job does (fits stubbed: control flow only)."""
    import tempfile
    from types import SimpleNamespace
    g = globals()
    saved = {k: g[k] for k in ('Tables', 'fit_embedding', 'export_probabilities')}
    R, k_per_row = 60, 3
    isolation = np.array([(-1 if r < 20 else (r % 5)) for r in range(R)], dtype=np.int32)
    phase = np.where(np.arange(R) < 20, 1, 3)

    class FakeTables:
        def __init__(self, path):
            self.R, self.C = R, 4
            self.cards = np.array(['a', 'b', 'c', 'd'])
            self.sizes = np.full(R, k_per_row)
            self.z = {'cand_card': np.tile(np.arange(k_per_row), R)}
            self.train = phase == 1
            self.production = phase == 3
            self.validation = np.zeros(R, bool)
            self.traditional = np.zeros(R, bool)
            self.isolation = isolation

    class FakeDesign:
        def score(self, w, v):
            return np.full(R * k_per_row, float(w[0] + v[0, 0]))

        def strong_scoring_correction(self, w):
            return np.zeros(R * k_per_row)

    calls = []

    def fake_fit(t, cfg, shared=None, fixed=None, folds=(), fold_rows_in_training=False, reload=None):
        calls.append(list(folds))
        fits = {k: {'w': np.array([10. + k]), 'v': np.array([[.5 * k]]), 'w_base': np.array([k]),
                    'info': {'converged': True, 'objective': 1., 'iterations': 3}} for k in folds}
        extra = {'embedding_v': np.array([[.25]]), 'embedding_w_base': np.array([0.]), 'fold_fits': fits,
                 'hold_design': (FakeDesign(), None, np.arange(R * k_per_row)), 'tables': t,
                 **{x: 0 for x in ('rank', 'ridge', 'module_sha256', 'half_life_days', 'weight_mode')}}
        return np.array([1.]), None, np.zeros(R * k_per_row), {'converged': True}, extra

    exported = {}
    g.update(Tables=FakeTables, fit_embedding=fake_fit,
             export_probabilities=lambda t, u, path, mask=None: exported.__setitem__(Path(path).parent.name, u.copy()))
    try:
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / 't.json').write_text(json.dumps({'phase': 'shipped', 'set': 'mom', 'tables_sha256': 'f' * 64,
                                                  'provenance': {'evidence_class': 'legacy'}}))
            cfg = SimpleNamespace(embedding=True)
            sel = {'mom': {'rank': 16, 'ridge': 1.0}}
            exps = {'J': {'legacy': 1.0}}
            g['asdict'], asdict_saved = (lambda c: {}), g['asdict']
            try:
                shadow_final(d / 't.npz', cfg, exps, d / 'single', embedding_selection=sel)
                for name, only in (('a', [0, 1]), ('b', [2, 3]), ('c', [4])):
                    out = shadow_final(d / 't.npz', cfg, exps, d / name, embedding_selection=sel,
                                       fold_only=only, fold_fits_out=d / f'fits-{name}.npz')
                    assert out['folds_refitted'] == only and (d / f'fits-{name}.json').exists(), out
                files = [d / f'fits-{x}.npz' for x in 'abc']
                shadow_final(d / 't.npz', cfg, exps, d / 'join', embedding_selection=sel, fold_fits_in=files)
                assert calls == [[0, 1, 2, 3, 4], [0, 1], [2, 3], [4], []], calls
                assert np.array_equal(exported['single'], exported['join']), 'join scores differ from the single job'
                joined = json.loads((d / 'join' / 'shadow.json').read_text())['production_isolation']
                assert joined['split']['fold_fit_files'] == ['fits-a.npz', 'fits-b.npz', 'fits-c.npz'], joined
                single = json.loads((d / 'single' / 'shadow.json').read_text())['production_isolation']
                assert {k: v for k, v in joined.items() if k != 'split'} == single, (joined, single)
                p1, p2 = np.load(d / 'single' / 'shadow-parameters.npz'), np.load(d / 'join' / 'shadow-parameters.npz')
                assert sorted(p1.files) == sorted(p2.files) and all(np.array_equal(p1[f], p2[f]) for f in p1.files)
                for bad, pattern in ((files[:2], 'cover'), (files + [files[0]], 'more than one')):
                    try:
                        shadow_final(d / 't.npz', cfg, exps, d / 'bad', embedding_selection=sel, fold_fits_in=bad)
                    except ValueError as e:
                        assert pattern in str(e), e
                    else:
                        raise AssertionError('accepted ' + pattern)
                for other, pattern in (({'mom': {'rank': 8, 'ridge': 1.0}}, 'rank or ridge'),):
                    try:
                        shadow_final(d / 't.npz', cfg, exps, d / 'bad', embedding_selection=other, fold_fits_in=files)
                    except ValueError as e:
                        assert pattern in str(e), e
                    else:
                        raise AssertionError('accepted ' + pattern)
                (d / 't.json').write_text(json.dumps({'phase': 'shipped', 'set': 'mom', 'tables_sha256': 'e' * 64,
                                                      'provenance': {'evidence_class': 'legacy'}}))
                try:
                    shadow_final(d / 't.npz', cfg, exps, d / 'bad', embedding_selection=sel, fold_fits_in=files)
                except ValueError as e:
                    assert 'different tables' in str(e), e
                else:
                    raise AssertionError('accepted different tables')
                for kw in ({'fold_only': [0]}, {'fold_fits_out': d / 'x.npz'},
                           {'fold_only': [0], 'fold_fits_out': d / 'x.npz', 'fold_fits_in': files}):
                    try:
                        shadow_final(d / 't.npz', cfg, exps, d / 'bad', embedding_selection=sel, **kw)
                    except ValueError as e:
                        assert 'fold-fits' in str(e), e
                    else:
                        raise AssertionError(f'accepted {sorted(kw)}')
            finally:
                g['asdict'] = asdict_saved
    finally:
        g.update(saved)
    print('Split fold refits: fold jobs plus join score every stored puzzle exactly as the single job.')


EMBED_MAXITER = 1500   # pool_aware_v7_joint_embedding CLI default used in development


@contextlib.contextmanager
def _embedding_settings(emb, cfg):
    """The vendored embedding module with this module's age weights and ridge grid.

    The vendored module (unchanged, sha256 pinned in the parity record) resets
    fit rows to booleans in `select_fit_rows`. While active, its design class
    is replaced by a subclass that applies `Design.age_weighted` to those rows,
    and its ridge grid by `cfg.embedding_ridges` when given. Unweighted,
    default-grid recipes leave the module untouched.
    """
    ridges = tuple(float(x) for x in cfg.embedding_ridges)
    if not cfg.half_life_days and not ridges:
        yield
        return
    base_cls, base_ridges = emb.EmbeddedDesign, emb.RIDGES

    class Weighted(base_cls):
        def select_fit_rows(self, rows):
            super().select_fit_rows(rows)            # boolean rows, row-count normaliser
            rows = self.fit_rows
            self.fit_rows = self.age_weighted(rows)
            self.mask = np.repeat(self.fit_rows, self.t.sizes).astype(float)
            if cfg.half_life_days:
                if (self.fit_rows[~rows] != 0).any() or not (self.fit_rows[rows] > 0).all():
                    raise ValueError('age weights leak outside the selected fit rows')
                if cfg.weight_mode == 'normalised' and abs(self.fit_rows[rows].mean() - 1) > 1e-9:
                    raise ValueError('normalised age weights must average 1 on the fit rows')

    emb.EmbeddedDesign = Weighted
    if ridges:
        emb.RIDGES = ridges
    try:
        yield
    finally:
        emb.EmbeddedDesign, emb.RIDGES = base_cls, base_ridges


def _fit_training_weighted(emb, train, cfg, fixed=None):
    with _embedding_settings(emb, cfg):
        if fixed is None:
            return emb.fit_training(train, cfg, EMBED_MAXITER)
        out = _fit_training_fixed(emb, train, cfg, *fixed)
        out[3].pop('design', None)
        return out


def _fit_training_fixed(emb, t, cfg, rank, ridge):
    """emb.fit_training with the rank and ridge already selected (one inner trial).

    Step for step the vendored procedure: the inner J base fit, the inner
    trial at (rank, ridge) from the same seeded start (it supplies the refit's
    starting vectors and its inner loss, which must equal the grid's value
    for that trial), then the full-training refit. Trials are independent, so
    this reproduces the grid run's result for the selected cell without
    fitting the others."""
    rank, ridge = int(rank), float(ridge)
    d = emb.EmbeddedDesign(t, cfg)
    t.struct = None
    fit, tune = emb.inner_masks(t)
    d.select_fit_rows(fit)
    inner_scales = d.scales()
    w_inner, base_inner = emb.optimize(d.objective, np.zeros(d.P), inner_scales[0], EMBED_MAXITER)
    report = dict(converged=False, selection=None, trials=[], inner_base=base_inner, fixed_selection=True,
                  inner_fit_rows=int(fit.sum()), inner_tune_strong=int(tune.sum()),
                  rank_grid=[rank], ridge_grid=[ridge], validation_opened=False)
    if not base_inner['converged']:
        return None, None, None, report
    baseline_loss = emb.raw_loss(t, d.score_weights(w_inner), tune)
    report['inner_baseline_strong_log_loss'] = baseline_loss
    w, v, info = d.fit_staged(w_inner, emb.initial_vectors(t.C, rank), ridge, EMBED_MAXITER, inner_scales)
    if not info['converged']:
        return None, None, None, report
    loss = emb.raw_loss(t, d.score(w, v), tune)
    trial = dict(rank=rank, ridge=ridge, inner_baseline_strong_log_loss=baseline_loss, inner_strong_log_loss=loss,
                 inner_delta_vs_J2_s1=loss - baseline_loss, fit=info)
    report['trials'].append(trial)
    report['selection'] = trial
    print(json.dumps(trial), flush=True)
    v0 = v.copy()
    d.select_fit_rows(t.train)
    full_scales = d.scales()
    w_base, base_full = emb.optimize(d.objective, w_inner, full_scales[0], EMBED_MAXITER)
    report['full_base'] = base_full
    if not base_full['converged']:
        return None, None, None, report
    w, v, final = d.fit_staged(w_base, v0, ridge, EMBED_MAXITER, full_scales)
    report['final_fit'] = final
    report['converged'] = final['converged']
    print(json.dumps(dict(stage='full_training_refit', fit=final)), flush=True)
    report['design'] = d                  # reused by the fold-isolated refits (no second copy)
    return w_base, w, v, report


def _embedding_view(t, mask):
    """emb.subset copies Tables shallowly; give each view its own structure
    cache holding its own rows (the shared cache would hold all rows)."""
    import pool_aware_v7_joint_embedding as emb
    x, _, ci = emb.subset(t, mask)
    x._structs = {'inferred': x.struct}
    return x, ci


# --------------------------------------------------------------------------
# fold isolation of stored puzzles (the shadow and, later, serving)
# --------------------------------------------------------------------------

def training_fold(t):
    """Per row: build_replays.stable_fold of its draft for training rows, -1 otherwise.

    The same five-fold assignment as the tables' fold-isolated v6 components
    and auxiliary counts, and as v6's production isolation."""
    import build_replays as br
    names = t.z['drafts']
    draft_fold = np.array([br.stable_fold(str(d), FOLDS) for d in names])
    return np.where(t.train, draft_fold[t.z['row_draft']], -1)


def fold_fit_utilities(t, cfg, k, rows, shared=None, warm=None, embedding=None):
    """Utilities for `rows` from the fit that excludes training fold k.

    Non-embedding recipes refit J on the training rows outside fold k (warm
    start from the full fit). Embedding recipes keep the full fit's selected
    rank and ridge (no new inner grid) and refit both stages on the same rows,
    warm-started from the full fit. Returns (u over all candidates, of which
    only `rows`' candidates are meaningful; fit info; parameters).
    """
    fold = training_fold(t)
    keep = t.train & (fold != k)
    if not (t.train & (fold == k)).any():
        raise ValueError(f'training fold {k} is empty')
    if (rows & keep).any():
        raise ValueError('scored rows must be outside the fold fit')
    u = np.zeros(len(t.z['cand_card']))
    if not cfg.embedding:
        tk = copy.copy(t)
        tk.train = keep
        d = Design(tk, cfg, shared)
        w, info = d.fit(warm)
        if not info['converged']:
            raise RuntimeError(f'fold {k} fit did not converge')
        u_all = d.score_weights(w)
        u[np.repeat(rows, t.sizes)] = u_all[np.repeat(rows, t.sizes)]
        return u, info, {'w': w}
    import pool_aware_v7_joint_embedding as emb
    w_base_full, v_full, ridge = embedding
    with _embedding_settings(emb, cfg):
        view, _ = _embedding_view(t, keep)
        d = emb.EmbeddedDesign(view, cfg)
        view.struct = None
        d.select_fit_rows(view.train)
        scales = d.scales()
        w_base, base = emb.optimize(d.objective, w_base_full, scales[0], EMBED_MAXITER)
        if not base['converged']:
            raise RuntimeError(f'fold {k} base fit did not converge')
        w, v, info = d.fit_staged(w_base, v_full.copy(), ridge, EMBED_MAXITER, scales)
        del d, view
    if not info['converged']:
        raise RuntimeError(f'fold {k} embedding fit did not converge')
    hold, ci = _embedding_view(t, rows)
    dh = emb.EmbeddedDesign(hold, cfg)
    u[ci] = dh.score(w, v) + dh.strong_scoring_correction(w)
    return u, info, {'w': w, 'v': v, 'w_base': w_base}


def fit_embedding(t, cfg, shared=None, fixed=None, folds=(), fold_rows_in_training=False, reload=None):
    """Final fit of an embedding recipe with the development procedure.

    `pool_aware_v7_joint_embedding.fit_training` on the training rows only
    (or, with `fixed`, its single selected trial): J terms first, rank and
    ridge from the inner draft split (aux fold 0), then the full-training
    refit. Held-out rows (validation, Traditional, shadow) are scored by a
    design built on the held-out view. Training-row utilities stay 0.

    `folds`: training folds to refit without (fold isolation of stored
    puzzles). Each refit reuses the full fit's training design and gives the
    fold's rows zero weight (`select_fit_rows`), which is the same objective
    as fitting the subset without a second copy of the tables; it keeps the
    selected rank and ridge and starts from the full fit. The parameters are
    returned in extra['fold_fits']. With `fold_rows_in_training` (development
    checks), each fold's strong training rows are also scored in and out of
    sample (extra['fold_row_log_prob']).
    """
    import pool_aware_v7_joint_embedding as emb
    if shared is not None or cfg.shared_prior:
        raise ValueError('the embedding procedure was developed without the shared prior')
    if cfg.colour_source != 'inferred':
        raise ValueError('the embedding procedure was developed on inferred colours')
    if folds and fixed is None:
        raise ValueError('fold refits need the fixed selection')

    def view(mask):
        return _embedding_view(t, mask)
    fold_fits, fold_lp = {}, {}
    with _embedding_settings(emb, cfg):
        train, _ = view(t.train)
        train_fold_all = training_fold(t)[t.train] if folds else None
        if reload is not None:
            # Peak memory (MOM rehearsal: 15.1 GB of about 16): the training view
            # holds its own copies, so release the full tables while fitting and
            # reload them from disk for the held-out scoring.
            release_tables(t)
        if fixed is None:
            w_base, w, v, report = emb.fit_training(train, cfg, EMBED_MAXITER)
        else:
            w_base, w, v, report = _fit_training_fixed(emb, train, cfg, *fixed)
        if not report['converged'] or w is None:
            raise RuntimeError('final embedding fit did not converge')
        dt = report.pop('design', None)
        if folds:
            train_fold = train_fold_all
            ridge = float(report['selection']['ridge'])
            if fold_rows_in_training:
                lp_in = log_prob_chosen(train, dt.score(w, v))
            for k in folds:
                keep = train_fold != k
                if keep.all():
                    raise ValueError(f'training fold {k} is empty')
                dt.select_fit_rows(keep)
                scales = dt.scales()
                wb, base = emb.optimize(dt.objective, w_base, scales[0], EMBED_MAXITER)
                if not base['converged']:
                    raise RuntimeError(f'fold {k} base fit did not converge')
                wk, vk, info_k = dt.fit_staged(wb, v.copy(), ridge, EMBED_MAXITER, scales)
                if not info_k['converged']:
                    raise RuntimeError(f'fold {k} embedding fit did not converge')
                fold_fits[k] = {'w': wk, 'v': vk, 'w_base': wb, 'info': info_k}
                if fold_rows_in_training:
                    rows = (~keep) & train.strong
                    fold_lp[k] = (lp_in[rows], log_prob_chosen(train, dt.score(wk, vk))[rows])
                print(json.dumps({'fold_refit': k, 'converged': info_k['converged'],
                                  'iterations': info_k.get('iterations')}), flush=True)
        del dt, train
    if reload is not None:
        t = reload()
    hold, ci = view(~t.train)
    d = emb.EmbeddedDesign(hold, cfg)
    u = np.zeros(len(t.z['cand_card']))
    u[ci] = d.score(w, v) + d.strong_scoring_correction(w)     # every row scored as a strong drafter
    sel = report['selection']
    info = {'converged': True, 'objective': report['final_fit']['objective'],
            'iterations': report['final_fit']['iterations'], 'gradient_inf': report['final_fit']['gradient_inf']}
    extra = {'embedding_v': v, 'embedding_w_base': w_base,
             'rank': int(v.shape[1]), 'ridge': float(sel['ridge']),
             'inner_delta_vs_base': sel['inner_delta_vs_J2_s1'], 'inner_tune_strong': report['inner_tune_strong'],
             'trials_converged': all(x['fit']['converged'] for x in report['trials']),
             'module_sha256': hashlib.sha256(Path(emb.__file__).read_bytes()).hexdigest(),
             'ridge_grid': report['ridge_grid'], 'rank_grid': report['rank_grid'],
             'trials': [{'rank': x['rank'], 'ridge': x['ridge'], 'inner_strong_log_loss': x['inner_strong_log_loss'],
                         'converged': x['fit']['converged']} for x in report['trials']],
             'half_life_days': cfg.half_life_days, 'weight_mode': cfg.weight_mode,
             'fold_fits': fold_fits, 'fold_row_log_prob': fold_lp, 'hold_design': (d, hold, ci), 'tables': t}
    return w, d, u, info, extra


def release_tables(t):
    """Drop a Tables object's large arrays in place (the caller reloads it)."""
    import gc
    t.z.clear()
    t.struct, t._structs = None, {}
    for name in ('y', 'row_of', 'offsets', 'starts', 'sizes', 'chosen_index'):
        setattr(t, name, None)
    gc.collect()


def final(tables_path, cfg, exponents, output, shared=None, embedding_selection=None, report_only=None):
    """Single validation read: fit the frozen recipe, score validation rows.

    The temperature exponent per arm is the frozen development value; nothing
    is fitted on validation rows. Writes per-draft losses (v6 at its frozen
    development exponent, J at its own), holdout probabilities for every row,
    and the fitted parameters. The production shadow is not part of the read
    (`shadow_final`, its own job).
    """
    t = Tables(tables_path)
    hold = ~t.train
    scored = t.validation | t.production | t.traditional
    if not scored[hold].all() or scored[t.train].any():
        raise ValueError('final tables must hold out exactly the validation, Traditional and shadow rows')
    extra = {}
    if cfg.embedding:
        # Rank and ridge are frozen per format from the development inner
        # selection (combined round); the read refits at that selection
        # (the full grid does not fit the 6-hour job limit for MOM).
        set_id = json.loads(Path(str(tables_path)[:-4] + '.json').read_text())['set']
        sel = (embedding_selection or {}).get(set_id)
        if sel is None:
            raise ValueError(f'no frozen embedding rank and ridge for {set_id}')
        w, d, u, info, extra = fit_embedding(t, cfg, shared, fixed=(sel['rank'], sel['ridge']),
                                             reload=lambda: Tables(tables_path))
        t = extra.pop('tables')
    else:
        d = Design(t, cfg, shared)
        w, info = d.fit()
        if not info['converged']:
            raise RuntimeError('final fit did not converge')
        u = d.score_weights(w)
    if t.production.any():
        raise ValueError('the production shadow is scored outside the read (shadow_final)')
    B = d.block
    strong = t.validation & t.strong
    u6 = v6_utilities(t)
    meta_path = Path(str(tables_path)[:-4] + '.json')
    meta_json = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    if meta_json.get('set') == 'powered-cube':
        scope = 'powered-cube'
    else:
        scope = 'strict' if meta_json.get('provenance', {}).get('evidence_class') == 'strict_game_time' else 'legacy'
    a_j, a_v6 = exponents['J'][scope], exponents['v6'][scope]
    out = {'protocol': PROTOCOL, 'phase': 'final', 'validation_opened': True, 'tables': str(tables_path),
           'config': asdict(cfg), 'fit': info, 'scope': scope, 'frozen_temperature_exponents': {'J': a_j, 'v6': a_v6},
           'rows': {'train': int(t.train.sum()), 'validation_strong': int(strong.sum()),
                    'validation_ordinary': int((t.validation & ~t.strong).sum()),
                    'production_shadow': int(t.production.sum()),
                    'traditional_strong': int((t.traditional & t.strong).sum()),
                    'traditional_ordinary': int((t.traditional & ~t.strong).sum())},
           'validation_strong': {'J': evaluate(t, u, strong, a_j), 'v6': evaluate(t, u6, strong, a_v6)}}
    trad = t.traditional & t.strong
    if trad.any():
        out['traditional_strong'] = {'J': evaluate(t, u, trad, a_j), 'v6': evaluate(t, u6, trad, a_v6),
                                     'decisions': int(trad.sum())}
    meta = Path(str(tables_path)[:-4] + '.json')
    if meta.exists():
        m = json.loads(meta.read_text())
        if m.get('phase') != 'final':
            raise ValueError('tables were not built in the final phase')
        out.update({'set': m['set'], 'evidence_class': m['provenance']['evidence_class'], 'tables_sha256': m['tables_sha256']})
    output.mkdir(parents=True, exist_ok=True)
    drafts = {'J': per_draft(t, u, strong), 'v6': per_draft(t, u6, strong)}
    if report_only:
        raise ValueError('the report-only comparison runs as its own time-bounded stage (report_only_fit)')
    np.savez_compressed(output / 'draft-losses.npz',
                        **{f'{k}__{part}': v for k, vals in drafts.items() for part, v in zip(('ids', 'loss', 'n', 'hits'), vals)})
    export_probabilities(t, u, output / 'validation-probabilities-J.npz', t.validation | t.production)
    if t.traditional.any():
        export_probabilities(t, u, output / 'traditional-probabilities-J.npz', t.traditional)
    np.savez_compressed(output / 'fitted-parameters.npz', w=w, cards=t.cards, group_names=np.array(t.group_names),
                        struct_names=np.array(STRUCT_NAMES),
                        **{f'block_{k}': np.array([v.start, v.stop]) for k, v in B.items()},
                        **{k: v for k, v in extra.items() if isinstance(v, np.ndarray)})
    for k in ('fold_fits', 'fold_row_log_prob', 'hold_design'):
        extra.pop(k, None)
    if extra:
        out['embedding'] = {k: v for k, v in extra.items() if not isinstance(v, np.ndarray)}
    out['grid'] = GRID.tolist()
    out['top1_tie_rule'] = 'fractional'
    (output / 'final.json').write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    return out


def report_only_fit(tables_path, report_only, output, shared=None):
    """Owner decision 2026-11-30: plain J2-s1 on the same validation rows, report-only.

    Runs after every acceptance output of the read is written and uploaded, as
    its own time-bounded step, so it can never cost the read (MOM is close to
    the job limit). Enters no acceptance condition; writes report-only.json and
    report-only-draft-losses.npz beside final.json.
    """
    t = Tables(tables_path)
    m = json.loads(Path(str(tables_path)[:-4] + '.json').read_text())
    if m.get('phase') != 'final':
        raise ValueError('report-only comparison needs the final tables')
    scope = 'powered-cube' if m['set'] == 'powered-cube' else (
        'strict' if m['provenance']['evidence_class'] == 'strict_game_time' else 'legacy')
    cfg0 = Config(**report_only['recipe'])
    d0 = Design(t, cfg0, shared)
    w0, info0 = d0.fit()
    a0 = report_only['temperature_exponents'][scope]
    u0 = d0.score_weights(w0)
    strong = t.validation & t.strong
    out = {'protocol': PROTOCOL, 'phase': 'final-report-only', 'set': m['set'], 'name': cfg0.name,
           'enters_acceptance': False, 'fit': info0, 'scope': scope, 'temperature_exponent': a0,
           'validation_strong': evaluate(t, u0, strong, a0), 'tables_sha256': m['tables_sha256']}
    output.mkdir(parents=True, exist_ok=True)
    ids, loss, n, hits = per_draft(t, u0, strong)
    np.savez_compressed(output / 'report-only-draft-losses.npz', **{f'{cfg0.name}__{k}': v for k, v in
                                                                    zip(('ids', 'loss', 'n', 'hits'), (ids, loss, n, hits))})
    (output / 'report-only.json').write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    return out


# --------------------------------------------------------------------------
# Split fold refits (MOM's shipped refit exceeds one job's time limit). The
# fold jobs and the join job each build the same tables and run the same full
# fit; a fold job saves its fold refits (parameters only, no rows), and the
# join job scores with them. Each fold refit starts from its own job's full
# fit, as in the single-job procedure.
FOLD_INFO_KEYS = ('converged', 'objective', 'iterations', 'gradient_inf')


def save_fold_fits(path, tables_sha256, selection, w, v, w_base, fold_fits):
    meta = {'tables_sha256': tables_sha256, 'rank': int(selection['rank']), 'ridge': float(selection['ridge']),
            'folds': sorted(int(k) for k in fold_fits),
            'info': {str(k): {x: ff['info'][x] for x in FOLD_INFO_KEYS if x in ff['info']} for k, ff in fold_fits.items()}}
    arrays = {'full_w': w, 'full_v': v, 'full_w_base': w_base}
    for k, ff in fold_fits.items():
        arrays.update({f'fold{k}_w': ff['w'], f'fold{k}_v': ff['v'], f'fold{k}_w_base': ff['w_base']})
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(path, meta=np.array(json.dumps(meta, sort_keys=True)), **arrays)
    return meta


def load_fold_fits(paths, tables_sha256, selection, folds):
    """Fold refits from the fold jobs, checked against this job's tables,
    selection and fold set: every fold exactly once, nothing else."""
    fits, full, seen = {}, [], set()
    for path in paths:
        with np.load(path, allow_pickle=False) as z:
            meta = json.loads(str(z['meta']))
            if meta['tables_sha256'] != tables_sha256:
                raise ValueError(f'{Path(path).name}: fold fits were built on different tables')
            if meta['rank'] != int(selection['rank']) or meta['ridge'] != float(selection['ridge']):
                raise ValueError(f'{Path(path).name}: fold fits use a different rank or ridge')
            for k in meta['folds']:
                if k in seen:
                    raise ValueError(f'fold {k} appears in more than one fold-fit file')
                seen.add(k)
                fits[k] = {'w': z[f'fold{k}_w'], 'v': z[f'fold{k}_v'], 'w_base': z[f'fold{k}_w_base'],
                           'info': meta['info'][str(k)]}
            full.append((Path(path).name, {x: z[f'full_{x}'] for x in ('w', 'v', 'w_base')}))
    if seen != set(int(k) for k in folds):
        raise ValueError(f'fold fits cover {sorted(seen)}, the tables need {sorted(int(k) for k in folds)}')
    if not all(fits[k]['info'].get('converged') for k in fits):
        raise ValueError('a loaded fold refit did not converge')
    return fits, full


def full_fit_difference(full, w, v, w_base):
    """Largest absolute difference between this job's full fit and each fold
    job's (recorded, not gated: the fits run on separate machines)."""
    own = {'w': w, 'v': v, 'w_base': w_base}
    return {name: {x: float(np.max(np.abs(np.asarray(a[x]) - np.asarray(own[x])))) if np.shape(a[x]) == np.shape(own[x])
                   else None for x in own} for name, a in full}


def shadow_final(tables_path, cfg, exponents, output, shared=None, embedding_selection=None,
                 fold_only=None, fold_fits_out=None, fold_fits_in=()):
    """Isolated production shadow, outside the single read (no validation rows).

    Shadow-phase tables: the read's training rows plus the stored Pack One
    puzzles. Fits the selected recipe at its frozen rank and ridge, refits it
    without each training fold that holds a puzzle's source draft, and scores
    every puzzle with the fit that never saw its source draft (the full fit
    when its source is not a training draft). Exports the phase-3 rows and
    the parameters of every fit.

    Split runs (embedding recipe only): `fold_only` refits just those folds,
    saves them to `fold_fits_out` and stops; `fold_fits_in` skips the fold
    refits and scores with the saved ones.
    """
    if (fold_only is not None) != (fold_fits_out is not None) or (fold_only is not None and fold_fits_in):
        raise ValueError('use --fold-only with --fold-fits-out, or --fold-fits-in alone')
    t = Tables(tables_path)
    m = json.loads(Path(str(tables_path)[:-4] + '.json').read_text())
    phase = m.get('phase')
    # shadow: the read's training rows; shipped: validation drafts trained on too
    # (post-acceptance refit). Either way only stored puzzles are held out.
    if phase not in ('shadow', 'shipped') or t.traditional.any() or (t.validation & ~t.train).any() \
            or (phase == 'shadow' and t.validation.any()):
        raise ValueError('shadow_final needs shadow- or shipped-phase tables (no held-out validation or Traditional rows)')
    if not ((~t.train) == t.production).all():
        raise ValueError('every held-out row must be a stored puzzle')
    scope = 'powered-cube' if m['set'] == 'powered-cube' else (
        'strict' if m['provenance']['evidence_class'] == 'strict_game_time' else 'legacy')
    folds = sorted(set(t.isolation[t.production & (t.isolation >= 0)].tolist()))
    isolation = {'rows_by_fold': {}, 'production_rows_without_training_source':
                 int((t.production & (t.isolation < 0)).sum()), 'folds': {}}
    params = {}
    if cfg.embedding:
        sel = (embedding_selection or {}).get(m['set'])
        if sel is None:
            raise ValueError(f"no frozen embedding rank and ridge for {m['set']}")
        fit_folds = folds if fold_only is None and not fold_fits_in else [k for k in folds if fold_only and k in fold_only]
        w, d, u, info, extra = fit_embedding(t, cfg, shared, fixed=(sel['rank'], sel['ridge']), folds=fit_folds,
                                             reload=lambda: Tables(tables_path))
        if fold_only is not None:
            meta = save_fold_fits(fold_fits_out, m['tables_sha256'], sel, w, extra['embedding_v'],
                                  extra['embedding_w_base'], extra['fold_fits'])
            out = {'protocol': PROTOCOL, 'phase': phase, 'set': m['set'], 'split': 'fold refits only',
                   'fold_only': sorted(int(k) for k in fold_only), 'folds_refitted': meta['folds'],
                   'tables_sha256': m['tables_sha256'], 'fit': info, 'fold_info': meta['info']}
            Path(fold_fits_out).with_suffix('.json').write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
            return out
        if fold_fits_in:
            extra['fold_fits'], full = load_fold_fits(fold_fits_in, m['tables_sha256'], sel, folds)
            isolation['split'] = {'fold_fit_files': [n for n, _ in full],
                                  'full_fit_max_abs_difference': full_fit_difference(full, w, extra['embedding_v'],
                                                                                     extra['embedding_w_base'])}
        t = extra.pop('tables')
        dh, hold, ci = extra['hold_design']
        for k in folds:
            ff = extra['fold_fits'][k]
            rows = t.production & (t.isolation == k)
            uk = np.zeros(len(t.z['cand_card']))
            uk[ci] = dh.score(ff['w'], ff['v']) + dh.strong_scoring_correction(ff['w'])
            cand = np.repeat(rows, t.sizes)
            u[cand] = uk[cand]
            isolation['rows_by_fold'][str(k)] = int(rows.sum())
            isolation['folds'][str(k)] = {x: ff['info'][x] for x in ('converged', 'objective', 'iterations', 'gradient_inf')
                                          if x in ff['info']}
            params.update({f'fold{k}_w': ff['w'], f'fold{k}_v': ff['v'], f'fold{k}_w_base': ff['w_base']})
        params.update({'w': w, 'embedding_v': extra['embedding_v'], 'embedding_w_base': extra['embedding_w_base']})
        emb_info = {x: extra[x] for x in ('rank', 'ridge', 'module_sha256', 'half_life_days', 'weight_mode')}
        del extra, d, dh
    else:
        if fold_only is not None or fold_fits_in:
            raise ValueError('split fold refits are implemented for the embedding recipe only')
        d = Design(t, cfg, shared)
        w, info = d.fit()
        if not info['converged']:
            raise RuntimeError('shadow fit did not converge')
        u = d.score_weights(w)
        del d
        for k in folds:
            rows = t.production & (t.isolation == k)
            uk, info_k, par = fold_fit_utilities(t, cfg, k, rows, shared, warm=w)
            cand = np.repeat(rows, t.sizes)
            u[cand] = uk[cand]
            isolation['rows_by_fold'][str(k)] = int(rows.sum())
            isolation['folds'][str(k)] = {x: info_k[x] for x in ('converged', 'objective', 'iterations') if x in info_k}
            params[f'fold{k}_w'] = par['w']
        params['w'] = w
        emb_info = None
    output.mkdir(parents=True, exist_ok=True)
    export_probabilities(t, u, output / 'shadow-probabilities-J.npz', t.production)
    np.savez_compressed(output / 'shadow-parameters.npz', cards=t.cards, **params)
    out = {'protocol': PROTOCOL, 'phase': phase, 'validation_opened': phase == 'shipped',
           'validation_in_training': phase == 'shipped', 'set': m['set'],
           'evidence_class': m['provenance']['evidence_class'], 'tables_sha256': m['tables_sha256'],
           'config': asdict(cfg), 'fit': info, 'scope': scope,
           'frozen_temperature_exponents': {'J': exponents['J'][scope]},
           'rows': {'train': int(t.train.sum()), 'production_shadow': int(t.production.sum())},
           'production_isolation': isolation, 'embedding': emb_info}
    (output / 'shadow.json').write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--tables', type=Path)
    p.add_argument('--configs', type=Path)
    p.add_argument('--output', type=Path)
    p.add_argument('--final', type=Path, help='frozen configuration (POOL-AWARE-V7-JOINT-CONFIG.json); runs the validation read')
    p.add_argument('--shared-prior', type=Path, help='cross-format shared structural estimate (aggregate --shared-prior)')
    p.add_argument('--shadow', type=Path, help='configuration; isolated production shadow on shadow-phase tables')
    p.add_argument('--report-only', type=Path, help='frozen configuration; the read\'s report-only J2-s1 comparison')
    p.add_argument('--fold-only', help='with --shadow: refit only these training folds (comma-separated), save them and stop')
    p.add_argument('--fold-fits-out', type=Path, help='with --fold-only: where the fold refits are saved (parameters only)')
    p.add_argument('--fold-fits-in', type=Path, nargs='+', default=(), help='with --shadow: score with these saved fold refits')
    a = p.parse_args()
    if a.self_test:
        self_test()
        return
    if a.shadow:
        c = json.loads(a.shadow.read_text())
        fold_only = None if a.fold_only is None else sorted({int(x) for x in a.fold_only.split(',') if x.strip()})
        shadow_final(a.tables, Config(**c['recipe']), c['temperature_exponents'], a.output,
                     c.get('shared_prior', {}).get('struct'), c.get('embedding_selection'),
                     fold_only=fold_only, fold_fits_out=a.fold_fits_out, fold_fits_in=a.fold_fits_in)
        return
    if a.final:
        frozen = json.loads(a.final.read_text())
        if frozen.get('status') != 'frozen':
            raise SystemExit('configuration is not frozen')
        final(a.tables, Config(**frozen['recipe']), frozen['temperature_exponents'], a.output,
              frozen.get('shared_prior', {}).get('struct'), frozen.get('embedding_selection'))
        return
    if a.report_only:
        frozen = json.loads(a.report_only.read_text())
        if frozen.get('status') != 'frozen':
            raise SystemExit('configuration is not frozen')
        report_only_fit(a.tables, frozen['report_only_comparison'], a.output, frozen.get('shared_prior', {}).get('struct'))
        return
    configs = [Config(**c) for c in json.loads(a.configs.read_text())]
    shared = json.loads(a.shared_prior.read_text())['struct'] if a.shared_prior else None
    develop(a.tables, configs, a.output, shared)


if __name__ == '__main__':
    main()
