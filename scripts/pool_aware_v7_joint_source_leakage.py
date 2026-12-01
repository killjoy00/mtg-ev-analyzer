#!/usr/bin/env python3
"""Issue #1863: how much does a draft's own presence in J's training flatter J on it?

Production v6 scores each stored puzzle with a model that excludes the
puzzle's source draft (five-fold isolation by draft ID). J's final fit has no
such isolation, so a stored puzzle whose source draft is a training draft is
scored in-sample. This measures the size of that effect on development tables
(no production access, validation never opened):

  fold k of the strong training drafts (build_replays.stable_fold, 5 folds) is
  removed from J's fit; those drafts' rows are scored by the fit without them
  and by the ordinary full-training fit. The paired difference on the same rows
  is the in-sample advantage: log loss, the probability of the chosen card
  (findability of the trophy pick), and top-1.

Row features are already fold-isolated in the tables (v6 components for
strong training rows come from the model excluding their fold), so only J's
own parameters differ between the two fits. Aggregates only.
"""
from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path

import numpy as np

import build_replays as br
import pool_aware_v7_joint_model as j

FOLDS = 5


def leakage(tables, configs, arm, fold, output):
    cfg = next(j.Config(**c) for c in json.loads(Path(configs).read_text()) if c['name'] == arm)
    if cfg.embedding:
        raise ValueError('use a non-embedding arm here (the embedding procedure has its own inner split)')
    t = j.Tables(tables)
    if t.validation.any() or t.production.any() or t.traditional.any():
        raise ValueError('development tables only')
    names = t.z['drafts']
    draft_fold = np.array([br.stable_fold(str(d), FOLDS) for d in names])
    row_fold = draft_fold[t.z['row_draft']]
    assert np.array_equal(np.where(t.train, row_fold, -1), j.training_fold(t))
    held = t.train & t.strong & (row_fold == fold)
    if not held.any():
        raise ValueError('empty fold')
    full = j.Design(t, cfg)
    w_full, info_full = full.fit()
    u_full = full.score_weights(w_full)
    del full
    # The final read's own fold-isolation path (fold_fit_utilities) scores the
    # fold's rows; a separate refit checks that path excludes the right drafts.
    u_out, info_out, _ = j.fold_fit_utilities(t, cfg, fold, held, warm=w_full)
    t_out = copy.copy(t)
    t_out.train = t.train & ~(row_fold == fold)      # remove the fold's drafts (strong and ordinary rows)
    chk = j.Design(t_out, cfg)
    w_chk, info_chk = chk.fit(w_full)
    u_chk = chk.score_weights(w_chk)
    del chk
    cand = np.repeat(held, t.sizes)
    path_gap = float(np.abs(j.log_prob_chosen(t, u_out)[held] - j.log_prob_chosen(t, u_chk)[held]).max())
    if not info_chk['converged'] or path_gap > 1e-6:
        raise RuntimeError(f'fold-isolation path disagrees with a direct refit ({path_gap})')
    u_out = np.where(cand, u_out, u_chk)              # holdout reference rows from the direct refit
    if not (info_full['converged'] and info_out['converged']):
        raise RuntimeError('fit did not converge')
    lp_in, lp_out = j.log_prob_chosen(t, u_full), j.log_prob_chosen(t, u_out)
    a = float(lp_in[held].mean() - lp_out[held].mean())
    p_in, p_out = np.exp(lp_in[held]), np.exp(lp_out[held])
    t1_in, t1_out = j.top1(t, u_full, held), j.top1(t, u_out, held)
    hold = (~t.train) & t.strong
    r_path_gap = path_gap
    r = {'set': json.loads(Path(str(tables)[:-4] + '.json').read_text())['set'], 'arm': arm, 'fold': fold,
         'validation_opened': False, 'fold_path_max_gap': r_path_gap, 'held_rows': int(held.sum()),
         'held_drafts': int(np.unique(t.z['row_draft'][held]).size),
         'training_strong_drafts': int(np.unique(t.z['row_draft'][t.train & t.strong]).size),
         'log_loss_in_sample': float(-lp_in[held].mean()), 'log_loss_out_of_sample': float(-lp_out[held].mean()),
         'in_sample_log_loss_advantage': a,
         'mean_chosen_probability_in': float(p_in.mean()), 'mean_chosen_probability_out': float(p_out.mean()),
         'mean_abs_chosen_probability_change': float(np.abs(p_in - p_out).mean()),
         'p95_abs_chosen_probability_change': float(np.quantile(np.abs(p_in - p_out), .95)),
         'max_abs_chosen_probability_change': float(np.abs(p_in - p_out).max()),
         'findability_floor_crossings': int(((p_in >= .12) != (p_out >= .12)).sum()),
         'top1_in': float(t1_in.mean()), 'top1_out': float(t1_out.mean()),
         'reference_holdout_log_loss_change': float(-(j.log_prob_chosen(t, u_out)[hold].mean()
                                                      - j.log_prob_chosen(t, u_full)[hold].mean()))}
    # The fold-out fit also has 20% less data; its cost on the common holdout is
    # the data-size penalty. Net in-sample advantage = advantage - penalty.
    r['net_in_sample_log_loss_advantage'] = a - r['reference_holdout_log_loss_change']
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(r, indent=2, sort_keys=True) + '\n')
    print(json.dumps(r), flush=True)
    return r


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--tables', type=Path, required=True)
    p.add_argument('--configs', type=Path, default=Path('research/v7-joint-dev-round5b-drift-controls.json'))
    p.add_argument('--arm', default='J2-s1')
    p.add_argument('--fold', type=int, default=0)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    leakage(a.tables, a.configs, a.arm, a.fold, a.output)


if __name__ == '__main__':
    main()
