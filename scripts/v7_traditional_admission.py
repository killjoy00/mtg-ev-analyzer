#!/usr/bin/env python3
"""Compare pinned v6 admission and symmetric calibration on shipped J support.

This job consumes pinned public archives and sealed historical scores. It
produces one aggregate report and never connects to a database.
"""

import argparse
from collections import Counter
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch

import numpy as np

import pool_aware_v7_corpus_scores as scores
import pool_aware_v7_joint_embedding as embedding
import pool_aware_v7_joint_model as joint
import pool_aware_v7_joint_tables as features
from format_research import cohort, verified_picks_2_to_8
from import_all_trophies import encoded, read_gzip_jsonl, slugify, write_gzip_jsonl
from traditional_puzzles import EVENTS, THRESHOLDS, compare, record, score_metrics
from traditional_v4_revalidation import build_v4_models, complete_source, cube_traditional_cohort, grader_for
import v6_traditional as v6
from v6_rebuild import ROOT, phase_files, pins, read, sha, traditional_pin

CONFIG = ROOT / 'research/POOL-AWARE-V7-JOINT-CONFIG.json'
RARITY_SHA = 'caa9ce7a2225831999c95db1ce48840b309a94f7f99e5f3f751448cd227e9123'
MAIN, SUPPLEMENT = 47154526208, 47277410253
SPLIT = {'mom', 'dmu', 'otj'}
LIVE = frozenset('blb bro dft dmu dsk eoe fdn fin fra hob lci ltr mkm mom msh neo one otj powered-cube snc sos tdm woe'.split())
EXCLUDED = frozenset(('mh3', 'ktk', 'hbg', 'pio'))
FRESH = frozenset(('hbg', 'pio'))
NEW_ARCHIVES = frozenset(('ecl', 'tla', 'tmt'))
NEW_PINS = ROOT / 'research/v7-traditional-new-archive-pins.json'
NEW_WINDOW = {'first': 2, 'last': 8, 'late': 7}
WIDEN = {'fra': (1, 8, 7), 'powered-cube': (2, 9, 8)}
ADDITIONS = NEW_ARCHIVES | {'mh3', 'ktk'}


class AdmissionError(Exception):
    """A short, aggregate-only reason safe to display in public CI."""


def require(condition, message):
    if not condition:
        raise AdmissionError(message)


def restored_archive(pin, directory):
    file = directory / (pin['sha256'] + '.csv.gz')
    base = 's3://' + os.environ['R2_BUCKET']
    for prefix in ('v6-build', 'v5-build'):
        result = subprocess.run([
            'aws', 's3', 'cp', f'{base}/{prefix}/sources/{file.name}', str(file),
            '--endpoint-url', os.environ['R2_ENDPOINT'], '--only-show-errors',
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            require(file.stat().st_size == pin['compressed_bytes'] and sha(file) == pin['sha256'],
                    'v6 archive length or fingerprint mismatch')
            return file
    raise AdmissionError('pinned v6 archive could not be restored')


def draft_hash(sid, event, did):
    value = f'{sid}|{did}' if event == EVENTS[0] else f'{sid}|{event}|{did}'
    return sha256(value.encode()).hexdigest()[:32]


def key_for(sid, event, did, pick):
    return event, draft_hash(sid, event, did), pick


def stored_puzzles(path, event):
    return {(event, p['source_draft_hash'], p['pick_number']): p for p in read_gzip_jsonl(path)}


def ensure_trajectory(puzzle, example):
    names = [c['name'] for c in puzzle['candidates']]
    chosen = next(c['name'] for c in puzzle['candidates'] if c['id'] == puzzle['historical_pick_id'])
    pool = [c['name'] for c in puzzle['prior_picks']]
    require(set(names) == set(example.candidates) and chosen == example.historical_pick
            and Counter(pool) == example.pool, 'stored and archive trajectory mismatch')
    return names, pool


def reference(v6_dir, sid):
    origin = read(ROOT / 'results/v6-rebuild/v6-environment-origin.json')
    identity = origin['build_identity']
    folders = ('trophies',) if sid in NEW_ARCHIVES else ('trophies', 'traditional')
    for folder in folders:
        directory = v6_dir / folder
        require(read(directory / 'checkpoint.json') == {
            'identity': identity, 'files': phase_files(directory),
        }, 'v6 reference checkpoint identity mismatch')
    path = v6_dir / 'trophies' / sid
    manifest = read(path / 'manifest.json')
    pin = pins()[sid]
    require(manifest['source_archive'] == pin['source_archive']
            and manifest['skill_source'] == pin['skill_source'], 'v6 Premier source pin mismatch')
    if sid in NEW_ARCHIVES:
        require(not (v6_dir / 'traditional/summary.json').exists(),
                'unexpected historical Traditional reference')
        v6.validate_training_manifest(manifest, v6.V6_MODEL)
        require(manifest['corpus_version'] == v6.V6_CORPUS, 'v6 Premier corpus mismatch')
        return path, manifest, None
    summary = read(v6_dir / 'traditional/summary.json')
    require(summary['set'] == sid and summary['model_version'] == v6.V6_MODEL
            and manifest['input_signature'] == summary['production_input_signature'],
            'v6 reference provenance mismatch')
    require(summary['pass'] == (sid in LIVE), 'v6 reference verdict mismatch')
    return path, manifest, summary


def read_original(directory, pin):
    manifest = read(directory / 'manifest.json')
    require(manifest['source_archive'] == pin['source_archive'], 'original Traditional archive pin mismatch')
    for filename, field in (('puzzles', 'puzzle_file_sha256'), ('trophies', 'ledger_file_sha256')):
        expected = pin['artifact'][field]
        require(expected == manifest[field] == sha(directory / f'{filename}.jsonl.gz'),
                'original Traditional artifact fingerprint mismatch')
    return stored_puzzles(directory / 'puzzles.jsonl.gz', EVENTS[1])


def load_cohorts(args):
    sid = args.set
    path, manifest, summary = reference(args.v6, sid)
    first_measurement = sid in NEW_ARCHIVES
    premier = restored_archive(manifest['source_archive'], args.private)
    games = restored_archive(manifest['skill_source'], args.private)
    if first_measurement:
        archive_pin = read(NEW_PINS)[sid]
        trad = args.new_traditional
        require(trad.stat().st_size == archive_pin['compressed_bytes'] and sha(trad) == archive_pin['sha256'],
                'new Traditional archive length or fingerprint mismatch')
    else:
        trad_pin = traditional_pin(sid)
        trad = restored_archive(trad_pin['source_archive'], args.private)
    built = build_v4_models(sid, premier, games, manifest)
    with patch.object(v6, 'BUILD', args.v6.parent):
        v6_parity = v6.parity(sid, built)
        display = v6.premier_display(sid) if first_measurement or args.candidate else {}
    if summary is not None:
        require(v6_parity == summary['v6_parity_picks'], 'v6 reference probability parity count mismatch')
    tr, tr_audit = (cube_traditional_cohort(trad) if sid == 'powered-cube'
                    else cohort(trad, EVENTS[1], include_sources=bool(args.candidate),
                                picks_2_to_8=first_measurement))
    trad_sources = tr_audit.pop('sources', {})
    require(not set(tr) & built['training'], 'Traditional cohort intersects v6 training')
    if summary is not None:
        require(tr_audit == summary['traditional_cohort'], 'v6 Traditional cohort mismatch')
    else:
        require(len(tr) == archive_pin['verified_trajectories'],
                'new Traditional trajectory count disagrees with archive preflight')
    pr = {}
    for did in sorted(built['qualified']):
        if first_measurement:
            valid, reason = verified_picks_2_to_8(built['output'][did])
        else:
            valid, _, reason = complete_source(built['output'][did], sid)
        if not reason:
            pr[did] = valid
    stored = stored_puzzles(path / 'puzzles.jsonl.gz', EVENTS[0])
    old_trad = (args.v6 / 'traditional/puzzles.jsonl.gz')
    if old_trad.exists():
        stored.update(stored_puzzles(old_trad, EVENTS[1]))
    original = read_original(args.original, trad_pin) if args.original else None
    if args.candidate:
        args.candidate_inputs = {
            'source': archive_pin if first_measurement else trad_pin['source_archive'],
            'premier_input_signature': manifest['input_signature'],
            'display': display,
            'sources': {draft_hash(sid, EVENTS[1], did): source for did, source in trad_sources.items()},
        }

    baseline, rows, references = [], [], {}
    window = NEW_WINDOW if first_measurement else v6.WINDOWS[v6.approved_window(sid)]
    first, last = (WIDEN[sid][:2] if sid in WIDEN else (window['first'], window['last']))
    quality_exclusions = Counter()
    for event, drafts in zip(EVENTS, (pr, tr)):
        for did, decisions in sorted(drafts.items()):
            new_inventory = first_measurement and event == EVENTS[1]
            if new_inventory:
                reason = new_inventory_exclusion(decisions, display)
                if reason:
                    quality_exclusions[reason] += 1
                new_inventory = reason is None
            for example in decisions:
                pick = example.raw_pick_number + 1
                if not first <= pick <= last:
                    continue
                v6_row = record(sid, event, did, example, grader_for(event, did, built))
                key = key_for(sid, event, did, pick)
                old = stored.get(key)
                names, pool = (ensure_trajectory(old, example) if old else
                               (v6_row['cards'], list(Counter(example.pool).elements())))
                support = dict(zip(v6_row['cards'], v6_row['raw']))
                index = len(rows)
                if old:
                    references[index] = old['puzzle_id']
                if original is not None and key in original:
                    ensure_trajectory(original[key], example)
                baseline.append(v6_row)
                rows.append({
                    'mode': event, 'pick': pick, 'names': names, 'pool': pool, 'stored': {}, 'interesting': False,
                    'trophy': example.historical_pick, 'support': [support[name] for name in names],
                    'source_hash': key[1], 'puzzle_id': str(index), 'corpus_version': 'traditional-admission-research',
                    'inventory': new_inventory or key in (original if original is not None else stored),
                })
    if first_measurement:
        diagnostics = {'v6_premier_parity_picks': v6_parity, 'traditional_cohort': tr_audit,
                       'premier_complete_trajectories': len(pr), 'traditional_archive': archive_pin,
                       'candidate_trajectory_exclusions': dict(quality_exclusions)}
        return baseline, rows, references, {}, len(tr), diagnostics
    expected = summary['windows'][v6.approved_window(sid)]
    official = [r for r, row in zip(baseline, rows)
                if row['inventory'] and row['mode'] == EVENTS[1] and window['first'] <= r['pick'] <= window['last']]
    require(len(official) == expected['quality']['usable_traditional_puzzles'],
            'v6 Traditional publication cohort count mismatch')
    return baseline, rows, references, expected, len(tr), None


def new_inventory_exclusion(decisions, display):
    if any(len(example.candidates) < 4 for example in decisions):
        return 'fewer_than_four_candidates'
    if any(not str(display.get(card, {}).get('image_url') or '').startswith('https://')
           for example in decisions for card in (*example.candidates, *example.pool)):
        return 'metadata_or_image_missing'
    if any(len({slugify(card) for card in example.candidates}) != len(example.candidates)
           for example in decisions):
        return 'card_identity_collision'
    return None


def compare_window(sid, records, rows, expected, complete, *, expanded=False, compare_records=compare):
    name = v6.approved_window(sid)
    spec = NEW_WINDOW if sid in NEW_ARCHIVES else v6.WINDOWS[name]
    if expanded:
        first, last, late = WIDEN[sid]
        spec = {'first': first, 'last': last, 'late': late}
    inventory = [{'pick_number': row['pick']} for row in rows if row['inventory'] and row['mode'] == EVENTS[1]]
    with patch.dict(v6.WINDOWS, {name: spec}):
        return v6.evaluate(name, records, inventory, complete, expected.get('snapshot'),
                           compare_records=compare_records)


def read_sealed(sid, root, private, config):
    report = read(root / f'v7-corpus-scores-{sid}.json')
    fit = read(root / f'shipped-fit-{sid}.json')
    exponent = float(config['temperature_exponents']['J'][report['scope']])
    tau = float(config['map_b']['tau_powered_cube' if sid == 'powered-cube' else 'tau_regular'])
    run = SUPPLEMENT if sid in SPLIT else MAIN
    key = report['sealed_r2_key']
    prefix = f'v7-build/corpus-scores/shipped/{run}-'
    require(key.startswith(prefix) and key.endswith(f'/{sid}.sealed.json')
            and key[len(prefix):].split('/')[0].isdigit()
            and report['set'] == fit['set'] == sid and report['fit_phase'] == fit['phase'] == 'shipped'
            and report['scope'] == fit['scope'] and report['recipe'] == config['recipe']['name']
            and report['temperature_exponent'] == exponent and report['tau'] == tau
            and report['grade_parity']['mismatches'] == 0,
            'sealed J score manifest or fit identity mismatch')
    sealed, plain = private / 'score.sealed', private / 'score.jsonl'
    subprocess.run(['aws', 's3', 'cp', f's3://{os.environ["R2_BUCKET"]}/{key}', str(sealed),
                    '--endpoint-url', os.environ['R2_ENDPOINT'], '--only-show-errors'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(sha(sealed) == report['sealed_sha256'], 'sealed J score fingerprint mismatch')
    subprocess.run(['node', 'scripts/v7-corpus-scores-seal.mjs', 'open', sealed, plain], check=True)
    records = {}
    with plain.open() as handle:
        for line in handle:
            row = json.loads(line)
            require(row['puzzle_id'] not in records, 'duplicate sealed J puzzle record')
            records[row['puzzle_id']] = row
    require(len(records) == report['counts']['scored'] and scores.digest(records) == report['records_sha256'],
            'opened J score inventory mismatch')
    parameters = root / f'shipped-parameters-{sid}.npz'
    with np.load(parameters, allow_pickle=False) as data:
        params = {key: data[key] for key in data.files}
    require(params['embedding_v'].shape[1] == config['embedding_selection'][sid]['rank'],
            'shipped J coefficient rank mismatch')
    return records, params, report


def archive_scores(args, rows, params, config):
    sid, private = args.set, args.private
    tables = private / 'tables'
    features.tables(sid, args.prior, args.rarity, RARITY_SHA, tables, phase='shipped', archive_rows=rows,
                    fitted_cards=None if params is None else params['cards'].tolist())
    table = tables / f'joint-tables-{sid}.npz'
    cfg = joint.Config(**config['recipe'])
    result = private / 'fit'
    if params is None:
        require(sid in FRESH, 'a shipped fit is required for this format')
        meta = joint.shadow_final(table, cfg, config['temperature_exponents'], result,
                                  embedding_selection=config['embedding_selection'])
        export = result / 'shadow-probabilities-J.npz'
        scope = meta['scope']
    else:
        t = joint.Tables(table)
        require(t.production.all() and not t.train.any() and np.array_equal(t.cards, params['cards']),
                'J inference table dimensions changed')
        require(not np.any(t.isolation[[row['mode'] == EVENTS[1] for row in rows]] >= 0),
                'Traditional rows intersect the fitted Premier cohort')
        design = embedding.EmbeddedDesign(t, cfg)
        utility = design.score(params['w'], params['embedding_v']) + design.strong_scoring_correction(params['w'])
        for fold in sorted(set(t.isolation) - {-1}):
            w, vector = f'fold{fold}_w', f'fold{fold}_v'
            require(w in params and vector in params, 'a required shipped source-excluding J fold is absent')
            use = np.repeat(t.isolation == fold, t.sizes)
            fold_utility = design.score(params[w], params[vector]) + design.strong_scoring_correction(params[w])
            utility[use] = fold_utility[use]
        export = private / 'production.npz'
        joint.export_probabilities(t, utility, export, t.production)
        evidence = read(table.with_suffix('.json'))['provenance']['evidence_class']
        scope = 'powered-cube' if sid == 'powered-cube' else 'strict' if evidence == 'strict_game_time' else 'legacy'
    map_path = private / 'map.json'
    map_path.write_text(json.dumps([{**row, 'ordinal': i} for i, row in enumerate(rows)]))
    exponent = config['temperature_exponents']['J'][scope]
    tau = config['map_b']['tau_powered_cube' if sid == 'powered-cube' else 'tau_regular']
    calculated, counts = scores.score(sid, export, map_path, scope, exponent, tau)
    require(counts['scored'] == len(rows) and not counts['unscored'], 'admission decisions were unscored')
    checked = private / 'checked.jsonl'
    scores.write_private(checked, calculated)
    subprocess.run(['node', 'scripts/v7-corpus-grade-parity.mjs', 'check', sid, checked], check=True)
    return calculated, scope


def compare_sealed(rows, references, calculated, sealed):
    overlap = Counter()
    for index, puzzle_id in references.items():
        pinned = sealed.get(puzzle_id)
        if pinned is None:
            continue
        new = calculated[str(index)]
        require(all(new[key] == pinned[key] for key in ('mode', 'pick', 'names', 'trophy_index')),
                'archive and sealed J puzzle identity mismatch')
        require(new['probability'] == pinned['probability'] and new['grades'] == pinned['grades'],
                'shipped J probability or grade parity mismatch')
        overlap[rows[index]['mode']] += 1
        calculated[str(index)] = pinned
    return overlap


def run(args):
    config = read(CONFIG)
    baseline, rows, references, expected, complete, diagnostics = load_cohorts(args)
    before = compare_window(args.set, baseline, rows, expected, complete)
    if expected:
        require(before == expected, 'reconstructed v6 gate differs from the pinned reference')
    sealed, params, pinned = read_sealed(args.set, args.shipped, args.private, config) if args.shipped else ({}, None, None)
    calculated, scope = archive_scores(args, rows, params, config)
    require(pinned is None or pinned['scope'] == scope, 'shipped J score scope mismatch')
    overlap = compare_sealed(rows, references, calculated, sealed)
    if pinned:
        require(overlap[EVENTS[0]] > 200 and (args.set not in LIVE or overlap[EVENTS[1]] > 200),
                'insufficient independently matched sealed J score records')
    after = []
    for i, row in enumerate(baseline):
        score = calculated[str(i)]
        p = score['probability']
        after.append({**row, 'cards': score['names'], 'chosen': score['trophy_index'], 'raw': p,
                      **score_metrics(p, score['trophy_index'], confidence_exponent=1)})
    j_compare = partial(compare, symmetric_calibration=True)
    report = {'set': args.set, 'window': before['window'], 'thresholds': THRESHOLDS, 'v6': before,
              'J': compare_window(args.set, after, rows, expected, complete, compare_records=j_compare),
              'J_scope': scope, 'J_confidence_exponent': 1, 'J_calibration_ceiling': 'both_cohorts',
              'shipped_parity_by_event': dict(overlap), 'archive_rows': len(rows),
              'fresh_fit': args.set in FRESH}
    if diagnostics is not None:
        eligible = Counter()
        for index, row in enumerate(rows):
            score = calculated[str(index)]
            if row['inventory'] and row['mode'] == EVENTS[1] and score['findability'] >= .12 and score['candidates'] >= 4:
                eligible[row['pick']] += 1
        report['first_traditional_measurement'] = {
            **diagnostics, 'historical_v6_admission_exists': False,
            'traditional_sealed_overlap_expected': False,
            'traditional_candidates_meeting_v7_floor_by_pick': dict(eligible),
        }
    if args.set in WIDEN:
        eligible = Counter()
        for i, row in enumerate(rows):
            if row['mode'] == EVENTS[1] and row['inventory'] and row['pick'] >= WIDEN[args.set][2]:
                result = calculated[str(i)]
                if result['candidates'] >= 4 and result['findability'] >= .12:
                    eligible[row['pick']] += 1
        report['widening_report_only'] = {
            'v6': compare_window(args.set, baseline, rows, expected, complete, expanded=True),
            'J': compare_window(args.set, after, rows, expected, complete, expanded=True, compare_records=j_compare),
            'additional_eligible_traditional_sources_by_pick': dict(eligible),
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2, sort_keys=True) + '\n')
    if args.candidate:
        write_candidate(args, rows, calculated, report, pinned)


def write_candidate(args, rows, calculated, report, pinned):
    sid, inputs = args.set, args.candidate_inputs
    approval = read(ROOT / 'research/v7-traditional-addition-pins.json')[sid]
    require(sha(args.output) == approval['report_sha256'], 'approved research report did not reproduce')
    require(pinned is not None, 'an addition requires the shipped J fit')
    first, last = approval['first_pick'], approval['last_pick']
    require(report['window'] == {'first_pick': first, 'last_pick': last}, 'candidate window differs from approval')
    model = read(ROOT / 'model-versions.json')['v7']
    component = 'traditional-premier-v7-phase2-v1'
    grouped = {}
    for index, row in enumerate(rows):
        if row['mode'] == EVENTS[1] and row['inventory']:
            grouped.setdefault(row['source_hash'], []).append((row, calculated[str(index)]))
    require(set(grouped) <= inputs['sources'].keys(), 'candidate sources are missing from the trophy ledger')

    def card(name):
        display = inputs['display'].get(name, {})
        require(str(display.get('image_url', '')).startswith('https://'),
                'candidate card is missing pinned Premier artwork')
        return {**display, 'name': name, 'id': slugify(name)}

    puzzles, ledger = [], []
    eligible = Counter()
    for source_hash, source in sorted(inputs['sources'].items()):
        decisions = grouped.get(source_hash, [])
        if not decisions:
            ledger.append({'source_draft_hash': source_hash, 'event_type': EVENTS[1],
                           'wins': 3, 'losses': 0, 'qualified': source['qualified'],
                           'status': 'excluded', 'puzzles': 0,
                           'reason': source['reason'] or 'outside_reviewed_inventory'})
            continue
        require(source['qualified'] and source['complete'], 'candidate includes an unverified trophy')
        require([row['pick'] for row, _ in decisions] == list(range(first, last + 1)),
                'candidate does not cover its exact approved window')
        fingerprint = sha256(encoded([[row['pick'], row['names'], row['pool'], row['trophy']]
                                      for row, _ in decisions])).hexdigest()
        prior = list(decisions[0][0]['pool'])
        for row, score in decisions:
            require(len(prior) == row['pick'] - 1 and Counter(prior) == Counter(row['pool']),
                    'candidate prior picks disagree with their verified order')
            require(row['names'] == score['names'] and row['trophy'] == score['names'][score['trophy_index']],
                    'candidate score belongs to a different pick')
            candidates = [{**card(name), 'model_probability': probability}
                          for name, probability in zip(score['names'], score['probability'], strict=True)]
            require(len(candidates) >= 4 and len({c['id'] for c in candidates}) == len(candidates),
                    'candidate card identities are not unique')
            puzzles.append({
                'puzzle_id': sha256(f"{component}|{sid}|TradDraft|{source_hash}|{row['pick']}".encode()).hexdigest()[:32],
                'set_id': sid, 'pack_number': 1, 'pick_number': row['pick'],
                'source_draft_hash': source_hash, 'source_fingerprint': fingerprint,
                'corpus_version': component, 'parent_corpus_version': model['corpus_version'],
                'model_version': model['model_version'], 'model_source_event': EVENTS[0],
                'source_event_type': EVENTS[1], 'source_evidence': 'official_archive_trajectory',
                'skill_evidence': 'win_rate_bucket', 'event_match_wins': 3, 'event_match_losses': 0,
                'player_games_lower_bound': source['games'], 'player_win_rate_bucket': source['rate'],
                'historical_pick_id': slugify(row['trophy']), 'prior_picks': [card(name) for name in prior],
                'candidates': candidates,
            })
            prior.append(row['trophy'])
            if score['findability'] >= .12:
                eligible[row['pick']] += 1
        ledger.append({'source_draft_hash': source_hash, 'source_fingerprint': fingerprint,
                       'event_type': EVENTS[1], 'wins': 3, 'losses': 0, 'qualified': True,
                       'status': 'included', 'puzzles': len(decisions)})
    require(len(puzzles) == report['J']['quality']['usable_traditional_puzzles'],
            'candidate count differs from reviewed inventory')
    require(set(eligible) == set(range(first, last + 1)), 'candidate has no playable puzzles at a tested pick')
    target = args.candidate
    target.mkdir(parents=True, exist_ok=True)
    write_gzip_jsonl(target / 'puzzles.jsonl.gz', puzzles)
    write_gzip_jsonl(target / 'trophies.jsonl.gz', ledger)
    manifest = {
        'schema': 'v7-traditional-addition-v1', 'id': sid, 'component_version': component,
        'parent_corpus_version': model['corpus_version'], 'model_version': model['model_version'],
        'model_source_event': EVENTS[0], 'source_event_type': EVENTS[1],
        'model_input_signature': inputs['premier_input_signature'], 'source_archive': inputs['source'],
        'serving_window': report['window'], 'puzzles': len(puzzles), 'source_trophies': len(ledger),
        'eligible_by_pick': dict(eligible), 'research_report_sha256': approval['report_sha256'],
        'puzzle_file_sha256': sha(target / 'puzzles.jsonl.gz'),
        'ledger_file_sha256': sha(target / 'trophies.jsonl.gz'),
    }
    (target / 'manifest.json').write_bytes(encoded(manifest))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--set', choices=sorted(LIVE | EXCLUDED | NEW_ARCHIVES), required=True)
    parser.add_argument('--new-traditional', type=Path)
    parser.add_argument('--candidate', type=Path)
    for name in ('v6', 'original', 'shipped', 'prior', 'rarity', 'output'):
        parser.add_argument('--' + name, type=Path, required=name not in ('original', 'shipped'))
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(bool(args.shipped) == (args.set not in FRESH), 'incorrect shipped score source')
        require(bool(args.original) == (args.set in WIDEN or args.set in EXCLUDED), 'missing original measured inventory')
        require(bool(args.new_traditional) == (args.set in NEW_ARCHIVES), 'incorrect new Traditional archive input')
        require(args.candidate is None or args.set in ADDITIONS, 'format is outside the approved addition scope')
        with tempfile.TemporaryDirectory(prefix='traditional-admission-') as work:
            args.private = Path(work)
            run(args)
    except AdmissionError as exc:
        print(f'Admission measurement blocked: {exc}', flush=True)
        raise SystemExit(2) from None


if __name__ == '__main__':
    main()
