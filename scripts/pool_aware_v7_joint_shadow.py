#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: aggregate J production-shadow report.

Runs inside the single-read job, after the J final fit and before the private
puzzle map is deleted. Input: the phase-3 rows of J's final export (stored
Pack One puzzles rescored by J; never fitted), the private ordinal map
(mode, stored `interesting`, pool) and the pinned production policy. Output:
aggregates only, no puzzle identities, card names or packs.

Per mode (PremierDraft, TradDraft) and set:
- parity, following pool_aware_v7_final_production_shadow.audit: persisted
  ratings (rating, band, top-two ratio, target ratio), the stored floor and
  `interesting` against the v6 formula on the raw stored supports; exported
  candidates and trophy against the stored payload; stored, scorable and
  exported row counts;
- grade movement on alternatives: v6 production grade (95 x ratio) against
  J's Map B grade on tempered probabilities (95 x ratio^(1/tau));
- floors: v6 eligibility (stored interesting and implied score >= 20) against
  the provisional v7 candidate (four-card minimum and J findability >= 12%,
  research/POOL-AWARE-V7-SERVING-RULES.md), in the run window and all picks;
- difficulty: v6 band against J findability and expected-score buckets;
- commitment-cell O/E on trophy picks (report-only, flagged outside
  [0.85, 1.15]) for J tempered and v6.
Provisional serving thresholds are reported, never applied to production.
"""
from __future__ import annotations

from collections import Counter, defaultdict
import json
import math
from pathlib import Path

import numpy as np

import pool_aware_gold_second_color_diagnostic as gold
import pool_aware_mana_final as mana
import pool_aware_mana_parser_v2 as v2

CUBE = 'powered-cube'
FINDABILITY_FLOOR = .12          # provisional (serving rules, section 2)
FOUR_CARD_MINIMUM = 4            # owner-confirmed 2026-11-29
FIND_BUCKETS = (.12, .5, .8)
EXPECTED_BUCKETS = (60., 75., 90.)
FLAG = (.85, 1.15)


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


def bucket(x, cuts):
    for i, c in enumerate(cuts):
        if x < c:
            return f'<{c:g}' if i == 0 else f'{cuts[i - 1]:g}-{c:g}'
    return f'>={cuts[-1]:g}'


def report(sid, export_path, private_path, metadata, config, final, policy, tables_audit=None, scores_out=None):
    scope = final['scope']
    a = float(config['temperature_exponents']['J'][scope])
    tau = float(config['map_b']['tau_powered_cube' if sid == CUBE else 'tau_regular'])
    private = json.loads(Path(private_path).read_text())
    import pool_aware_v7_final_production_shadow as base   # the reviewed v6 rule, reused verbatim
    rules, rules_v2 = mana.index(metadata), v2.index(metadata)
    maximum = policy['max_pick'][CUBE if sid == CUBE else 'mixed']
    first = 2 if sid == CUBE else 1
    modes = defaultdict(Counter)
    cross = defaultdict(lambda: defaultdict(Counter))
    oe = defaultdict(lambda: defaultdict(lambda: np.zeros(4)))   # offers, O, E_J, E_v6
    with np.load(export_path, allow_pickle=False) as npz:
        z = {k: npz[k] for k in npz.files}   # decompress each array once, not per row
    keep = np.flatnonzero(z['phase'] == 3)
    if len(keep) != final['rows']['production_shadow']:
        raise ValueError('shadow export count mismatch')
    off, cards, prob, drafts, picks, chosen = (z['cand_offsets'], z['card'], z['probability'], z['draft'],
                                               z['pick'], z['chosen'])
    exported = set()
    for row in keep:
        d = str(drafts[row])
        if not d.startswith('puzzle:'):
            raise ValueError('shadow row identity')
        o = int(d.split(':', 1)[1])
        meta = private[o]
        if meta['ordinal'] != o or meta['pick'] != int(picks[row]) or o in exported:
            raise ValueError('private map misaligned')
        exported.add(o)
        names = [str(x) for x in cards[off[row]:off[row + 1]]]
        p = prob[off[row]:off[row + 1]]
        t = int(chosen[row])
        pick = meta['pick']
        c = modes[meta['mode']]
        c['scored'] += 1
        c['export_payload_mismatch'] += names != meta['names'] or names[t] != meta['trophy']
        support = meta['support']
        v = [x / sum(support) for x in support]
        old = base.summary(support, t)
        st = meta['stored']
        if st['rating'] is None or st['ratio'] is None or st['target_ratio'] is None:
            c['missing_rating'] += 1
            stored_floor = old['floor']
        else:
            c['stored_rating_mismatch'] += (old['rating'] != st['rating'] or old['band'] != st['band']
                                            or abs(old['ratio'] - st['ratio']) > 1e-9
                                            or abs(old['target_ratio'] - st['target_ratio']) > 1e-9)
            stored_floor = jsround(95 * st['target_ratio']) >= 20
            c['stored_floor_mismatch'] += stored_floor != old['floor']
        c['stored_interesting_mismatch'] += bool(meta['interesting']) != old['interesting']
        v6_ok = bool(meta['interesting']) and stored_floor
        q = temper(p, a)
        grades = map_b(q, t, tau)
        find = float(q[t])
        expected = float(np.dot(q, grades))
        j_ok = len(names) >= FOUR_CARD_MINIMUM and find >= FINDABILITY_FLOOR
        if scores_out is not None:          # private, for the difficulty backtest in the same job
            scores_out[o] = {'findability': find, 'expected': expected, 'top_is_trophy': int(np.argmax(q)) == t,
                             'candidates': len(names), 'mode': meta['mode']}
        window = first <= pick <= maximum
        for tag, ok in (('all_picks', True), ('run_window', window)):
            if not ok:
                continue
            c[f'v6_eligible_{tag}'] += v6_ok
            c[f'v7_candidate_eligible_{tag}'] += j_ok
            c[f'enters_{tag}'] += j_ok and not v6_ok
            c[f'leaves_{tag}'] += v6_ok and not j_ok
        c['four_card_minimum_removed'] += len(names) < FOUR_CARD_MINIMUM
        c['findability_below_floor'] += find < FINDABILITY_FLOOR
        c['j_top_is_trophy'] += int(np.argmax(q)) == t
        c['v6_top_is_trophy'] += int(np.argmax(v)) == t
        c['findability_sum'] += find
        c['expected_score_sum'] += expected
        if window and v6_ok:
            cross[meta['mode']]['v6_band_x_findability'][old['band'] + '|' + bucket(find, FIND_BUCKETS)] += 1
            cross[meta['mode']]['v6_band_x_expected'][old['band'] + '|' + bucket(expected, EXPECTED_BUCKETS)] += 1
        for i, (x, y) in enumerate(zip(old['grades'], grades)):
            if i == t:
                continue
            dlt = y - x
            c['alternatives'] += 1
            c['abs_change_sum'] += abs(dlt)
            c['signed_change_sum'] += dlt
            c['changed_20_plus'] += abs(dlt) >= 20
            c['close_drops_90_to_below_75'] += x >= 90 and y < 75
            c['maximum_absolute_change'] = max(c['maximum_absolute_change'], abs(dlt))
            c['v6_under_25'] += x < 25
            c['j_under_25'] += y < 25
        if pick >= 2:
            try:
                offers = gold.strata_offers(meta['pool'], names, rules_v2, rules)
            except (AttributeError, KeyError, AssertionError):
                c['oe_unclassifiable'] += 1
                offers = []
            for cell, i in offers:
                key = '/'.join(gold.CELLS[cell])
                oe[meta['mode']][key] += (1, int(i == t), float(q[i]), v[i] / sum(v))
    out = {}
    for mode, c in modes.items():
        n, alt = c['scored'], max(c['alternatives'], 1)
        cells = {}
        for key, (k, o, ej, e6) in sorted(oe[mode].items()):
            cells[key] = {'offers': int(k), 'observed': int(o), 'expected_J': ej, 'expected_v6': e6,
                          'oe_J': o / ej if ej else None, 'oe_v6': o / e6 if e6 else None,
                          'flag_J': bool(ej and not FLAG[0] <= o / ej <= FLAG[1])}
        out[mode] = {'counts': dict(c), 'mean_findability': c['findability_sum'] / n if n else None,
                     'mean_expected_score': c['expected_score_sum'] / n if n else None,
                     'mean_abs_grade_change': c['abs_change_sum'] / alt, 'mean_signed_grade_change': c['signed_change_sum'] / alt,
                     'share_alternatives_v6_under_25': c['v6_under_25'] / alt, 'share_alternatives_j_under_25': c['j_under_25'] / alt,
                     'cross_tabs': {k: dict(v) for k, v in cross[mode].items()}, 'commitment_cells': cells}
    counts = {k: sum(c[k] for c in modes.values()) for k in
              ('missing_rating', 'stored_rating_mismatch', 'stored_floor_mismatch',
               'stored_interesting_mismatch', 'export_payload_mismatch')}
    prod = tables_audit or {}
    skipped = len(private) - len(exported)
    omitted_nonzero = sum(1 for o, m in enumerate(private) if o not in exported and sum(m['support']) > 0)
    counts['omitted_with_nonzero_support'] = omitted_nonzero
    rows_ok = (prod.get('scorable') == len(private) and prod.get('stored_rows') ==
               (prod.get('invalid_payload', 0) - skipped) + prod.get('non_v6_model', 0)
               + prod.get('pool_length_mismatch', 0) + prod.get('outside_model_pick_window', 0)
               + prod.get('scorable', 0))
    excluded = {k: prod.get(k, 0) for k in ('invalid_payload', 'non_v6_model', 'pool_length_mismatch')}
    parity = {'reconciliation': counts, 'stored_rows': prod.get('stored_rows'), 'scorable': prod.get('scorable'),
              'outside_model_pick_window': prod.get('outside_model_pick_window', 0),   # reported, not a parity failure
              'private_rows': len(private), 'exported': len(exported), 'skipped_zero_support': skipped,
              'tables_exclusions': excluded, 'row_counts_reconciled': bool(rows_ok)}
    return {'set': sid, 'scope': scope, 'temperature_exponent_J': a, 'tau': tau, 'parity': parity,
            'provisional_rules': {'findability_floor': FINDABILITY_FLOOR, 'four_card_minimum': FOUR_CARD_MINIMUM,
                                  'applied_to_production': False},
            'run_window': [first, maximum], 'modes': out,
            'parity_complete': bool(rows_ok and not any(counts.values()) and not any(excluded.values()))}


def self_test():
    q = temper([.5, .3, .2], 1.)
    assert abs(q.sum() - 1) < 1e-12 and map_b(q, 0, 1.)[0] == 100 and map_b(q, 1, 1.)[0] == 95
    assert map_b(np.array([.5, .25]), 1, 2.)[0] == 95 and map_b(np.array([.5, .25]), 0, 2.)[1] == jsround(95 * .5 ** .5)
    import pool_aware_v7_final_production_shadow as base
    s = base.summary([.4, .3, .2, .1], 2)
    assert s['interesting'] and s['floor'] and s['band'] == 'medium' and s['grades'][2] == 100
    assert bucket(.05, FIND_BUCKETS) == '<0.12' and bucket(.6, FIND_BUCKETS) == '0.5-0.8' and bucket(.9, FIND_BUCKETS) == '>=0.8'
    print('self-test ok')


if __name__ == '__main__':
    self_test()
