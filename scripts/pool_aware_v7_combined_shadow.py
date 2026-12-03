#!/usr/bin/env python3
"""Issue #1863: read-only production shadow for one combined v7 package arm.

Reuses the reviewed shadow's audit unchanged (read-only repeatable-read
transactions, exact production membership, parity checks, floor/band/leader
accounting) and replaces only its scorer with the combined arm: stored v6
support x calibration (regular formats) x clipped skill correction. Never
writes, never scores players.
"""
import argparse
import json
import math
from pathlib import Path

import psycopg

import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2
import pool_aware_skill_context_validation as ctx
import pool_aware_skill_expansion as exp
import pool_aware_skill_recovery as rec
import pool_aware_v7_combined as comb
import pool_aware_v7_final_production_shadow as base
import pool_aware_v7_rarity_shrinkage_ab as rarity
from pool_aware_archive import read_json, sha256
from pool_aware_diagnostics import grade
from pool_aware_refit import Choice

TRACK = {'skill_maximum': 0}


def corrected(names, pool, support, rules, arm, rules_v2, _arm_name):
    """Drop-in for base.corrected: same rounding and zero handling."""
    floor = tuple(max(v, 1e-300) for v in support)
    row = Choice('shadow', '2026-01-01T00:00:00Z', tuple(names), floor, ((0.,) * 8,) * len(names), 0)
    rec_ = [(row, tuple(pool), len(pool) + 1)]
    prepared = comb.prepare_layer(rec_, rules_v2, rules, arm.w)
    scored = arm.apply(rec_, rules_v2, rules, None, prepared)[0][0]
    delta = [f[6] for f in scored.features]
    w = [v * math.exp(x) for v, x in zip(support, delta)]
    total = sum(w)
    values = [round(x / total, 6) for x in w]
    lw = prepared[0][0]
    cw = [v * math.exp(x) for v, x in zip(support, lw)]
    ct = sum(cw)
    if ct > 0 and max(values) > 0:
        before = grade([x / ct for x in cw])
        after = grade(values)
        TRACK['skill_maximum'] = max(TRACK['skill_maximum'], max(abs(a - b) for a, b in zip(before, after)))
    return values, [rules.get(n).status for n in names]


def frozen(root, fits_folder, weights_path, snapshot_path, arm_name, cube_card):
    config, config_sha = comb.load_config()
    W = comb.load_weights(weights_path, config)
    snap = comb.load_snapshot(snapshot_path, config)
    fits = comb.load_fits(fits_folder, config_sha)
    ctx.EXPECTED = set(exp.SETS)
    out, registry = {}, {}
    layer = arm_name.split('-')[0]
    for s in sorted(exp.SETS):
        origin = 'recovery' if s in rec.RECOVER else 'expansion'
        folder = root / origin / f'pool-aware-{origin}-report-{s}'
        r = ctx.load_frozen(folder, s)
        f = folder / 'input/rules.json.gz'
        if sha256(f) != r['provenance']['sources']['metadata']:
            raise ValueError('fit rules digest mismatch ' + s)
        metadata = read_json(f)
        cache = {}
        def groups_for(n, s=s, metadata=metadata, cache=cache):
            if n not in cache:
                cache[n] = rarity.group_for(s, n, metadata, snap['sets'][s])[0]
            return cache[n]
        arms, available = comb.build_arms(s, fits[s], W, config, groups_for)
        name = f'{layer}-{cube_card}' if s == comb.CUBE else arm_name
        if not available[name]:
            raise ValueError('selected arm unavailable for ' + s)
        rules, rules_v2 = mana.index(metadata), v2.index(metadata)
        out[s] = (rules, arms[name], rules_v2, sha256(f), rules_v2)
        context = fits[s]['layers'][layer]['models']['elite']['context']
        registry[s] = {'fit': {'elite_context': context}, 'previous_fit': {'elite_context': context}}
    return out, registry, config_sha


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--connection-file', type=Path)
    p.add_argument('--policy', type=Path)
    p.add_argument('--rules', type=Path)
    p.add_argument('--fits', type=Path)
    p.add_argument('--weights', type=Path)
    p.add_argument('--snapshot', type=Path)
    p.add_argument('--arm', choices=comb.NEW)
    p.add_argument('--cube-card', choices=comb.CARDS)
    p.add_argument('--output', type=Path)
    a = p.parse_args()
    if a.self_test:
        base.self_test()
        m = {'w': {'id': 'w', 'layout': 'normal', 'type_line': 'Creature', 'mana_cost': '{W}', 'oracle_text': ''},
             'u': {'id': 'u', 'layout': 'normal', 'type_line': 'Creature', 'mana_cost': '{U}', 'oracle_text': ''}}
        rules, rules_v2 = mana.index(m), v2.index(m)
        arm = comb.Arm(None, (0.,) * 6, lambda n: 0., .5, .5)
        vals, st = corrected(('w', 'u'), ('w',) * 3, [.6, 0.], rules, arm, rules_v2, 'x')
        assert vals == [1.0, 0.0] and st == ['readable', 'readable']
        print('Combined shadow adapter contracts passed: zero-correction identity and stored-zero retention.')
        return
    fits, registry, config_sha = frozen(a.rules, a.fits, a.weights, a.snapshot, a.arm, a.cube_card)
    base.corrected = corrected
    with psycopg.connect(a.connection_file.read_text().strip(),
                         options='-c default_transaction_read_only=on -c statement_timeout=120000 -c application_name=packone-v7-combined-shadow',
                         autocommit=False) as conn:
        result = base.audit(conn, read_json(a.policy), fits, registry, a.arm)
    result.update({'combined_protocol': comb.PROTOCOL, 'combined_config_sha256': config_sha,
                   'powered_cube_card_term': a.cube_card, 'skill_maximum': TRACK['skill_maximum']})
    exp.write(a.output, result)
    print(json.dumps({'arm': a.arm, 'parity_complete': result['parity_complete'], 'skill_maximum': TRACK['skill_maximum'],
                      'totals_by_mode': result['totals_by_mode']}, indent=2), flush=True)


if __name__ == '__main__':
    main()
