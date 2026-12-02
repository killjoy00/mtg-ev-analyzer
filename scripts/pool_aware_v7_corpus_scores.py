#!/usr/bin/env python3
"""Issue #1863, v7 corpus step 1: per-puzzle J scores for the v7 corpus build.

Turns one format's fold-isolated J shadow export (`shadow-probabilities-J.npz`
from `pool_aware_v7_joint_model.py --shadow`) and the private ordinal map
(`pool_aware_v7_joint_production.write_private`) into one private record per
stored puzzle. Every stored puzzle is scored by a fit that never saw its
source draft. Nothing here touches production or the validation window.

Each record keeps the stored candidate order and carries:
- `probability`: J's tempered probabilities (frozen exponent for the scope),
  six decimals, the precision production serializes. These are what the v7
  corpus stores as each candidate's `model_probability`;
- `grades`: Map B grades computed exactly as the server's v4 scoring rule will
  compute them from those stored values (option A: the rule changes, the
  stored values stay probabilities): trophy 100, otherwise
  Math.round(95 x min(1, p / leader)^(1/tau));
- `findability` (stored trophy probability) and `expected` (expected grade
  under the stored probabilities).

Checks: candidate names, their order and the trophy match the stored payload; the stored
probabilities are valid and still sum to one within rounding. The server's
JavaScript rule must reproduce `grades` from these records exactly
(`v7-corpus-grade-parity.mjs`; pow() can differ in the last bit).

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
    """JavaScript Math.round for x >= 0 (ties up; 0.49999999999999994 rounds down, unlike floor(x + .5))."""
    r = math.floor(x)
    return r + 1 if x - r >= .5 else r


def temper(p, a):
    lp = np.log(np.maximum(np.asarray(p, dtype=float), 1e-300)) * a
    lp -= lp.max()
    q = np.exp(lp)
    return q / q.sum()


def map_b(q, t, tau):
    """The server's v4 rule (draft-run.mjs mapBAward) on stored values."""
    lead = float(max(q))
    return [100 if i == t else jsround(95 * min(1., float(x) / lead) ** (1 / tau)) for i, x in enumerate(q)]


def rounded(v):
    return [round(float(x), PRECISION) for x in v]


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
        q = rounded(temper(p, a))
        if abs(sum(q) - 1) > 1e-4 or max(q) <= 0:
            raise ValueError('stored probabilities invalid after rounding')
        grades = map_b(q, t, tau)
        counts['scored'] += 1
        counts['trophy_is_leader'] += q[t] == max(q)
        counts[f"mode_{meta['mode']}"] += 1
        records[pid] = {
            'puzzle_id': pid, 'parent_corpus_version': meta['corpus_version'], 'mode': meta['mode'],
            'pick': meta['pick'], 'names': names, 'trophy_index': t,
            'probability': q, 'grades': grades,
            'findability': q[t], 'expected': round(float(np.dot(q, grades)) / sum(q), 4),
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
    if fit.get('set') != a.set or fit.get('phase') not in ('shadow', 'shipped') or fit['config']['name'] != c['recipe']['name']:
        raise ValueError('shadow fit identity mismatch')
    scope = fit['scope']
    exponent = float(c['temperature_exponents']['J'][scope])
    tau = float(c['map_b']['tau_powered_cube' if a.set == CUBE else 'tau_regular'])
    records, counts = score(a.set, a.joint / 'shadow-probabilities-J.npz', a.private_map, scope, exponent, tau)
    write_private(a.private_output, records)
    summary = {'format_version': FORMAT_VERSION, 'set': a.set, 'scope': scope, 'recipe': c['recipe']['name'],
               'temperature_exponent': exponent, 'tau': tau, 'fit_phase': fit['phase'],
               'fold_isolation': fit.get('production_isolation'), 'counts': dict(counts),
               'records_sha256': digest(records), 'private': 'puzzle-level records are sealed; never uploaded in clear'}
    a.summary.parent.mkdir(parents=True, exist_ok=True)
    a.summary.write_text(json.dumps(summary, indent=2, sort_keys=True) + '\n')
    print(json.dumps({'set': a.set, **{k: counts[k] for k in ('stored', 'scored', 'unscored')}}),
          flush=True)


def self_test():
    import tempfile
    rng = np.random.default_rng(7)
    tau, a = 1.6366536582849087, 1.05
    # grades follow the stored six-decimal values, as the server will
    for _ in range(2000):
        k = int(rng.integers(4, 15))
        q = rounded(temper(rng.dirichlet(np.ones(k) * .3), a))
        t = int(rng.integers(k))
        g = map_b(q, t, tau)
        lead = max(q)
        assert g[t] == 100 and all(0 <= x <= 95 for i, x in enumerate(g) if i != t)
        assert all(g[i] == 95 for i in range(k) if i != t and q[i] == lead)
    assert jsround(0.49999999999999994) == 0 and jsround(.5) == 1 and jsround(94.5) == 95 and jsround(2.4999) == 2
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
        assert r['findability'] == round(float(temper(probs[0], a)[1]), 6)
        assert r['grades'] == map_b(r['probability'], 1, tau)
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
    a = p.parse_args()
    if a.self_test:
        self_test()
    else:
        run(a)


if __name__ == '__main__':
    main()
