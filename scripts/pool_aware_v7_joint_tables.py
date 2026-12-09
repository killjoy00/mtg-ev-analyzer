#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: per-format training tables for the joint model.

Development phase: training = baseline window + first 70% of the residual
window (the shared chronological split); holdout = last 30%. The validation
window is never opened.

Final phase (`--phase final`, the single validation read; only after the
recipe is frozen): training = baseline + the whole residual window; scored
rows = the validation window; game evidence ends before validation starts.

Count-derived v6 components (base tendency, stage-matched pair lift, colour
shift, inferred card colours) are built with v6's own fold-isolated builder
over the training strong drafts: training strong rows are scored by the model
that excludes their fold; every other row (training ordinary, holdout) by the
model built on all training strong drafts. No production access, no writes
outside the output folder.
"""
import argparse
from array import array
from collections import Counter, defaultdict
import csv
import gzip
import hashlib
import json
import math
import resource
import time
from pathlib import Path
import tempfile
from datetime import timedelta
from types import SimpleNamespace
from unittest import mock

import numpy as np

import build_replays as br
import pool_aware_mana_final as parser
import pool_aware_skill_expansion as exp
import pool_aware_skill_final_correction as final
import pool_aware_skill_recovery as rec
import pool_aware_skill_reviewed_validation as rv
import pool_aware_statistical_validation as stat
import pool_aware_v7_context_stage_ab as stage
import pool_aware_v7_rarity_shrinkage_ab as rarity
import pool_aware_v7_refit as refit
from pool_aware_archive import (MIN_GAMES, load_manifest, read_json, rows, scan_baseline_games,
                                scan_drafts, select_sources, sha256, time_utc)
from build_replays import (candidate_columns, parse_example, parse_games_lower_bound,
                           parse_rate_bucket, pool_columns, quantile_cutoff)
from model_training import V6_MODEL, colour_policy
from pool_aware_refit import Choice, timestamp

PROTOCOL = 'v7-joint-v1'
TABLES_SCHEMA = 'v7-joint-tables-v5'   # v4: per-draft time and training end (drift study);
                                       # v5: row_isolation (shadow rows: source draft's training fold, -1 none)
SOURCE = Path(__file__).resolve()
FOLDS = 5
FULL = FOLDS            # model index for the all-training-strong model
COLOUR_BITS = {c: 1 << i for i, c in enumerate('WUBRG')}
COHORTS = ('strong', 'ordinary')  # production puzzles are scored as strong drafters
AUX_COLUMNS = ('aux_logit_base', 'aux_context', 'aux_weight', 'aux_cards', 'aux_max', 'aux_min', 'aux_pos', 'aux_neg')
SPLITS = ('train', 'holdout', 'shadow')
PHASES = ('baseline', 'residual', 'validation', 'production', 'traditional')
TABLE_PHASES = ('development', 'final', 'shadow', 'shipped')
JOINT_CONFIG = Path('research/POOL-AWARE-V7-JOINT-CONFIG.json')


def require_shipped_refit_approved(config_path=JOINT_CONFIG):
    """The shipped refit trains on the validation window: only after the owner accepts the read.

    The owner records the decision in the config (`shipped_refit.owner_approved`:
    date and note). Nothing in the pipeline sets it.
    """
    c = json.loads(Path(config_path).read_text())
    note = (c.get('shipped_refit') or {}).get('owner_approved')
    if c.get('status') != 'frozen' or not isinstance(note, str) or not note.strip():
        raise SystemExit('shipped refit is blocked: no owner approval recorded in the joint config')
    return note


def colour_code(value):
    """-1 unknown, 0 colourless, else WUBRG bitmask."""
    if value is None:
        return -1
    return sum(COLOUR_BITS[c] for c in value)


# --------------------------------------------------------------------------
# sources (identical to the reviewed preparation)
# --------------------------------------------------------------------------

def load_sources(sid, manifest, prior, phases=('baseline', 'residual')):
    """Re-derive the reviewed source partition, cutoff and purge exactly."""
    stat.verify_source_lock()
    m, windows, files = load_manifest(manifest)
    sources, _ = scan_drafts(files['draft'], windows, parse_rate_bucket, parse_games_lower_bound)
    if sid in rec.RECOVER:
        dup, bad = rec.invalid_pick_sources(files['draft'], sources)
        for d in dup | bad:
            sources.pop(d, None)
        _, crossed, _ = rec.linked_games(files['games'], sources, windows['baseline'][1])
    else:
        _, crossed = scan_baseline_games(files['games'], sources, windows['baseline'][1])
    strong, _, cutoff = select_sources(sources, crossed, quantile_cutoff)
    if cutoff != prior['provenance']['baseline_cutoff']:
        raise ValueError('baseline cutoff parity failure')
    cohort = {}
    for d, (ph, t, rate, games) in sources.items():
        if ph not in phases or d in crossed or rate is None or games is None or games < MIN_GAMES:
            continue
        cohort[d] = (ph, 'strong' if rate >= cutoff else 'ordinary', t)
    if {d for d, v in cohort.items() if v[1] == 'strong'} != {d for d, v in strong.items() if v[0] in phases}:
        raise ValueError('strong cohort parity failure')
    return m, windows, files, cohort, cutoff


def read_examples(path, wanted, served_only, pack_offset, pick_offset, max_pick):
    """draft -> list of PickExample; all packs, or the Pack One served slice."""
    grouped, seen, audit = defaultdict(list), set(), Counter()
    for names, idx, reader in rows(path):
        pack, pool = candidate_columns(names), pool_columns(names)
        for v in reader:
            d = v[idx['draft_id']].strip()
            if d not in wanted:
                continue
            if served_only:
                try:
                    pk = int(float(v[idx['pack_number']])) + pack_offset
                    pi = int(float(v[idx['pick_number']])) + pick_offset
                except (ValueError, TypeError, OverflowError):
                    audit['invalid_numbering'] += 1
                    continue
                if pk != 1 or not 1 <= pi <= max_pick:
                    continue
            ex = parse_example(dict(zip(names, v)), pack, pool)
            if ex is None:
                audit['unparsed'] += 1
                continue
            key = (d, ex.raw_pack_number, ex.raw_pick_number)
            if key in seen:
                raise ValueError('duplicate draft/pack/pick')
            seen.add(key)
            grouped[d].append(ex)
    return grouped, audit


# --------------------------------------------------------------------------
# v6 components from fold-isolated models
# --------------------------------------------------------------------------

def full_training(pairs, ids):
    """build_fold_training's body with every training draft allowed."""
    counts = br.CountStore.empty()
    for d, ex in pairs:
        counts.observe(ex)
    base_model = br.OutOfFoldModel(counts, br.CountStore.empty())
    memo = {}

    def base_of(card, pack, pick):
        key = (card, pack, pick)
        if key not in memo:
            memo[key] = base_model.base_tendency(card, pack, pick)
        return memo[key]
    for d, ex in pairs:
        counts.observe_expected(ex, base_of)
    return br.FoldTrainingData(fold=FULL, training_ids=frozenset(ids), held_out_ids=frozenset(),
                               observed_ids=frozenset(d for d, _ in pairs), counts=counts)


def filter_games(path, ids, cohort, end, out):
    """Training drafts' own games, no later than `end` where games are timed.

    Development passes the residual training cutoff, so no game played after
    the last training draft can inform the holdout (audit finding). Archives
    without game timestamps (legacy evidence class) cannot be filtered by time.
    """
    audit = Counter()
    with gzip.open(out, 'wt', encoding='utf8', newline='') as handle:
        writer = csv.writer(handle)
        for names, idx, reader in rows(path):
            writer.writerow(names)
            timed = 'game_time' in idx
            for v in reader:
                d = v[idx['draft_id']].strip()
                if d not in ids:
                    continue
                if timed:
                    try:
                        t = time_utc(v[idx['game_time']])
                    except (ValueError, TypeError):
                        audit['invalid_game_time'] += 1
                        continue
                    if not cohort[d][2] <= t <= end:
                        audit['outside_game_time'] += 1
                        continue
                writer.writerow(v)
                audit['kept'] += 1
    audit['game_time_present'] = int(timed)
    return dict(audit)


def build_models(pairs, ids, games_path, sid):
    policy = colour_policy(V6_MODEL)
    folds = br.build_fold_training(pairs, set(ids), FOLDS)
    folds.append(full_training(pairs, ids))
    fits = br.build_colour_tables_by_fold(games_path, pairs, folds, sid, policy['deck_colours'])
    return [br.OutOfFoldModel(f.counts, br.CountStore.empty(), fit, policy['zero_rates_are_data'])
            for f, fit in zip(folds, fits)]


def pair_summary(model, card, pool):
    """v6's stage-matched pair lifts for one candidate against the pool.

    Returns (weighted mean lift, total weight, pool cards with evidence,
    max lift, min lift, weighted sum of positive lifts, weighted sum of
    negative lifts). The mean is exactly v6's context term.
    """
    lifts = []
    for pool_card, copies in pool.items():
        key = (card, pool_card)
        seen = model._count('pair_seen', key)
        if seen < br.PAIR_MIN_SEEN:
            continue
        expected = model._expected(key)
        if not expected:
            continue
        reference = min(1 - 1e-6, max(1e-6, expected / seen))
        picked = model._count('pair_picked', key)
        rate = (picked + br.PAIR_PRIOR_STRENGTH * reference) / (seen + br.PAIR_PRIOR_STRENGTH)
        w = min(1., math.sqrt(seen / 80.)) * min(1.5, 1. + .15 * max(0, int(copies) - 1))
        lifts.append((br.logit(rate) - br.logit(reference), w))
    if not lifts:
        return 0., 0., 0, 0., 0., 0., 0.
    total = sum(w for _, w in lifts)
    return (sum(l * w for l, w in lifts) / total, total, len(lifts), max(l for l, _ in lifts),
            min(l for l, _ in lifts), sum(l * w for l, w in lifts if l > 0), sum(l * w for l, w in lifts if l < 0))


def components(model, card, pack, pick, pool):
    """(logit base, raw colour shift, raw pair context, context weight, v6
    tendency, total pair evidence weight, pool cards with pair evidence).

    Decomposes OutOfFoldModel.card_tendency so the joint model can learn the
    strengths v6 fixes at 0.75; context weight is v6's min(1, pool/8), zero
    when no pair evidence exists.
    """
    base = model.base_tendency(card, pack, pick)
    shift = model.fit_shift(card, pool)
    summary = pair_summary(model, card, pool) if pool else (0., 0., 0, 0., 0., 0., 0.)
    context, total, evidence = summary[0], summary[1], summary[2]
    weight = min(1., sum(pool.values()) / 8.) if total else 0.
    value = br.logistic(br.logit(base) + br.CONTEXT_STRENGTH * weight * context + br.FIT_STRENGTH * shift)
    served = model.card_tendency(card, pack, pick, pool)
    if not math.isclose(value, served, rel_tol=1e-9, abs_tol=1e-12):
        raise AssertionError('v6 component decomposition parity failure')
    return br.logit(base), shift, context, weight, served, total, evidence, summary[3:]


# --------------------------------------------------------------------------
# table assembly
# --------------------------------------------------------------------------

def source_hash(sid, draft):
    """The corpus's source_draft_hash (build_verified_trophy_corpus)."""
    return hashlib.sha256(f'{sid}|{draft}'.encode()).hexdigest()[:32]


def shadow_isolation(source_of, fold_of, aux_set, source):
    """(training draft or None, fold or -1, v6 component model index, aux model index) for one stored puzzle."""
    d = source_of.get(source)
    if d is None:
        return None, -1, FULL, FULL
    k = br.stable_fold(d, FOLDS)
    return d, k, (k if d in fold_of else FULL), (k if d in aux_set else FULL)


class Builder:
    def __init__(self, rules):
        self.rules = rules
        self.cards, self.index = [], {}
        self.rows = defaultdict(list)
        # Packed typed arrays, not Python lists: lists of float objects took
        # about four times the memory and lost the MOM runner (v2 and v3).
        self.cand = defaultdict(lambda: array('d'))
        self.cand['card'] = array('i')
        self.pool = array('i')
        self.cand_offsets, self.pool_offsets = [0], [0]
        self.drafts, self.draft_index = [], {}
        self.draft_time = {}                   # draft -> POSIX seconds (training and held-out drafts)
        self.training_end = float('nan')
        self.pending = defaultdict(list)       # aux model index -> [(first candidate, example)]

    def fill_aux(self, aux_index, aux):
        """Auxiliary all-drafter columns for every row scored by one aux model."""
        c = self.cand
        for start, ex in self.pending.pop(aux_index, ()):
            for i, n in enumerate(ex.candidates):
                values = (br.logit(aux.base_tendency(n, ex.raw_pack_number, ex.raw_pick_number)),) + \
                    (pair_summary(aux, n, ex.pool) if ex.pool else (0., 0., 0, 0., 0., 0., 0.))
                for name, v in zip(AUX_COLUMNS, values):
                    c[name][start + i] = v

    def card(self, name):
        if name not in self.index:
            self.index[name] = len(self.cards)
            self.cards.append(name)
        return self.index[name]

    def add(self, draft, cohort, split, phase, pick, ex, model, model_index, v6_support, aux_index, isolation=-1):
        names = tuple(ex.candidates)
        if ex.historical_pick not in names or len(set(names)) != len(names):
            raise ValueError('misaligned pick row')
        comp = [components(model, n, ex.raw_pack_number, ex.raw_pick_number, ex.pool) for n in names]
        tendency = [c[4] for c in comp]
        total = sum(tendency)
        support = tuple(max(t / total, 1e-300) for t in tendency)
        pool = tuple(n for n, k in ex.pool.items() for _ in range(k))
        row = Choice(draft, '2026-01-01T00:00:00Z', names, support, ((0.,) * 8,) * len(names),
                     names.index(ex.historical_pick))
        features = final.fit_features(row, pool, self.rules).features
        if draft not in self.draft_index:
            self.draft_index[draft] = len(self.drafts)
            self.drafts.append(draft)
        r = self.rows
        r['draft'].append(self.draft_index[draft])
        r['cohort'].append(COHORTS.index(cohort))
        r['split'].append(SPLITS.index(split))
        r['phase'].append(PHASES.index(phase))
        r['pick'].append(pick)
        r['chosen'].append(row.chosen)
        r['model'].append(model_index)
        r['aux_model'].append(aux_index)
        r['isolation'].append(isolation)
        c = self.cand
        for i, n in enumerate(names):
            c['card'].append(self.card(n))
            c['logit_base'].append(comp[i][0])
            c['shift'].append(comp[i][1])
            c['context'].append(comp[i][2])
            c['context_weight'].append(comp[i][3])
            c['pair_evidence_weight'].append(comp[i][5])
            c['pair_evidence_cards'].append(comp[i][6])
            for k, name in enumerate(('pair_max', 'pair_min', 'pair_pos', 'pair_neg')):
                c[name].append(comp[i][7][k])
            for name in AUX_COLUMNS:
                c[name].append(0.)
            c['v6_xf'].append(support[i])
            c['v6_reviewed'].append(v6_support[i] if v6_support else float('nan'))
            c['features'].extend(features[i][:6])
        self.pending[aux_index].append((self.cand_offsets[-1], ex))
        self.cand_offsets.append(len(c['card']))
        self.pool.extend(self.card(n) for n in pool)
        self.pool_offsets.append(len(self.pool))

    def write(self, path, models, groups, strengths):
        cards = self.cards
        colours = np.array([[colour_code(m.fit_colours.get(n)) if n in m.fit_colours else -1 for n in cards]
                            for m in models], dtype=np.int8)
        pips = np.zeros((len(cards), 5), dtype=np.int8)
        status = []
        for i, n in enumerate(cards):
            card = self.rules.get(n)
            pips[i] = [card.mandatory[j] if card.mandatory else 0 for j in range(5)]
            status.append(card.status)
        arrays = {
            'cards': np.array(cards, dtype=str), 'drafts': np.array(self.drafts, dtype=str),
            'draft_time': np.array([self.draft_time.get(d, np.nan) for d in self.drafts], dtype=float),
            'training_end_time': np.array(self.training_end, dtype=float),
            'card_group': np.array([groups[n] for n in cards], dtype=str),
            'card_strength': np.array([strengths.get(n, np.nan) if strengths else np.nan for n in cards]),
            'card_status': np.array(status, dtype=str), 'card_pips': pips, 'card_colours': colours,
            'cand_offsets': np.array(self.cand_offsets, dtype=np.int64),
            'pool_offsets': np.array(self.pool_offsets, dtype=np.int64),
            'pool_card': np.frombuffer(self.pool, dtype=np.int32),
        }
        for k, v in self.rows.items():
            arrays['row_' + k] = np.array(v, dtype=np.int32)
        for k, v in self.cand.items():
            a = np.frombuffer(v, dtype=np.int32 if k == 'card' else np.float64)
            arrays['cand_' + k] = a.reshape(-1, 6) if k == 'features' else a
        np.savez_compressed(path, **arrays)
        return arrays


def restricted_strengths(sid, manifest, holdout, end):
    """Model C from drafts started no later than `end`, games no later than `end`.

    Excludes the named holdout drafts and every other source that started
    after the training cutoff (audit finding); the game-time bound is moved
    from the validation start to the cutoff where games are timed.
    """
    import pool_aware_v7_outcome_strength as strength
    original_scan, original_manifest = strength.scan_drafts, strength.load_manifest

    def scan(*a, **k):
        sources, inconsistent = original_scan(*a, **k)
        return {d: v for d, v in sources.items() if d not in holdout and v[1] <= end}, inconsistent

    def manifest_until(path):
        m, windows, files = original_manifest(path)
        windows = dict(windows)
        windows['validation'] = (end + timedelta(microseconds=1), windows['validation'][1])
        return m, windows, files
    try:
        with mock.patch.object(strength, 'scan_drafts', scan), mock.patch.object(strength, 'load_manifest', manifest_until):
            values, _, evidence = strength.strength_table(sid, manifest)
        return values, evidence
    except strength.Unavailable as exc:
        return None, {'status': 'unavailable', 'reason': str(exc)}


def tables(sid, prior_folder, snapshot_path, snapshot_sha, output, phase='development', production=None,
           training_limit=None, validation=None, metadata_out=None, transfer_rows=None, fitted_cards=None):
    """Development: train = baseline + first 70% of residual, holdout = last 30%.

    Final (the single validation read): train = baseline + all residual,
    holdout = the validation window; game evidence ends before validation.
    """
    if phase not in TABLE_PHASES:
        raise ValueError('unknown table phase')
    transfer = transfer_rows is not None
    if transfer and (phase != 'shipped' or production is not None or not transfer_rows
                     or not fitted_cards or len(set(fitted_cards)) != len(fitted_cards)):
        raise ValueError('Traditional transfer requires held-out rows and the shipped card registry')
    if not transfer and fitted_cards is not None:
        raise ValueError('a frozen card registry belongs to transfer-only tables')
    started = time.monotonic()
    prior = rv.frozen_prior(prior_folder, sid)
    manifest = exp.directory(sid) / 'manifest.json'
    if sha256(snapshot_path) != snapshot_sha:
        raise ValueError('rarity snapshot digest mismatch')
    snap = read_json(snapshot_path)
    # Reviewed residual records: comparator v6 support and the shared split.
    e, o, metadata, _, prov, _, _, residual_windows = refit.prepare(sid, manifest, prior, 'residual')
    if metadata_out is not None:                   # card rules for the shadow report (local file)
        import pickle
        Path(metadata_out).parent.mkdir(parents=True, exist_ok=True)
        with open(metadata_out, 'wb') as h:
            pickle.dump(metadata, h, protocol=pickle.HIGHEST_PROTOCOL)
    for c, rs in (('elite', e), ('control', o)):
        if len(rs) != prior['fit'][c]['decisions']:
            raise ValueError('residual cohort parity failure ' + c)
    if phase == 'development':
        fit_split, test_split, split_info = stage.split(e, o)
        training_end = time_utc(split_info['cutoff_inclusive'])
        holdout = {r.source for c in test_split.values() for r, _, _ in c}
        reviewed = {(r.source, k): r for r, _, k in e + o}
        del fit_split, test_split
    elif phase == 'shadow':
        # Isolated production shadow (outside the single read): the read's own
        # training rows (baseline + all residual, game evidence ending before
        # the validation window), the stored Pack One puzzles, and no
        # validation or Traditional rows. Only the window dates are used; no
        # validation record is read.
        training_end = residual_windows['validation'][0] - timedelta(microseconds=1)
        holdout = set()
        reviewed = {(r.source, k): r for r, _, k in e + o}
        split_info = {'training': 'baseline + all residual (as the read)', 'holdout': 'stored Pack One puzzles only',
                      'game_evidence_end_exclusive': residual_windows['validation'][0].isoformat()}
        if production is None:
            raise ValueError('the shadow phase scores the stored puzzles')
    elif phase == 'shipped':
        # Shipped coefficients (protocol, "Shipped coefficients"): after the owner
        # accepts the read, the frozen recipe is refitted on baseline, residual
        # and validation together. Validation drafts become ordinary training
        # drafts (fold-assigned, game evidence through the validation window);
        # the stored puzzles are scored fold-isolated exactly as in the shadow.
        approval = require_shipped_refit_approved()
        ve, vo, _, _, vprov, _, _, vwindows = refit.prepare(sid, manifest, prior, 'validation')
        if vprov['phase'] != 'validation' or vprov['set'] != sid:
            raise ValueError('validation preparation identity failure')
        training_end = vwindows['validation'][1] - timedelta(microseconds=1)   # windows are [start, end)
        holdout = set()
        reviewed = {(r.source, k): r for r, _, k in e + o + ve + vo}
        validation_count = len(ve) + len(vo)
        split_info = {'training': 'baseline + all residual + validation (shipped coefficients)',
                      'holdout': 'stored Pack One puzzles only', 'owner_approval': approval,
                      'game_evidence_end_exclusive': vwindows['validation'][1].isoformat(),
                      'validation_decisions': {'elite': len(ve), 'control': len(vo)}}
        del ve, vo
        if production is None and not transfer:
            raise ValueError('the shipped phase scores the stored puzzles')
    else:
        # Single read: the coordinator (pool_aware_v7_joint_read.py) prepares the
        # validation and Traditional cohorts once; every contender uses them.
        if validation is None:
            raise ValueError('final tables require the single prepared validation read')
        ve, vo, vprov, vwindows = (validation[k] for k in ('elite', 'ordinary', 'provenance', 'windows'))
        if vprov['phase'] != 'validation' or vprov['set'] != sid:
            raise ValueError('validation preparation identity failure')
        training_end = vwindows['validation'][0] - timedelta(microseconds=1)
        holdout = {r.source for r, _, _ in ve + vo}
        reviewed = {(r.source, k): r for r, _, k in e + o + ve + vo}
        validation_count = len(ve) + len(vo)
        split_info = {'training': 'baseline + all residual', 'holdout': 'validation window',
                      'game_evidence_end_exclusive': vwindows['validation'][0].isoformat(),
                      'validation_decisions': {'elite': len(ve), 'control': len(vo)},
                      'validation_rows': 'built from the prepared records only (single read)'}
    del e, o
    # Archive choices are parsed for baseline and residual drafts only; in the
    # final phase validation rows come from the prepared records (single read).
    m, windows, files, cohort, cutoff = load_sources(sid, manifest, prior, PHASES[:3] if phase == 'shipped' else PHASES[:2])
    max_pick = 11 if sid == 'powered-cube' else 10
    split = {d: ('holdout' if d in holdout else 'train') for d in cohort}
    residual_sources = {s for s, _ in reviewed}
    if holdout - residual_sources or (not holdout and phase not in ('shadow', 'shipped')):
        raise ValueError('holdout split identity failure')
    if phase == 'final' and set(cohort) & holdout:
        raise ValueError('validation drafts must not enter the archive scan')
    # Residual and validation drafts enter only if the reviewed preparation kept them.
    cohort = {d: v for d, v in cohort.items() if v[0] == 'baseline' or d in residual_sources}
    limit_audit = None
    if training_limit is not None:
        # Cold-start study (development only): keep the earliest fraction of
        # training drafts (both cohorts, by draft time; ties kept together).
        # Counts, colour games and Model C all end at the last kept draft.
        # The holdout is unchanged, so results compare with full training.
        if phase != 'development' or not 0 < training_limit <= 1:
            raise ValueError('training limit is a development-only fraction in (0, 1]')
        train = sorted((v[2], d) for d, v in cohort.items() if split[d] == 'train')
        k = max(1, round(training_limit * len(train)))
        cut = train[k - 1][0]
        kept = {d for t, d in train if t <= cut}
        cohort = {d: v for d, v in cohort.items() if split[d] != 'train' or d in kept}
        training_end = min(training_end, cut)
        limit_audit = {'fraction': training_limit, 'training_drafts_full': len(train), 'training_drafts_kept': len(kept),
                       'kept_until': cut.isoformat()}
    strong_train = {d for d, v in cohort.items() if v[1] == 'strong' and split[d] == 'train'}
    pairs_by_draft, audit_all = read_examples(files['draft'], strong_train, False, 0, 0, 0)
    pack_min = min(x.raw_pack_number for xs in pairs_by_draft.values() for x in xs)
    pick_min = min(x.raw_pick_number for xs in pairs_by_draft.values() for x in xs)
    if pack_min not in (0, 1) or pick_min not in (0, 1):
        raise ValueError('invalid numbering')
    pairs = [(d, x) for d in sorted(pairs_by_draft) for x in pairs_by_draft[d]]
    del pairs_by_draft
    strong_ids = sorted({d for d, _ in pairs})
    with tempfile.TemporaryDirectory(prefix='v7-joint-games-') as work:
        games = Path(work) / 'training-games.csv.gz'
        game_audit = filter_games(files['games'], set(strong_ids), cohort, training_end, games)
        models = build_models(pairs, strong_ids, games, sid)
    del pairs
    fold_of = {d: br.stable_fold(d, FOLDS) for d in strong_ids}
    pack_one, audit_served = read_examples(files['draft'], set(cohort), True, 1 - pack_min, 1 - pick_min, 99)
    # Auxiliary Pack One counts from every training drafter (strong and ordinary).
    aux_ids = sorted(d for d in pack_one if split[d] == 'train')
    served = {d: [x for x in xs if x.raw_pick_number + 1 - pick_min <= max_pick] for d, xs in pack_one.items()}
    rules = parser.index(metadata)
    builder = Builder(rules)
    if transfer:
        for card in fitted_cards:
            builder.card(card)
    builder.draft_time.update({d: v[2].timestamp() for d, v in cohort.items()})
    builder.training_end = training_end.timestamp()
    audit = Counter()
    for d in sorted(served):
        row_phase, coh, _ = cohort[d]
        sp = split[d]
        mi = fold_of[d] if (coh == 'strong' and sp == 'train') else FULL
        if coh == 'strong' and sp == 'train' and d not in fold_of:
            raise ValueError('training strong draft missing from fold build')
        for ex in sorted(served[d], key=lambda x: x.raw_pick_number):
            pick = ex.raw_pick_number + 1 - pick_min
            if len(ex.candidates) < 2:
                audit['unusable_pack'] += 1
                continue
            if sum(ex.pool.values()) != pick - 1:
                audit['invalid_prior_length'] += 1
                continue
            rv_row = reviewed.get((d, pick))
            if row_phase in ('residual', 'validation'):
                if rv_row is None or tuple(rv_row.candidates) != tuple(ex.candidates):
                    raise ValueError('residual row parity failure')
                total = sum(rv_row.support)
                v6_support = [s / total for s in rv_row.support]
            else:
                v6_support = None
            ai = br.stable_fold(d, FOLDS) if sp == 'train' else FULL
            if not transfer:
                builder.add(d, coh, sp, row_phase, pick, ex, models[mi], mi, v6_support, ai)
            audit[f'{row_phase}_{coh}_{sp}'] += 1
    # Traditional validation (final phase only): the protocol scores Traditional
    # puzzles with the Premier model. Rows come from the pinned Traditional
    # archive's validation window, exactly as the reviewed retrofit reads them
    # (refit.traditional: same cohort cutoff, pick window and exclusions); the
    # v6 comparator is the Premier baseline v6 on the same rows.
    traditional_audit = None
    if phase == 'final':
        if validation['provenance']['baseline_cutoff'] != cutoff:
            raise ValueError('prepared validation cohort cutoff mismatch')
        # Validation rows: exactly the prepared Premier records, in their order.
        for coh, records in (('strong', ve), ('ordinary', vo)):
            for row, pool, k in records:
                names = list(row.candidates)
                ex = br.PickExample(row.source, pack_min, k - (1 - pick_min), names[row.chosen], names,
                                    dict(Counter(pool)))
                total = sum(row.support)
                builder.add(row.source, coh, 'holdout', 'validation', k, ex, models[FULL], FULL,
                            [x / total for x in row.support], FULL)
                builder.draft_time[row.source] = timestamp(row.event_time).timestamp()
                audit[f'validation_{coh}_holdout'] += 1
        del ve, vo
        traditional_audit, te, to = validation['traditional']
        for coh, records in (('strong', te), ('ordinary', to)):
            for row, pool, k in records:
                names = list(row.candidates)
                ex = br.PickExample('traditional:' + row.source, pack_min, k - (1 - pick_min),
                                    names[row.chosen], names, dict(Counter(pool)))
                total = sum(row.support)
                builder.add('traditional:' + row.source, coh, 'holdout', 'traditional', k, ex, models[FULL], FULL,
                            [x / total for x in row.support], FULL)
                audit[f'traditional_{coh}'] += 1
        del te, to

    # Read-only production shadow (final phase only): stored Pack One puzzles
    # scored as a strong drafter, fold-isolated from their source draft. Never fitted.
    production_audit = None
    if production is not None or transfer:
        if phase not in ('shadow', 'shipped'):
            raise ValueError('the production shadow belongs to the isolated shadow or shipped phase (not the read)')
        import pool_aware_v7_joint_production as prod
        if transfer:
            puzzles, production_audit = transfer_rows, {'source': 'Traditional archive', 'invalid_payload': 0}
        elif production[1] is None:
            # New set (issue #1728): its parents are not stored yet. They come
            # from the importer's own output, filtered exactly as the stored
            # membership (scripts/v7-new-set-parents.mjs), in the same row shape.
            puzzles, production_audit = prod.parent_rows(production[0], sid)
        else:
            connection_file, policy, _ = production
            import psycopg
            with psycopg.connect(Path(connection_file).read_text().strip(), autocommit=False,
                                 options='-c default_transaction_read_only=on -c statement_timeout=120000 '
                                         '-c application_name=packone-v7-joint-shadow') as conn:
                puzzles, production_audit = prod.puzzles(conn, read_json(policy), sid)
        # The model's pick window (picks 1-10, Cube 1-11; the training rows'
        # domain): later stored picks are reported, never scored by extrapolation.
        inside = [z for z in puzzles if z['pick'] <= max_pick]
        production_audit['outside_model_pick_window'] = len(puzzles) - len(inside)
        production_audit['scorable'] = len(inside)
        puzzles = inside
        if transfer and len(inside) != len(transfer_rows):
            raise ValueError('Traditional row outside the model pick window')
        if not transfer:
            prod.write_private(production[2], puzzles)
        # Fold isolation, as v6 serves: a puzzle whose source draft is a J
        # training draft is scored by the v6 components, the auxiliary counts
        # and (in the model's final fit) the J fit that exclude that draft's
        # fold. Other puzzles have no training source and use the full models.
        source_of = {source_hash(sid, d): d for d in served if split[d] == 'train'}
        aux_set = set(aux_ids)
        for i, z in enumerate(puzzles):
            ex = br.PickExample(f'puzzle:{i}', pack_min, z['pick'] - (1 - pick_min), z['trophy'], z['names'],
                                dict(Counter(z['pool'])))
            d, k, mi, ai = shadow_isolation(source_of, fold_of, aux_set, z.get('source_hash'))
            if transfer:
                if z['mode'] != 'TradDraft' or d is not None:
                    raise ValueError('Traditional transfer row matched a Premier training draft or an invalid event')
                support = None
            else:
                total = sum(z['support'])
                if total <= 0:
                    production_audit['invalid_payload'] += 1
                    continue
                support = [x / total for x in z['support']]
            builder.add(f'puzzle:{i}', 'strong', 'shadow', 'production', z['pick'], ex, models[mi], mi,
                        support, ai, k)
            audit['production_puzzles'] += 1
            audit['production_source_in_training' if d is not None else 'production_source_not_in_training'] += 1
            audit['production_source_strong_training'] += d in fold_of
        del puzzles
    # One auxiliary model at a time (memory): fold k excludes fold k's drafts
    # from every count and expectation, exactly as build_fold_training does.
    models = [SimpleNamespace(fit_colours=m.fit_colours) for m in models]   # free count stores
    aux_fold = {d: br.stable_fold(d, FOLDS) for d in aux_ids}
    for k in list(range(FOLDS)) + [FULL]:
        if transfer and k not in builder.pending:
            continue
        allowed = [d for d in aux_ids if k == FULL or aux_fold[d] != k]
        built = full_training([(d, x) for d in allowed for x in pack_one[d]], allowed)
        builder.fill_aux(k, br.OutOfFoldModel(built.counts, br.CountStore.empty()))
        del built
    if builder.pending:
        raise ValueError('rows without an auxiliary model')
    if transfer and builder.cards != fitted_cards:
        raise ValueError('a Traditional candidate or prior pick has no shipped card parameters')
    del pack_one
    expected = sum(1 for d, _ in reviewed if d in cohort)
    got = sum(v for k, v in audit.items() if k.startswith('residual_') or (phase == 'shipped' and k.startswith('validation_')))
    if got != expected:
        raise ValueError(f'residual decision parity failure {got} != {expected}')
    if phase == 'final' and audit['validation_strong_holdout'] + audit['validation_ordinary_holdout'] != validation_count:
        raise ValueError('validation row parity failure')
    if phase == 'shipped' and audit['validation_strong_train'] + audit['validation_ordinary_train'] != validation_count:
        raise ValueError('validation training row parity failure')
    strengths, strength_evidence = (None, {'status': 'not_applicable'}) if sid == 'powered-cube' else \
        restricted_strengths(sid, manifest, holdout, training_end)
    groups = {n: rarity.group_for(sid, n, metadata, snap['sets'][sid])[0] for n in builder.cards}
    output.mkdir(parents=True, exist_ok=True)
    arrays = builder.write(output / f'joint-tables-{sid}.npz', models, groups, strengths)
    report = {'protocol': PROTOCOL, 'schema': TABLES_SCHEMA, 'set': sid, 'phase': phase,
              'validation_opened': phase in ('final', 'shipped'), 'validation_in_training': phase == 'shipped',
              'release_allowed': False, 'code_sha256': sha256(SOURCE),
              'tables_sha256': sha256(output / f'joint-tables-{sid}.npz'),
              'provenance': {'sources': prov['sources'], 'windows': m['windows'], 'baseline_cutoff': cutoff,
                             'evidence_class': ((prior['provenance'].get('recovery') or {}).get('chronology') or {}).get(
                                 'classification', 'strict_game_time'),
                             'reviewed_prepare_sha256': prov['prepare_sha256']},
              'residual_split': split_info,
              'production_shadow': production_audit,
              'traditional': traditional_audit,
              'training_limit': limit_audit,
              'auxiliary_pair_counts': {'scope': 'Pack One picks of every training drafter (strong and ordinary)',
                                        'training_drafts': len(aux_ids), 'folds': 'build_replays.stable_fold(draft_id, 5)'},
              'folds': {'count': FOLDS, 'assignment': 'build_replays.stable_fold(draft_id, 5)',
                        'training_strong_drafts': len(strong_ids)},
              'rows': dict(audit), 'served_audit': dict(audit_served), 'all_pack_audit': dict(audit_all),
              'game_audit': game_audit, 'cards': len(builder.cards), 'candidates': int(arrays['cand_offsets'][-1]),
              'outcome_strength': strength_evidence if strengths is None else
              {'status': 'measured', 'cards': len(strengths), **{k: strength_evidence[k] for k in
               ('training_sources', 'counts', 'evidence_class') if k in strength_evidence}},
              'groups': dict(Counter(groups.values())),
              'runtime_seconds': round(time.monotonic() - started),
              'peak_rss_mb': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024}
    exp.write(output / f'joint-tables-{sid}.json', report)
    print(json.dumps({k: report[k] for k in ('set', 'rows', 'cards', 'candidates', 'folds', 'runtime_seconds', 'peak_rss_mb')}), flush=True)


def self_test():
    ex = [br.PickExample('d1', 0, 1, 'a', ['a', 'b', 'c'], {'b': 1}),
          br.PickExample('d1', 0, 0, 'b', ['b', 'c'], {}),
          br.PickExample('d2', 0, 1, 'c', ['a', 'c'], {'a': 1}),
          br.PickExample('d2', 0, 0, 'a', ['a', 'b'], {})]
    pairs = [(x.draft_id, x) for x in ex]
    f = full_training(pairs, {'d1', 'd2'})
    model = br.OutOfFoldModel(f.counts, br.CountStore.empty())
    n = 0
    for x in ex:
        for c in x.candidates:
            components(model, c, x.raw_pack_number, x.raw_pick_number, x.pool)
            n += 1
    assert colour_code(None) == -1 and colour_code(frozenset()) == 0 and colour_code(frozenset('WU')) == 3
    # Chronology: a training draft's game after the cutoff is dropped.
    with tempfile.TemporaryDirectory() as d:
        src, out = Path(d) / 'g.csv.gz', Path(d) / 'o.csv.gz'
        with gzip.open(src, 'wt', newline='') as h:
            w = csv.writer(h)
            w.writerow(['draft_id', 'game_time'])
            w.writerow(['a', '2026-01-02 00:00:00'])
            w.writerow(['a', '2026-01-09 00:00:00'])
            w.writerow(['b', '2026-01-02 00:00:00'])
        cohort = {'a': ('residual', 'strong', time_utc('2026-01-01 00:00:00'))}
        audit = filter_games(src, {'a'}, cohort, time_utc('2026-01-05 00:00:00'), out)
        assert audit['kept'] == 1 and audit['outside_game_time'] == 1, audit
    # fold isolation of shadow rows (source hash -> training draft -> fold)
    drafts = ['a1', 'b2', 'c3']
    src = {source_hash('ktk', d): d for d in drafts[:2]}
    fo = {'a1': br.stable_fold('a1', FOLDS)}
    d, k, mi, ai = shadow_isolation(src, fo, {'a1', 'b2'}, source_hash('ktk', 'a1'))
    assert d == 'a1' and k == fo['a1'] and mi == k and ai == k
    d, k, mi, ai = shadow_isolation(src, fo, {'a1', 'b2'}, source_hash('ktk', 'b2'))
    assert d == 'b2' and k == br.stable_fold('b2', FOLDS) and mi == FULL and ai == k   # ordinary training drafter
    assert shadow_isolation(src, fo, set(), source_hash('ktk', 'c3')) == (None, -1, FULL, FULL)
    assert shadow_isolation(src, fo, set(), None) == (None, -1, FULL, FULL)
    assert source_hash('ktk', 'x') == hashlib.sha256(b'ktk|x').hexdigest()[:32]
    # the shipped refit needs a recorded owner approval
    with tempfile.TemporaryDirectory() as d:
        cfg = Path(d) / 'c.json'
        for value, ok in (({'status': 'frozen'}, False), ({'status': 'frozen', 'shipped_refit': {'owner_approved': ' '}}, False),
                          ({'status': 'draft', 'shipped_refit': {'owner_approved': 'yes'}}, False),
                          ({'status': 'frozen', 'shipped_refit': {'owner_approved': '2026-12-03 approved'}}, True)):
            cfg.write_text(json.dumps(value))
            try:
                require_shipped_refit_approved(cfg)
                assert ok
            except SystemExit:
                assert not ok
    print(f'Joint table contracts passed: v6 decomposition parity on {n} candidates, colour coding, game-time cutoff.')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--set')
    p.add_argument('--prior', type=Path)
    p.add_argument('--snapshot', type=Path)
    p.add_argument('--snapshot-sha256')
    p.add_argument('--output', type=Path)
    p.add_argument('--phase', choices=TABLE_PHASES, default='development')
    p.add_argument('--training-limit', type=float, help='development cold-start study: earliest fraction of training drafts')
    p.add_argument('--connection-file', type=Path, help='shadow phase only: read-only production shadow')
    p.add_argument('--policy', type=Path, help='pinned production membership policy')
    p.add_argument('--parent-rows', type=Path,
                   help='shipped phase, new set only: parent rows from v7-new-set-parents.mjs (private)')
    p.add_argument('--private-output', type=Path, help='local-only puzzle identity map; never upload')
    p.add_argument('--metadata-output', type=Path, help='shadow phase: card metadata for the shadow report')
    a = p.parse_args()
    if a.self_test:
        self_test()
        return
    if a.connection_file and a.parent_rows:
        p.error('use --connection-file or --parent-rows, not both')
    production = ((a.connection_file, a.policy, a.private_output) if a.connection_file else
                  (a.parent_rows, None, a.private_output) if a.parent_rows else None)
    tables(a.set, a.prior, a.snapshot, a.snapshot_sha256, a.output, a.phase, production, a.training_limit,
           metadata_out=a.metadata_output)


if __name__ == '__main__':
    main()
