#!/usr/bin/env python3
"""Issue #1863, v7 corpus step 1: per-puzzle J scores for the v7 corpus build.

Turns one format's fold-isolated J shadow export (`shadow-probabilities-J.npz`
from `pool_aware_v7_joint_model.py --shadow`) and the private ordinal map
(`pool_aware_v7_joint_production.write_private`) into one private record per
stored puzzle. Every stored puzzle is scored by a fit that never saw its
source draft. Nothing here touches production or the validation window.

Each record keeps the stored candidate order and carries:
- `probability`: J's tempered probabilities (frozen exponent for the scope),
  six decimals, the precision production serializes;
- `grade_support`: the same values raised to 1/tau and renormalised, so the
  existing grade rule 95 x support/leader yields the Map B grades (option B in
  the release plan); also six decimals;
- `grades`: Map B grades from the unrounded probabilities (trophy = 100);
- `findability` (tempered trophy probability) and `expected` (expected grade).

Checks: candidate ids, names and trophy match the stored payload; grades from
the six-decimal `grade_support` under the existing rule must equal the Map B
grades. Six-decimal rounding alone breaks that for about 0.07% of puzzles;
those values are nudged by at most 5e-6 (counted), and any grade that still
differs fails the build unless explicitly allowed.

The output is private: it names puzzles. It is written mode 0600 to a local
path and must only leave the job sealed (`v7-corpus-scores-seal.mjs`). The
summary written next to it is aggregates only.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path

import numpy as np

CUBE = 'powered-cube'
PRECISION = 6
FORMAT_VERSION = 'v7-corpus-scores-1'


def jsround(x):
    return math.floor(x + .5)


def temper(p, a):
    lp = np.log(np.maximum(np.asarray(p, dtype=float), 1e-300)) * a
    lp -= lp.max()
    q = np.exp(lp)
    return q / q.sum()


def map_b(q, t, tau):
    lead = float(q.max())
    return [100 if i == t else jsround(95 * (float(x) / lead) ** (1 / tau)) for i, x in enumerate(q)]


def grade_support(q, tau):
    s = np.asarray(q, dtype=float) ** (1 / tau)
    return s / s.sum()


def existing_rule(support, t):
    """Production's grade rule on stored supports (95 x support / leader, trophy 100)."""
    top = max(support)
    return [100 if i == t else jsround(95 * v / top) for i, v in enumerate(support)]


def rounded(v):
    return [round(float(x), PRECISION) for x in v]


def repaired_support(q, t, tau, grades):
    """Six-decimal grade_support whose existing-rule grades equal `grades`.

    Rounding to six decimals moves about 0.07% of puzzles by one point on one
    card (simulated). Each such non-leader value is nudged by the smallest
    multiple of 1e-6 (at most 5) that restores its grade; the leader is never
    moved, so no other card's grade changes. Returns (support, nudged).
    """
    s = rounded(grade_support(q, tau))
    lead = max(range(len(s)), key=lambda i: s[i])
    nudged = 0
    for i, g in enumerate(existing_rule(s, t)):
        if g == grades[i]:
            continue
        if i == lead:
            raise ValueError('leader grade changed by rounding')
        for k in (1, -1, 2, -2, 3, -3, 4, -4, 5, -5):
            v = round(s[i] + k * 10 ** -PRECISION, PRECISION)
            if 0 <= v < s[lead] and jsround(95 * v / s[lead]) == grades[i]:
                s[i] = v
                nudged += 1
                break
        else:
            raise ValueError('grade cannot be restored at six decimals')
    return s, nudged


def score(sid, export_path, private_path, scope, a, tau):
    private = json.loads(Path(private_path).read_text())
    with np.load(export_path, allow_pickle=False) as npz:
        z = {k: npz[k] for k in npz.files}
    keep = np.flatnonzero(z['phase'] == 3)
    off, cards, prob, drafts, picks, chosen = (z['cand_offsets'], z['card'], z['probability'], z['draft'],
                                               z['pick'], z['chosen'])
    counts = Counter()
    records = {}
    for row in keep:
        d = str(drafts[row])
        if not d.startswith('puzzle:'):
            raise ValueError('shadow row identity')
        o = int(d.split(':', 1)[1])
        meta = private[o]
        if meta['ordinal'] != o or meta['pick'] != int(picks[row]):
            raise ValueError('private map misaligned')
        pid = meta['puzzle_id']
        if pid in records:
            raise ValueError('puzzle scored twice')
        names = [str(x) for x in cards[off[row]:off[row + 1]]]
        t = int(chosen[row])
        if names != meta['names'] or names[t] != meta['trophy']:
            raise ValueError('export does not match the stored payload')
        p = prob[off[row]:off[row + 1]]
        if not np.all(np.isfinite(p)) or np.any(p < 0) or abs(float(p.sum()) - 1) > 1e-6:
            raise ValueError('invalid J probabilities')
        q = temper(p, a)
        grades = map_b(q, t, tau)
        s, nudged = repaired_support(q, t, tau, grades)
        counts['nudged_candidates'] += nudged
        served = existing_rule(s, t)
        mismatch = sum(x != y for x, y in zip(served, grades))
        counts['scored'] += 1
        counts['grade_mismatch_puzzles'] += mismatch > 0
        counts['grade_mismatch_candidates'] += mismatch
        counts['grade_mismatch_max_points'] = max(counts['grade_mismatch_max_points'],
                                                  max(abs(x - y) for x, y in zip(served, grades)))
        counts[f"mode_{meta['mode']}"] += 1
        records[pid] = {
            'puzzle_id': pid, 'parent_corpus_version': meta['corpus_version'], 'mode': meta['mode'],
            'pick': meta['pick'], 'names': names, 'trophy_index': t,
            'probability': rounded(q), 'grade_support': s, 'grades': grades,
            'findability': round(float(q[t]), PRECISION), 'expected': round(float(np.dot(q, grades)), 4),
            'candidates': len(names),
        }
    unscored = [m for m in private if m['puzzle_id'] not in records]
    counts['stored'] = len(private)
    counts['unscored'] = len(unscored)
    counts['unscored_with_support'] = sum(1 for m in unscored if sum(m['support']) > 0)
    return records, counts


def digest(records):
    h = hashlib.sha256()
    for pid in sorted(records):
        h.update(json.dumps(records[pid], sort_keys=True, separators=(',', ':')).encode())
    return h.hexdigest()


def write_private(path, records):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as h:
        for pid in sorted(records):
            h.write(json.dumps(records[pid], sort_keys=True, separators=(',', ':')) + '\n')


def run(a):
    c = json.loads(Path(a.config).read_text())
    fit = json.loads((a.joint / 'shadow.json').read_text())
    if fit.get('set') != a.set or fit.get('phase') != 'shadow' or fit['config']['name'] != c['recipe']['name']:
        raise ValueError('shadow fit identity mismatch')
    scope = fit['scope']
    exponent = float(c['temperature_exponents']['J'][scope])
    tau = float(c['map_b']['tau_powered_cube' if a.set == CUBE else 'tau_regular'])
    records, counts = score(a.set, a.joint / 'shadow-probabilities-J.npz', a.private_map, scope, exponent, tau)
    if counts['grade_mismatch_puzzles'] and not a.allow_grade_mismatch:
        raise ValueError(f"six-decimal grade_support changes {counts['grade_mismatch_candidates']} grades")
    write_private(a.private_output, records)
    summary = {'format_version': FORMAT_VERSION, 'set': a.set, 'scope': scope, 'recipe': c['recipe']['name'],
               'temperature_exponent': exponent, 'tau': tau, 'fit_phase': fit['phase'],
               'fold_isolation': fit.get('production_isolation'), 'counts': dict(counts),
               'records_sha256': digest(records), 'private': 'puzzle-level records are sealed; never uploaded in clear'}
    a.summary.parent.mkdir(parents=True, exist_ok=True)
    a.summary.write_text(json.dumps(summary, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': a.set, **{k: counts[k] for k in ('stored', 'scored', 'unscored', 'grade_mismatch_puzzles')}}),
          flush=True)


def self_test():
    import tempfile
    rng = np.random.default_rng(7)
    tau, a = 1.6366536582849087, 1.05
    # option B reproduces Map B under the existing rule, before rounding, exactly
    for _ in range(2000):
        k = int(rng.integers(4, 15))
        q = temper(rng.dirichlet(np.ones(k) * .3), a)
        t = int(rng.integers(k))
        g = map_b(q, t, tau)
        s = grade_support(q, tau)
        assert existing_rule(list(s), t) == g or any(
            abs(95 * (x / q.max()) ** (1 / tau) % 1 - .5) < 1e-9 for x in q)
        r, _ = repaired_support(q, t, tau, g)
        assert existing_rule(r, t) == g
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        names = [['a', 'b', 'c', 'd'], ['x', 'y', 'z', 'w', 'v']]
        probs = [np.array([.5, .3, .15, .05]), np.array([.1, .6, .1, .1, .1])]
        off = np.cumsum([0] + [len(n) for n in names])
        np.savez(d / 'e.npz', phase=np.array([3, 3, 1]), cand_offsets=np.append(off, off[-1]),
                 card=np.array(sum(names, [])), probability=np.concatenate(probs + [np.array([])]),
                 draft=np.array(['puzzle:0', 'puzzle:1', 'train:9']), pick=np.array([1, 2, 1]),
                 chosen=np.array([1, 1, 0]))
        private = [{'ordinal': 0, 'puzzle_id': 'p0', 'corpus_version': 'v10', 'mode': 'PremierDraft', 'pick': 1,
                    'names': names[0], 'trophy': 'b', 'support': [.4, .3, .2, .1]},
                   {'ordinal': 1, 'puzzle_id': 'p1', 'corpus_version': 'v10', 'mode': 'TradDraft', 'pick': 2,
                    'names': names[1], 'trophy': 'y', 'support': [.2] * 5},
                   {'ordinal': 2, 'puzzle_id': 'p2', 'corpus_version': 'v10', 'mode': 'PremierDraft', 'pick': 9,
                    'names': ['m'], 'trophy': 'm', 'support': [1.]}]
        (d / 'm.json').write_text(json.dumps(private))
        records, counts = score('ktk', d / 'e.npz', d / 'm.json', 'strict', a, tau)
        assert set(records) == {'p0', 'p1'} and counts['unscored'] == 1 and counts['unscored_with_support'] == 1
        r = records['p0']
        assert r['grades'][1] == 100 and r['trophy_index'] == 1 and abs(sum(r['probability']) - 1) < 1e-5
        assert existing_rule(r['grade_support'], 1) == r['grades']
        assert r['findability'] == round(float(temper(probs[0], a)[1]), 6)
        write_private(d / 'out.jsonl', records)
        assert oct((d / 'out.jsonl').stat().st_mode & 0o777) == '0o600'
        bad = [dict(private[0], names=['a', 'b', 'c', 'e'])] + private[1:]
        (d / 'bad.json').write_text(json.dumps(bad))
        try:
            score('ktk', d / 'e.npz', d / 'bad.json', 'strict', a, tau)
            raise AssertionError('payload mismatch accepted')
        except ValueError:
            pass
    print('self-test ok')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--set')
    p.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    p.add_argument('--joint', type=Path, help='folder with shadow.json and shadow-probabilities-J.npz')
    p.add_argument('--private-map', type=Path)
    p.add_argument('--private-output', type=Path)
    p.add_argument('--summary', type=Path)
    p.add_argument('--allow-grade-mismatch', action='store_true')
    a = p.parse_args()
    if a.self_test:
        self_test()
    else:
        run(a)


if __name__ == '__main__':
    main()
