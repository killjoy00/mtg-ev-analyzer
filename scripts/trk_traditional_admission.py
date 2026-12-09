#!/usr/bin/env python3
"""Measure TRK P1P1–P1P8 against the shipped Premier V7 fit, without database access."""

import argparse
from collections import Counter
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import hashlib
import json
import os
import shutil
import statistics

import numpy as np

from format_research import cohort
from grading_curve import js_round
from import_all_trophies import archive, slugify
from premier_archive import premier_archive_view
from traditional_puzzles import EVENTS, THRESHOLDS, compare
from traditional_v4_revalidation import interesting
from v7_new_set_sources import KINDS, ROOT, prepare, read_pins, sha256

SET = 'trk'
PIN = ROOT / 'research/trk-traditional-admission-inputs.json'
FIRST, LAST, LATE = 1, 8, 7
MIN_FINDABILITY = .12


def read(path):
    return json.loads(path.read_text())


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify(file, pin):
    require(file.stat().st_size == pin['compressed_bytes'] and sha256(file) == pin['sha256'],
            'archive bytes differ from the reviewed pin')


def fetch(pin, file):
    if not file.exists():
        archive(pin['url'], file)
    verify(file, pin)


def prepare_inputs(work, bundle, pins):
    premier = read_pins()
    set_pin = next(p for p in premier['sets'] if p['id'] == SET)
    folder = bundle / 'import' / SET
    for key, kind in KINDS:
        pin = set_pin[key]
        raw = folder / f'{kind}.csv.gz'
        fetch(pin, raw)
        with premier_archive_view(raw, pin['url'], SET.upper()) as (view, counts):
            require(counts == pin.get('event_rows'), 'Premier archive event counts changed')
            shutil.copyfile(view, folder / f'{kind}.premier.csv.gz')
    prepare(premier, bundle / 'import', [SET], work / 'effective-pins.json')
    for kind in ('draft', 'game'):
        fetch(pins['traditional_' + kind], work / f'traditional-{kind}.csv.gz')


def source_id(draft, event=None):
    key = '|'.join(x for x in (SET, event, draft) if x is not None)
    return hashlib.sha256(key.encode()).hexdigest()[:32]


def traditional_rows(drafts, parent_rows):
    display_names = {name for row in parent_rows for name in row['names'] + row['pool']}
    exclusions, rows = Counter(), []
    for draft, examples in sorted(drafts.items()):
        require([ex.raw_pick_number + 1 for ex in examples] == list(range(FIRST, LAST + 1)),
                'Traditional trajectory does not cover the reviewed window in order')
        complete = all(len(ex.candidates) >= 4 and len(set(map(slugify, ex.candidates))) == len(ex.candidates)
                       and set(ex.candidates).union(ex.pool) <= display_names for ex in examples)
        if not complete:
            exclusions['missing_premier_display_or_invalid_card_identity'] += 1
        # A separately qualified event ID is retained for the ledger. The
        # Premier-style hash tests for overlap with the actual training drafts.
        source = source_id(draft, EVENTS[1])
        for ex in examples:
            pick = ex.raw_pick_number + 1
            rows.append({
                'puzzle_id': f'{source}:{pick}', 'corpus_version': parent_rows[0]['corpus_version'],
                'mode': EVENTS[1], 'pick': pick, 'interesting': False, 'inventory': complete,
                'names': sorted(ex.candidates), 'trophy': ex.historical_pick,
                'pool': list(Counter(ex.pool).elements()), 'support': None, 'stored': {},
                'source_hash': source_id(draft), 'event_source_hash': source,
            })
    return rows, exclusions


def verify_deck_coverage(drafts, game):
    spec = spec_from_file_location('extract_trophy_decks', ROOT / 'scripts/extract-trophy-decks.py')
    extractor = module_from_spec(spec)
    spec.loader.exec_module(extractor)
    _, audit = extractor.extract(game, [
        {'set_id': SET, 'event_type': EVENTS[1], 'source_draft_hash': source_id(draft, EVENTS[1])}
        for draft in drafts
    ], SET, EVENTS[1])
    return {key: audit[key] for key in ('wanted_sources', 'matched_sources', 'decks', 'archive_sha256')}


def gate_row(row, score):
    # Same linear support metrics and direct confidence as the reviewed V7
    # Traditional admission. Player awards still use the shipped Map B rule.
    probability, index = score['probability'], score['trophy_index']
    lead, second = sorted(probability, reverse=True)[:2]
    linear = [js_round(95 * value / lead) for value in probability]
    alternatives = [value for i, value in enumerate(linear) if i != index]
    rating = js_round(100 * second / lead)
    return {
        'event': row['mode'], 'draft': row.get('event_source_hash', row['source_hash']),
        'pick': row['pick'], 'combined': probability, 'raw': probability, 'chosen': index,
        'band': 'easy' if rating < 50 else 'medium' if rating < 80 else 'hard',
        'disagreement': int(probability[index] < lead), 'low_support': int(linear[index] < 25),
        'support_score': linear[index], 'alternative_low': statistics.fmean(v < 25 for v in alternatives),
        'alternative_95': statistics.fmean(v == 95 for v in alternatives),
        'v7_servable': probability[index] >= MIN_FINDABILITY and len(probability) >= 4
                       and row.get('inventory', True),
    }


def symmetric_compare(records):
    result = compare(records)
    for event in EVENTS:
        ece = result['summaries'][event]['calibration'].get('confidence_ece')
        result['gates'][event + '_absolute_calibration'] = ece is not None and ece <= THRESHOLDS['absolute_ece_max']
    result['pass'] = all(result['gates'].values())
    return result


def admission(records, candidates, complete, decks):
    early = [row for row in records if FIRST <= row['pick'] < LATE]
    late = [row for row in records if row['pick'] >= LATE]
    views = {'all_picks': records, 'serving_picks': interesting(records),
             'late_picks': late, 'serving_late_picks': interesting(late)}
    checks = {name: symmetric_compare(rows) for name, rows in views.items()}
    usable_drafts = len({row['event_source_hash'] for row in candidates if row['inventory']})
    per_pick = Counter(row['pick'] for row in records if row['event'] == EVENTS[1] and row['v7_servable'])
    unusable = 1 - usable_drafts / complete
    inventory = {'complete_drafts': complete, 'eligible_drafts_before_score_floor': usable_drafts,
                 'unusable_drafts': complete - usable_drafts, 'unusable_fraction': unusable,
                 'eligible_by_pick_after_v7_floor': dict(sorted(per_pick.items())), 'eligible_picks': sum(per_pick.values()),
                 'minimum_usable_puzzles': 200, 'minimum_drafts_each_comparison': THRESHOLDS['minimum_trajectories_each'],
                 'deck_coverage': decks}
    gates = {'trajectory_quality': unusable <= THRESHOLDS['unusable_trajectory_fraction_max'],
             'usable_inventory': sum(per_pick.values()) >= 200,
             'each_pick_has_eligible_inventory': set(per_pick) == set(range(FIRST, LAST + 1)),
             'deck_accounting': decks['wanted_sources'] == decks['matched_sources'] == complete}
    return {
        'gate': 'traditional-puzzle-quality-v1', 'set': SET, 'thresholds': THRESHOLDS,
        'window': {'first_pick': FIRST, 'last_pick': LAST}, 'fit_changes': False,
        'production_changed': False, 'pass': all(gates.values()) and all(check['pass'] for check in checks.values()),
        'gates': gates, 'comparisons': checks, 'inventory': inventory,
        'early_picks_diagnostic': {
            'window': {'first_pick': FIRST, 'last_pick': LATE - 1},
            'all_picks': symmetric_compare(early),
            'serving_picks': symmetric_compare(interesting(early)),
            'v7_floor': symmetric_compare([row for row in early if row['v7_servable']]),
        },
        'v7_floor_diagnostic': {
            'all_picks': symmetric_compare([row for row in records if row['v7_servable']]),
            'late_picks': symmetric_compare([row for row in late if row['v7_servable']]),
        },
    }


def measure(work, bundle, pins, tables_dir, fit_dir, rarity, prior, score_file, report_file):
    from v7_new_set_driver import register
    register(work / 'effective-pins.json')
    import pool_aware_v7_corpus_scores as score
    import pool_aware_v7_joint_embedding as embedding
    import pool_aware_v7_joint_model as joint
    import pool_aware_v7_joint_production as production
    import pool_aware_v7_joint_tables as tables

    reference = bundle / 'scores' / f'{SET}.jsonl'
    require(reference.read_bytes() == score_file.read_bytes(), 'released Premier scores did not reproduce exactly')
    official = {record['puzzle_id']: record for record in map(json.loads, reference.read_text().splitlines())}
    premier, _ = production.parent_rows(work / 'parents' / f'rows-{SET}.json', SET)
    require(len(official) == len(premier) and set(official) == {row['puzzle_id'] for row in premier},
            'Premier reference membership differs from its fit')
    drafts, source_audit = cohort(work / 'traditional-draft.csv.gz', EVENTS[1])
    require(source_audit['qualified_trophies'] == pins['qualified_traditional_drafts'],
            'Traditional source audit count changed')
    rows, exclusions = traditional_rows(drafts, premier)
    decks = verify_deck_coverage(drafts, work / 'traditional-game.csv.gz')
    mapped = work / 'traditional-puzzles.json'
    production.write_private(mapped, rows)
    config = read(ROOT / 'research/POOL-AWARE-V7-JOINT-CONFIG.json')
    fit = read(fit_dir / 'shadow.json')
    inference = tables_dir / 'traditional'
    reference_path = tables_dir / f'joint-tables-{SET}.npz'
    with np.load(fit_dir / 'shadow-parameters.npz', allow_pickle=False) as params, \
            np.load(reference_path, allow_pickle=False) as reference_tables:
        cards = params['cards'].tolist()
        tables.tables(SET, prior, rarity, sha256(rarity), inference, phase='shipped',
                      transfer_rows=rows, fitted_cards=cards)
        table = joint.Tables(inference / f'joint-tables-{SET}.npz')
        require(table.production.all() and not table.train.any() and np.all(table.isolation == -1),
                'Traditional rows were not isolated from training')
        for array in ('cards', 'card_group', 'card_strength', 'card_status', 'card_pips', 'card_colours'):
            expected, actual = reference_tables[array], table.z[array]
            require(np.array_equal(expected, actual, equal_nan=expected.dtype.kind == 'f'),
                    'Traditional inference changed a shipped card feature')
        design = embedding.EmbeddedDesign(table, joint.Config(**config['recipe']))
        utilities = design.score(params['w'], params['embedding_v']) + design.strong_scoring_correction(params['w'])
        export = inference / 'probabilities.npz'
        joint.export_probabilities(table, utilities, export, table.production)
    calculated, counts = score.score(SET, export, mapped, fit['scope'],
                                    config['temperature_exponents']['J'][fit['scope']],
                                    config['map_b']['tau_regular'])
    require(counts['scored'] == len(rows) and counts['unscored'] == 0, 'Traditional decisions were unscored')
    score.write_private(work / 'traditional-scores.jsonl', calculated)
    records = [gate_row(row, official[row['puzzle_id']]) for row in premier if FIRST <= row['pick'] <= LAST]
    records.extend(gate_row(row, calculated[row['puzzle_id']]) for row in rows)
    report = admission(records, rows, len(drafts), decks)
    report.update(source_audit=source_audit, metadata_exclusions=dict(exclusions),
                  premier_parity_picks=len(premier), traditional_scored_picks=len(rows))
    report_file.write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase', choices=['prepare', 'measure'])
    parser.add_argument('work', type=Path)
    parser.add_argument('bundle', type=Path)
    for name in ('tables-dir', 'fit-dir', 'rarity', 'prior', 'score-file', 'report-file'):
        parser.add_argument('--' + name, type=Path)
    args = parser.parse_args()
    pins = read(PIN)
    require(pins['set_id'] == SET and pins['serving_window'] == {'first_pick': FIRST, 'last_pick': LAST},
            'unreviewed Traditional scope')
    os.umask(0o077)
    if args.phase == 'prepare':
        prepare_inputs(args.work, args.bundle, pins)
    else:
        measure(args.work, args.bundle, pins, args.tables_dir, args.fit_dir, args.rarity,
                args.prior, args.score_file, args.report_file)


if __name__ == '__main__':
    main()
