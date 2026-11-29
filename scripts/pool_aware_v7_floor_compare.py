#!/usr/bin/env python3
"""Issue #1863: development-proxy comparison of serving-floor rules for v7.

Compares the v6 implied-trophy-score floor (round(95 * trophy / leader) on
v6 support) with a findability floor on the joint model J (probability that a
strong drafter takes the trophy pick, after the pooled holdout temperature).
Strong-player holdout decisions stand in for trophy picks; this is a proxy for
served inventory, not player evidence. Reads `holdout-probabilities-<arm>.npz`
exports from a development run. Never opens validation; no production access.
"""
import argparse
import json
from pathlib import Path

import numpy as np


def rows(path, exponent, tau):
    z = np.load(path, allow_pickle=False)
    o = z['cand_offsets']
    st = o[:-1]
    rid = np.repeat(np.arange(len(st)), np.diff(o))
    p = np.power(z['probability'], exponent)
    p = p / np.add.reduceat(p, st)[rid]
    v = z['v6_probability']
    ch = st + z['chosen']
    strong = z['cohort'] == 0
    v6_implied = np.round(95 * v[ch] / np.maximum.reduceat(v, st))
    findability = p[ch]
    j_implied = 95 * (p[ch] / np.maximum.reduceat(p, st)) ** (1 / tau)
    top = np.array([not (p[a:b] > p[a + c]).any() for a, b, c in zip(st, o[1:], z['chosen'])])
    return {k: x[strong] for k, x in (('v6_implied', v6_implied), ('findability', findability),
                                      ('j_implied', j_implied), ('j_top', top),
                                      ('pack_size', np.diff(o)))}


def compare(paths, exponent, tau, v6_floor=40, current=20):
    d = {}
    for p in paths:
        for k, v in rows(p, exponent, tau).items():
            d.setdefault(k, []).append(v)
    d = {k: np.concatenate(v) for k, v in d.items()}
    eligible = d['v6_implied'] >= current
    v6_remove = eligible & (d['v6_implied'] < v6_floor)
    share = v6_remove.sum() / eligible.sum()
    threshold = float(np.quantile(d['findability'][eligible], share))
    f_remove = eligible & (d['findability'] < threshold)

    def describe(mask):
        return {'decisions': int(mask.sum()), 'v6_implied': float(d['v6_implied'][mask].mean()),
                'findability': float(d['findability'][mask].mean()),
                'j_map_b_implied': float(d['j_implied'][mask].mean()),
                'answer_is_j_top_pick': float(d['j_top'][mask].mean())}
    return {'strong_decisions': int(len(eligible)), 'eligible_under_current_floor': int(eligible.sum()),
            'v6_floor': v6_floor, 'removed_share': float(share), 'matched_findability_threshold': threshold,
            'groups': {'both': describe(v6_remove & f_remove), 'only_v6_floor': describe(v6_remove & ~f_remove),
                       'only_findability': describe(f_remove & ~v6_remove),
                       'kept_by_both': describe(eligible & ~v6_remove & ~f_remove)},
            'findability_removal_share': {str(t): float((eligible & (d['findability'] < t)).sum() / eligible.sum())
                                          for t in (.05, .10, .12, .15, .20)}}


def main():
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument('probabilities', nargs='+', type=Path)
    a.add_argument('--temperature-exponent', type=float, default=1.10)
    a.add_argument('--tau', type=float, default=1.575, help='Map B exponent for the J implied score')
    a.add_argument('--output', type=Path)
    x = a.parse_args()
    r = compare(x.probabilities, x.temperature_exponent, x.tau)
    r.update({'inputs': [str(p) for p in x.probabilities], 'temperature_exponent': x.temperature_exponent,
              'tau': x.tau, 'evidence': 'development proxy (strong 17Lands decisions), not served puzzles'})
    text = json.dumps(r, indent=2, sort_keys=True)
    if x.output:
        x.output.write_text(text + '\n')
    print(text)


if __name__ == '__main__':
    main()
