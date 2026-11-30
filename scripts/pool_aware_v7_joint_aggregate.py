#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: pooled development comparison across formats.

Reads per-format development outputs (development.json + draft-losses.npz),
fits ONE pooled temperature exponent per arm and scope on the development
holdout (protocol: temperature fairness), and reports pooled strong-player
log loss and top-1 with a stratified whole-draft bootstrap (400 draws) of
arm-minus-reference differences. Scopes: Strict and Legacy pooled regular
formats (excluding the selectable-only sets and Powered Cube), plus Cube.
Development evidence only; never opens validation.
"""
import argparse
import json
from pathlib import Path

import numpy as np

SELECTABLE = {'hbg', 'pio', 'sir'}
CUBE = 'powered-cube'
DRAWS = 400
SEED = 20261129


def load(folder):
    formats = {}
    for path in sorted(Path(folder).rglob('development.json')):
        r = json.loads(path.read_text())
        if r.get('validation_opened') is not False:
            raise ValueError('validation must not be opened in development')
        z = np.load(path.parent / 'draft-losses.npz', allow_pickle=False)
        arms = sorted({k.split('__')[0] for k in z.files})
        if r['set'] in formats:
            raise ValueError('duplicate format ' + r['set'])
        formats[r['set']] = (r, {a: {p: z[f'{a}__{p}'] for p in ('ids', 'loss', 'n', 'hits')} for a in arms})
    return formats


def scopes(formats):
    regular = {s for s in formats if s not in SELECTABLE and s != CUBE}
    strict = {s for s in regular if formats[s][0]['evidence_class'] == 'strict_game_time'}
    out = {'strict': sorted(strict), 'legacy': sorted(regular - strict), 'regular': sorted(regular)}
    if CUBE in formats:
        out['powered-cube'] = [CUBE]
    return out


def pooled(formats, sets, arm, grid):
    loss = sum(formats[s][1][arm]['loss'].sum(axis=0) for s in sets)
    n = sum(formats[s][1][arm]['n'].sum() for s in sets)
    hits = sum(formats[s][1][arm]['hits'].sum() for s in sets)
    j = int(np.argmin(loss))
    return {'decisions': int(n), 'log_loss_raw': float(loss[list(grid).index(1.)] / n),
            'temperature_exponent': float(grid[j]), 'log_loss_tempered': float(loss[j] / n),
            'top1': float(hits / n)}, j


def bootstrap(formats, sets, arm, ref, ja, jr, rng):
    """Stratified by format; whole holdout drafts resampled; paired arms."""
    draws = np.zeros((DRAWS, 4))
    for s in sets:
        A, R = formats[s][1][arm], formats[s][1][ref]
        if not np.array_equal(A['ids'], R['ids']) or not np.array_equal(A['n'], R['n']):
            raise ValueError('unpaired holdout drafts ' + s)
        k = len(A['ids'])
        idx = rng.integers(0, k, size=(DRAWS, k))
        draws[:, 0] += A['loss'][idx, ja].sum(axis=1)
        draws[:, 1] += R['loss'][idx, jr].sum(axis=1)
        draws[:, 2] += (A['hits'] - R['hits'])[idx].sum(axis=1)
        draws[:, 3] += A['n'][idx].sum(axis=1)
    d_loss = (draws[:, 0] - draws[:, 1]) / draws[:, 3]
    d_top = draws[:, 2] / draws[:, 3]
    q = lambda v: [float(np.quantile(v, .025)), float(np.quantile(v, .975))]
    return {'log_loss_delta_ci95': q(d_loss), 'top1_delta_ci95': q(d_top)}


def aggregate(folder, output, reference='v6'):
    formats = load(folder)
    grids = {tuple(r['grid']) for r, _ in formats.values()}
    if len(grids) != 1:
        raise ValueError('inconsistent temperature grids')
    grid = np.array(next(iter(grids)))
    arms = sorted(set.intersection(*(set(a) for _, a in formats.values())))
    sc = scopes(formats)
    rng = np.random.default_rng(SEED)
    report = {'protocol': 'v7-joint-v1', 'phase': 'development', 'validation_opened': False,
              'formats': sorted(formats), 'scopes': sc, 'reference': reference, 'arms': {}}
    for scope, sets in sc.items():
        if not sets:
            continue
        ref, jr = pooled(formats, sets, reference, grid)
        for arm in arms:
            m, ja = pooled(formats, sets, arm, grid)
            m['vs_' + reference] = bootstrap(formats, sets, arm, reference, ja, jr, rng) if arm != reference else None
            m['delta_tempered'] = m['log_loss_tempered'] - ref['log_loss_tempered']
            report['arms'].setdefault(arm, {})[scope] = m
    report['per_format'] = {s: {a: {'decisions': int(v['n'].sum()),
                                    'log_loss_raw': float(v['loss'][:, list(grid).index(1.)].sum() / v['n'].sum()),
                                    'top1': float(v['hits'].sum() / v['n'].sum())}
                                for a, v in d.items()} for s, (_, d) in formats.items()}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    lines = ['| arm | scope | decisions | raw | tempered (a) | top-1 | delta vs ' + reference + ' (95% CI) |', '|---|---|---|---|---|---|---|']
    for arm in sorted(report['arms'], key=lambda a: report['arms'][a].get('regular', {}).get('log_loss_tempered', 9)):
        for scope, m in report['arms'][arm].items():
            ci = m['vs_' + reference]
            lines.append(f"| {arm} | {scope} | {m['decisions']} | {m['log_loss_raw']:.4f} | {m['log_loss_tempered']:.4f} ({m['temperature_exponent']:.2f}) "
                         f"| {m['top1']:.3f} | {m['delta_tempered']:+.4f}" + (f" [{ci['log_loss_delta_ci95'][0]:+.4f}, {ci['log_loss_delta_ci95'][1]:+.4f}]" if ci else '') + ' |')
    Path(output).with_suffix('.md').write_text('\n'.join(lines) + '\n')
    print('\n'.join(lines))
    return report


def shared_prior(folder, arm, output):
    """Cross-format shared structural estimate (pass 2 prior mean).

    Training-decision-weighted mean of `arm`'s structural coefficients over
    every non-Cube format (training rows only: development fits never see
    their holdout). Powered Cube is shrunk toward the same regular estimate.
    """
    formats = load(folder)
    num, den, used = {}, 0., []
    for s, (r, _) in sorted(formats.items()):
        if s == CUBE or arm not in r['arms']:
            continue
        wgt = float(r['rows']['train_strong'])
        for k, v in r['arms'][arm]['struct'].items():
            num[k] = num.get(k, 0.) + wgt * v
        den += wgt
        used.append(s)
    if len(used) < 2:
        raise ValueError('shared prior needs at least two formats')
    out = {'protocol': 'v7-joint-v1', 'arm': arm, 'formats': used, 'weight': 'training strong decisions',
           'validation_opened': False, 'struct': {k: v / den for k, v in num.items()}}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--reference', default='v6')
    p.add_argument('--shared-prior-arm', help='write the cross-format shared structural estimate of this arm instead')
    a = p.parse_args()
    if a.shared_prior_arm:
        shared_prior(a.input, a.shared_prior_arm, a.output)
        return
    aggregate(a.input, a.output, a.reference)


if __name__ == '__main__':
    main()
