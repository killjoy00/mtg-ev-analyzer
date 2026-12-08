#!/usr/bin/env python3
"""Enumerate every official Premier Draft trophy, independently of replay samples.

Outputs immutable additional puzzles and a disposition for EVERY source trophy.
Model training is versioned, broad-elite, and five-fold held out; trophy output is not.
Raw archives/checkpoints stay under generated/. The loader never changes old puzzles.
"""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from contextlib import contextmanager
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import time
import urllib.request
import urllib.error

from build_replays import (CountStore, OutOfFoldModel, DraftSkill, MODEL_VERSION,
    ISOLATED_MODEL_VERSION, stable_fold, build_colour_table,
    build_colour_tables_by_fold, build_fold_training,
    select_strong_drafts, parse_example, candidate_columns, pool_columns,
    render_replay, parse_rate_bucket, parse_games_lower_bound, slugify)
from backfill_legacy_sets import arena_rank_proxy, arena_rank_tier, _game_order
from fetch_card_metadata import aliases, fetch_named, metadata_for_alias, verify_stardates_art
from set_policy import supported_set, require_supported_set
from premier_archive import COMBINED_FORMAT, is_combined_premier, select_premier_rows
from model_training import V4_MODEL, V5_MODEL, UNCAPPED_MODELS, ALL_QUALIFIED, colour_policy, training_cap as resolve_training_cap, validate_training_manifest
from importer_identity import importer_identity

ROOT = Path(__file__).resolve().parents[1]
# While v7 is served this is the v10/v6 parent identity (scripts/importer_identity.py).
VERSION, CONTEXT_MODEL_VERSION = importer_identity()
COLOUR_POLICY = colour_policy(CONTEXT_MODEL_VERSION)
IMPORT_VERSION = 'all-premier-trophies-v1'
# Frozen v4 keeps its historical sample. The separately versioned v5 and v6
# corpora always use the complete unchanged behavior-training cohort.
TRAINING_DRAFT_CAP = None if CONTEXT_MODEL_VERSION in UNCAPPED_MODELS else 5000
SOURCE_PAGE = 'https://www.17lands.com/public_datasets'
SOURCE_CATALOG = 'https://www.17lands.com/api/public_datasets'
BASE = 'https://17lands-public.s3.amazonaws.com/analysis_data'
CURRENT_ARCHIVE_BASE = 'https://data.17landscapes.com/analysis_data'
ARCHIVE_BASES = (BASE, CURRENT_ARCHIVE_BASE)
USER_AGENT = 'PackOne-Trophy-Import/2.0 (https://github.com/killjoy00/mtg-ev-analyzer)'


def encoded(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()


_DECISION_NAMESPACE_FIELDS = frozenset({'puzzle_id', 'source_snapshot_id'})


def decision_semantics(value):
    """Canonical gameplay payload without snapshot-local identity fields."""
    return {key: item for key, item in value.items() if key not in _DECISION_NAMESPACE_FIELDS}


def decision_semantics_digest(values):
    """Stable digest for rebuild parity independent of snapshot/ID namespace."""
    h = hashlib.sha256()
    for payload in sorted(encoded(decision_semantics(value)) for value in values):
        h.update(payload)
        h.update(b'\n')
    return h.hexdigest()


def read_gzip_jsonl(path):
    with gzip.open(path, 'rt', encoding='utf-8') as handle:
        return [json.loads(line) for line in handle if line.strip()]


def verify_rebuild_determinism(sid, previous, rebuilt):
    """Fail closed when identical importer inputs change decision semantics."""
    before = decision_semantics_digest(previous)
    after = decision_semantics_digest(rebuilt)
    if before != after:
        raise ValueError(
            f'{sid}: unchanged source/model rebuild changed decision payload semantics '
            f'({before} != {after})')
    return after


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''): h.update(chunk)
    return h.hexdigest()


def atomic_json(path, value):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp'); temp.write_bytes(encoded(value)); temp.replace(path)


def request(url, method='GET'):
    if not url.startswith(tuple(base + '/' for base in ARCHIVE_BASES) +
                          ('https://www.17lands.com/', 'https://api.scryfall.com/')):
        raise ValueError('Unapproved source host')
    headers = {'User-Agent': USER_AGENT, 'Accept': 'application/json,*/*'}
    try:
        return urllib.request.urlopen(urllib.request.Request(url, method=method, headers=headers), timeout=90)
    except urllib.error.HTTPError as error:
        if error.code not in (403, 404) or not url.startswith(BASE + '/'):
            raise
        error.close()
    # The current host serves the same archive paths. Frozen callers still
    # compare the downloaded bytes against the original source pins.
    migrated_url = CURRENT_ARCHIVE_BASE + url[len(BASE):]
    return urllib.request.urlopen(urllib.request.Request(migrated_url, method=method, headers=headers), timeout=90)


def premier_sources(rows):
    result = {}
    unavailable = []
    if not isinstance(rows, list):
        raise ValueError('Public dataset catalog must contain a list of datasets')
    # 17Lands publishes some sets only as a combined Premier pair that also
    # holds Contender rows. Use it only when the set has no PremierDraft row;
    # the importer then reads its PremierDraft rows (premier_archive.py).
    standalone = {row['expansion'] for row in rows if isinstance(row, dict) and row.get('event_type') == 'PremierDraft'}
    for row in rows:
        combined = row['event_type'] == COMBINED_FORMAT and row['expansion'] not in standalone
        if row['event_type'] != 'PremierDraft' and not combined:
            continue
        label = row['expansion']
        expansion = 'Cube_-_Powered' if label == 'Powered Cube' else label
        sid = 'powered-cube' if expansion == 'Cube_-_Powered' else expansion.lower()
        if not supported_set(label) or not supported_set(sid):
            continue
        if not re.fullmatch(r'[a-z0-9-]{2,40}', sid):
            raise ValueError('Unexpected Premier expansion')
        urls = row['urls']
        if not urls.get('draft'):
            unavailable.append({'expansion': label, 'reason': 'no_public_draft_archive'})
            continue
        source = {'expansion': expansion}
        for kind in ('draft', 'game'):
            url = urls.get(kind)
            if url:
                path = f'/{kind}_data/{kind}_data_public.{expansion}.{COMBINED_FORMAT if combined else "PremierDraft"}.csv.gz'
                if url not in {base + path for base in ARCHIVE_BASES}:
                    raise ValueError(f'{sid}: unexpected Premier {kind} archive URL')
                source[kind] = url
        if sid in result and result[sid] != source:
            raise ValueError('Duplicate environment identity')
        result[sid] = source
    if not result:
        raise ValueError('No Premier archives discovered')
    return result, unavailable


def discover():
    with request(SOURCE_CATALOG) as response:
        sources, unavailable = premier_sources(json.load(response))
    ready = {sid: source for sid, source in sources.items() if 'game' in source}
    return ready, {'page': SOURCE_PAGE, 'catalog': SOURCE_CATALOG,
                   'unavailable': unavailable, 'archives': sources}


def archive(url, path, refresh=False):
    """Validate cached bytes; resume completed archives only, never partial downloads."""
    path = Path(path); meta_path = path.with_suffix(path.suffix + '.json')
    with request(url, 'HEAD') as r:
        remote = {'url': url, 'etag': r.headers.get('ETag'), 'last_modified': r.headers.get('Last-Modified'), 'compressed_bytes': int(r.headers.get('Content-Length', 0))}
    if not refresh and path.exists() and meta_path.exists():
        old = json.loads(meta_path.read_text())
        if all(old.get(k) == remote[k] for k in remote) and path.stat().st_size == remote['compressed_bytes'] and digest(path) == old['sha256']:
            return old
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.part')
    for attempt in range(3):
        try:
            with request(url) as r, temp.open('wb') as out:
                if r.headers.get('ETag') != remote['etag']: raise ValueError('Archive changed during download')
                for chunk in iter(lambda: r.read(1024*1024), b''): out.write(chunk)
            if remote['compressed_bytes'] and temp.stat().st_size != remote['compressed_bytes']: raise ValueError('Truncated archive')
            remote['sha256'] = digest(temp); temp.replace(path); atomic_json(meta_path, remote)
            return remote
        except Exception:
            if attempt == 2: raise
            time.sleep(1 + attempt)


@contextmanager
def csv_bytes(path):
    # Some old .csv.gz files actually contain a tar archive. Do not parse its header as CSV.
    with gzip.open(path, 'rb') as gz:
        tarred = gz.peek(512)[257:262] == b'ustar'
    if tarred:
        with tarfile.open(path, mode='r|gz') as tar:
            for member in tar:
                if member.isfile() and member.name.endswith('.csv'):
                    yield tar.extractfile(member)
                    return
            raise ValueError('No CSV in legacy archive')
    else:
        with gzip.open(path, 'rb') as handle: yield handle


def rows(path, wanted=None):
    """Skip unneeded draft IDs before parsing wide card columns."""
    with csv_bytes(path) as f:
        header = next(csv.reader([f.readline().decode('utf-8-sig')]))
        index = header.index('draft_id')
        for line in f:
            if not line.strip(): continue
            if wanted is not None:
                prefix = line.split(b',', index+1)
                if prefix[index].strip(b'"').decode() not in wanted: continue
            values = next(csv.reader([line.decode()]))
            if len(values) != len(header): raise ValueError('Malformed archive row')
            row = dict(zip(header, values))
            if wanted is not None and row['draft_id'] not in wanted: raise ValueError('Unsupported draft ID prefix')
            yield row


def scan_metadata(path, *, compare_losses=True):
    """Read all draft IDs, outcome and skill; no output/replay/training cap here."""
    drafts = {}; count = 0; conflicts = set()
    with csv_bytes(path) as f:
        header = next(csv.reader([f.readline().decode('utf-8-sig')]))
        modern = header[:9] == ['expansion','event_type','draft_id','draft_time','rank','event_match_wins','event_match_losses','pack_number','pick_number'] and header[-2:] == ['user_n_games_bucket','user_game_win_rate_bucket']
        for line in f:
            if not line.strip(): continue
            count += 1
            if modern:
                prefix = line.split(b',', 9); tail = line.rsplit(b',', 2)
                row = dict(zip(header[:9], (x.decode().strip('"') for x in prefix[:9])))
                row.update(zip(header[-2:], (x.decode().strip().strip('"') for x in tail[-2:])))
            else:
                values = next(csv.reader([line.decode()]))
                if len(values) != len(header): raise ValueError('Malformed source row')
                row = dict(zip(header, values))
            if row.get('event_type') != 'PremierDraft': raise ValueError('Non-Premier draft in archive')
            did = row['draft_id']
            item = {'wins': int(float(row['event_match_wins'] or -1)),
                    'losses': int(float(row['event_match_losses'])) if row.get('event_match_losses') else None,
                    'games': parse_games_lower_bound(row.get('user_n_games_bucket')),
                    'rate': parse_rate_bucket(row.get('user_game_win_rate_bucket'))}
            identity=('wins','losses','games','rate') if compare_losses else ('wins','games','rate')
            if did in drafts and any(drafts[did].get(k)!=item.get(k) for k in identity): conflicts.add(did)
            else: drafts[did] = item
    return drafts, header, count, conflicts


def legacy_skills(path, wanted):
    earliest = {}
    for i, row in enumerate(rows(path, wanted)):
        order = _game_order(row, i)
        did = row['draft_id']
        if did not in earliest or order < earliest[did][0]:
            earliest[did] = (order, {'rank': arena_rank_tier(row.get('rank')), 'games': parse_games_lower_bound(row.get('user_n_games_bucket'))})
    return {did: value for did, (_, value) in earliest.items()}


def eligible_trophies(drafts, cutoff, legacy=False, conflicts=()):
    result = {}; rejected = {}
    for did, d in drafts.items():
        if d['wins'] != 7: continue
        if did in conflicts: rejected[did] = 'inconsistent_source_metadata'
        elif d.get('losses') is not None and d['losses'] not in (0, 1, 2): rejected[did] = 'invalid_premier_trophy_outcome'
        elif (d.get('games') or 0) < 100: rejected[did] = 'experience_unverified_or_below_100'
        elif legacy and d.get('rank') not in ('diamond','mythic'): rejected[did] = 'rank_unverified_or_below_diamond'
        elif not legacy and (d.get('rate') is None or d['rate'] < cutoff): rejected[did] = 'win_rate_unverified_or_below_cutoff'
        else: result[did] = d
    return result, rejected


def collect_legacy_v3(path, training_ids, output_ids, header):
    """Reproduce the frozen v3 subtraction path; never use for new scoring.

    This intentionally preserves issue #164's historical construction so
    published v3 evidence remains reproducible. Production candidate code must
    call collect_isolated().
    """
    all_counts = CountStore.empty(); folds = [CountStore.empty() for _ in range(5)]
    output = defaultdict(list); invalid = Counter(); picks = 0
    # Training examples from drafts that will NOT be served. A served puzzle's
    # own deck must not inform the colour table that scores it.
    colour_examples = []
    training_examples = []
    pack_cols, pool_cols = candidate_columns(header), pool_columns(header)
    if not pack_cols or not pool_cols: raise ValueError('Missing pack or pool columns')
    for row in rows(path, training_ids | output_ids):
        did = row['draft_id']; example = parse_example(row, pack_cols, pool_cols)
        if example is None:
            if did in output_ids: invalid[did] += 1
            continue
        if did in training_ids:
            all_counts.observe(example); folds[stable_fold(did, 5)].observe(example); picks += 1
            training_examples.append((did, example))
            if did not in output_ids:
                colour_examples.append((did, example))
        if did in output_ids and example.raw_pack_number == 0 and example.raw_pick_number <= 11:
            output[did].append(example)
    # Second pass for the stage anchor: the base rates it sums are only defined
    # once counting has finished.
    base = OutOfFoldModel(all_counts, CountStore.empty())
    memo = {}

    def base_of(card, pack, pick):
        key = (card, pack, pick)
        value = memo.get(key)
        if value is None:
            value = base.base_tendency(card, pack, pick); memo[key] = value
        return value

    for did, example in training_examples:
        all_counts.observe_expected(example, base_of)
        folds[stable_fold(did, 5)].observe_expected(example, base_of)
    return all_counts, folds, output, invalid, picks, colour_examples


def collect_isolated(path, training_ids, output_ids, header, folds=5):
    """Candidate v4 collector: held IDs are removed before any model statistic."""
    output = defaultdict(list); invalid = Counter(); picks = 0
    colour_examples = []; training_examples = []
    pack_cols, pool_cols = candidate_columns(header), pool_columns(header)
    if not pack_cols or not pool_cols:
        raise ValueError('Missing pack or pool columns')

    wanted = set(training_ids) | set(output_ids)
    for row in rows(path, wanted):
        did = row['draft_id']; example = parse_example(row, pack_cols, pool_cols)
        if example is None:
            if did in output_ids:
                invalid[did] += 1
            continue
        if did in training_ids:
            training_examples.append((did, example)); picks += 1
            # Retain observations until the per-fold builder removes held IDs.
            # A served draft can train other folds, but never its own grader.
            colour_examples.append((did, example))
        if did in output_ids and example.raw_pack_number == 0 and example.raw_pick_number <= 11:
            output[did].append(example)

    fold_training = build_fold_training(training_examples, set(training_ids), folds)
    return fold_training, output, invalid, picks, colour_examples


def trajectory(examples, last_pick):
    """Return only a contiguous, source-verified prefix; never invent a missing card."""
    if any(p.raw_pack_number != 0 for p in examples): return [], [], 'non_first_pack'
    ordered = sorted(examples, key=lambda p:p.raw_pick_number)
    if not ordered: return [], [], 'missing_opening_trajectory'
    first = ordered[0].raw_pick_number
    if first not in (0,1): return [], [], 'missing_opening_trajectory'
    prior = []
    if first == 1:
        initial = ordered[0].pool
        if sum(initial.values()) != 1: return [], [], 'invalid_initial_pool'
        prior = [next(iter(initial))]
    initial = list(prior); valid = []; reason = None
    for p in ordered:
        if p.raw_pick_number >= last_pick: break
        if p.raw_pick_number != len(prior): reason = 'trajectory_gap_or_duplicate'; break
        if dict(Counter(prior)) != p.pool: reason = 'trajectory_pool_mismatch'; break
        if p.historical_pick not in p.candidates or len(p.candidates) != len(set(p.candidates)):
            reason = 'invalid_candidates'; break
        valid.append(p); prior.append(p.historical_pick)
    if len(prior) < last_pick and reason is None: reason = 'incomplete_later_trajectory'
    return valid, initial, reason


def metadata(root, set_id=None):
    """Seed display metadata from the requested environment, never an arbitrary other set."""
    supplemental = json.loads((root/'corpus/draft-run/card-images.json').read_text())
    result = {}
    shard_root = root/'data'/set_id/'shards' if set_id else root/'data'
    paths = sorted(shard_root.glob('*.json')) if set_id else sorted(shard_root.glob('*/shards/*.json'))
    for path in paths:
        for replay in json.loads(path.read_text()).get('replays', []):
            for pick in replay['picks']:
                for c in pick['candidates']:
                    c = {**supplemental.get(c['id'], {}), **c}
                    if c.get('image_url','').startswith('https://'):
                        result[c['name']] = {k:v for k,v in c.items() if k in ('image_url','mana_cost','rarity','type_line','display_faces')}
    return result


def resolve_images(names, known, cache_path, preferred_set=None):
    # Invalidate caches created before draft bonus-sheet source selection.
    cache_policy = f"draft-booster-base-v1-faces:{preferred_set or 'global'}"
    raw_cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    cache = {
        k:v for k,v in raw_cache.items()
        if k != '__packone_cache_policy__' and v
    } if raw_cache.get('__packone_cache_policy__') == cache_policy else {}
    # Current environment shards are the normalized checked-in/R2 source of
    # truth. A retained per-build cache may fill gaps but must never override
    # fresher environment-scoped metadata. Unversioned or differently scoped
    # caches are ignored so an old cross-set image cannot survive a code change.
    known = {**cache, **known}
    for name in sorted(name for name in names if not (known.get(name, {}).get('image_url', '').startswith('https://') and known.get(name, {}).get('type_line'))):
        # Resolve all printings for the exact card identity and pick deterministic
        # main readable art; never accept Scryfall's arbitrary default printing.
        time.sleep(.15)
        card = fetch_named(name, preferred_set)
        value = metadata_for_alias(card, name) if card else None
        if value and value.get('image_url','').startswith('https://'):
            value = {k:v for k,v in value.items() if k != 'name'}
            known[name] = value
            cache[name] = value
        else:
            cache[name] = None
        atomic_json(cache_path, {'__packone_cache_policy__':cache_policy, **cache})
    if preferred_set == "trk":
        verify_stardates_art(names, known)
    return known

def write_gzip_jsonl(path, values):
    temp = path.with_suffix(path.suffix+'.tmp')
    with temp.open('wb') as raw, gzip.GzipFile(fileobj=raw, mode='wb', mtime=0, filename='') as f:
        for value in values: f.write(encoded(value)+b'\n')
    temp.replace(path)


def check_training_cap(sid, training_cap, published_decisions):
    """Refuse a cap change that would leave one corpus scored by two models.

    Puzzles already published keep the probabilities they were first scored
    with, so a different cap reaches only decisions added afterwards while every
    row still reports one model_version. Re-scoring needs a corpus version bump.
    """
    if published_decisions and training_cap != TRAINING_DRAFT_CAP:
        raise ValueError(f'{sid}: training cap {training_cap} differs from the published baseline cap {TRAINING_DRAFT_CAP}; {published_decisions} existing decisions would keep their original scores. Bump the corpus version and regenerate instead of mixing models.')


HISTORICAL_FROZEN_SETS = frozenset({'stx', 'mid', 'vow'})
LEGACY_SCHEMA_SETS = HISTORICAL_FROZEN_SETS


def select_import_sets(sources, requested='all', allow_historical_frozen=False):
    """Choose prospective imports without silently rebuilding frozen history.

    --sets all is always prospective and excludes the historical-frozen sets.
    Reproducibility work must name a frozen set explicitly and opt in.
    """
    if requested == 'all':
        return [sid for sid in sources if sid not in HISTORICAL_FROZEN_SETS]
    ids = [sid.strip() for sid in requested.split(',') if sid.strip()]
    if not ids:
        raise ValueError('No sets requested')
    if any(sid not in sources for sid in ids):
        raise ValueError('Requested set needs both official Premier archives')
    ids = list(dict.fromkeys(ids))
    frozen = [sid for sid in ids if sid in HISTORICAL_FROZEN_SETS]
    if frozen and not allow_historical_frozen:
        raise ValueError(
            'Historical-frozen sets may not be rebuilt into first-class snapshots: '
            + ','.join(frozen)
            + '. Use --allow-historical-frozen-rebuild only for explicit reproducibility work.')
    return ids


def classify_source_schema(header, sid):
    # MID/VOW predate the draft-data rank/skill columns. Their rank and prior
    # games are recovered from the pinned game_data archive before eligibility
    # is evaluated, so requiring raw draft_data.rank here rejects the authorized
    # historical schema before that fail-closed join can run.
    required = {'expansion','event_type','draft_id','draft_time','event_match_wins','pack_number','pick_number'}
    if not required.issubset(header):
        raise ValueError(f'{sid}: unknown Draft schema; required identity/outcome columns missing')
    if {'rank','user_n_games_bucket','user_game_win_rate_bucket'}.issubset(header):
        return 'premier-modern-skill-buckets-v1'
    if sid in LEGACY_SCHEMA_SETS:
        return 'premier-historical-arena-rank-v1'
    raise ValueError(f'{sid}: unknown Draft schema; modern skill columns missing and legacy mode is not allowed')

def source_snapshot_identity(sid, schema_version, source, skill_source):
    return hashlib.sha256(encoded({
        'set_id': sid,
        'event_type': 'PremierDraft',
        'corpus_version': VERSION,
        'schema_version': schema_version,
        'draft_sha256': source['sha256'],
        'game_sha256': skill_source['sha256'],
        'import_version': IMPORT_VERSION,
        'model_version': CONTEXT_MODEL_VERSION,
    })).hexdigest()

def input_signature(root, source, skill_source, baseline, manifest, training_cap):
    return hashlib.sha256(encoded({
        'corpus_version': VERSION, 'source': source, 'skill_source': skill_source,
        'importer': digest(__file__), 'model': digest(root/'scripts/build_replays.py'),
        'colour_dependencies': {name: digest(root/'scripts'/name) for name in
                                ['deck_fit.py', 'card_outcomes.py', 'eval_model.py']},
        'legacy_model': digest(root/'scripts/backfill_legacy_sets.py'),
        'images': digest(root/'corpus/draft-run/card-images.json'),
        'baseline': baseline, 'manifest': manifest, 'training_cap': training_cap,
        'model_version': CONTEXT_MODEL_VERSION,
        'training_policy': digest(root/'scripts/model_training.py'),
    })).hexdigest()


def reusable_checkpoint(directory, old, signature, draft_url, game_url):
    """Verify completed outputs and unchanged remote objects without raw archives.

    Source SHA256s remain in the hashed input description. ETag, byte length,
    and modification time must still match the official archive objects. Missing
    or changed metadata forces the normal download-and-hash path.
    """
    if old.get('input_signature') != signature:
        return False
    for key, filename in [('puzzle_file', 'puzzles.jsonl.gz'), ('ledger_file', 'trophies.jsonl.gz')]:
        path = directory/filename
        if old.get(key) != filename or not path.exists() or digest(path) != old.get(key+'_sha256'):
            return False
    for key, url in [('source_archive', draft_url), ('skill_source', game_url)]:
        source = old.get(key, {})
        if source.get('url') != url or not all(source.get(k) for k in ['etag', 'last_modified', 'compressed_bytes', 'sha256']):
            return False
        with request(url, 'HEAD') as response:
            current = {'etag': response.headers.get('ETag'),
                       'last_modified': response.headers.get('Last-Modified'),
                       'compressed_bytes': int(response.headers.get('Content-Length', 0))}
        if any(source.get(k) != value for k, value in current.items()):
            return False
    return True


def premier_views(sid, expansion, directory, draft_path, game_path, source, skill_source):
    """PremierDraft-only copies of a combined pair; the raw files stay unchanged."""
    views = []
    for raw, info, name in ((draft_path, source, 'draft.premier.csv.gz'), (game_path, skill_source, 'games.premier.csv.gz')):
        if digest(raw) != info['sha256']:
            raise ValueError(f'{sid}: combined archive changed after download')
        view = directory/name
        counts = select_premier_rows(raw, view, expansion)
        views.append((view, {**info, 'archive_format': COMBINED_FORMAT, 'archive_event_rows': counts}))
    return views[0][0], views[1][0], views[0][1], views[1][1]


def verify_source_pin(sid, source, skill_source, pin):
    """A cached checkpoint must meet the same frozen-source gate as a new build."""
    for key, actual in [('source_archive', source), ('skill_source', skill_source)]:
        expected = pin[key]
        for field in ('url', 'sha256', 'etag', 'compressed_bytes', 'last_modified'):
            if not expected.get(field) or actual.get(field) != expected[field]:
                raise ValueError(f'{sid}: pinned {key} {field} changed; refusing source refresh')


def build_set(sid, output_dir, refresh=False, discovered_expansion=None, training_cap=TRAINING_DRAFT_CAP, *, source_pin=None, archive_urls=None):
    training_cap = resolve_training_cap(CONTEXT_MODEL_VERSION, training_cap)
    require_supported_set(sid)
    if discovered_expansion: require_supported_set(discovered_expansion)
    started = time.monotonic(); root = ROOT; directory = Path(output_dir)/sid; directory.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((root/'corpus/draft-run/catalog.json').read_text())
    base_entry = next((s for s in catalog['sets'] if s['id']==sid), None)
    if base_entry and catalog.get('corpus_version') == VERSION and catalog.get('model_version') != CONTEXT_MODEL_VERSION:
        raise ValueError(
            f'{sid}: corrected model {CONTEXT_MODEL_VERSION} cannot be written into '
            f'published corpus {catalog.get("corpus_version")} whose baseline is '
            f'{catalog.get("model_version")}. Build and validate a separately versioned '
            'corpus before importing corrected puzzles.')
    manifest_path = root/'data'/sid/'manifest.json'
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    expansion = discovered_expansion or manifest.get('source',{}).get('archive_expansion') or sid.upper()
    if source_pin is not None:
        url = source_pin['source_archive']['url']
        game_url = source_pin['skill_source']['url']
    elif archive_urls is None:
        url = f'{BASE}/draft_data/draft_data_public.{expansion}.PremierDraft.csv.gz'
        game_url = f'{BASE}/game_data/game_data_public.{expansion}.PremierDraft.csv.gz'
    else:
        url, game_url = archive_urls['draft'], archive_urls['game']
    completed = directory/'manifest.json'
    if not refresh and completed.exists():
        old = json.loads(completed.read_text())
        if source_pin:
            verify_source_pin(sid, old.get('source_archive', {}), old.get('skill_source', {}), source_pin)
        signature = input_signature(root, old.get('source_archive'), old.get('skill_source'), base_entry, manifest, training_cap)
        if reusable_checkpoint(directory, old, signature, url, game_url):
            print(f'{sid}: complete checkpoint reused; both source objects unchanged', flush=True)
            return old
    path = directory/'draft.csv.gz'; source = archive(url, path, refresh)
    game_path = directory/'games.csv.gz'
    if is_combined_premier(url) != is_combined_premier(game_url):
        raise ValueError(f'{sid}: draft and game archives must both be combined or both PremierDraft')
    with csv_bytes(path) as f: header=next(csv.reader([f.readline().decode('utf-8-sig')]))
    schema_version = classify_source_schema(header, sid)
    legacy = schema_version == 'premier-historical-arena-rank-v1'
    # Game data was fetched only for legacy sets, to recover skill. Every set
    # needs it now: the colour table is estimated from which cards reached a
    # deck, and building without one silently ships a model with no colour term.
    skill_source = archive(game_url, game_path, refresh)
    if source_pin:
        verify_source_pin(sid, source, skill_source, source_pin)
    if is_combined_premier(url):
        # Read only PremierDraft rows. Provenance and snapshot identity keep the
        # raw publisher URL and SHA-256; the row counts are recorded alongside.
        path, game_path, source, skill_source = premier_views(sid, expansion, directory, path, game_path, source, skill_source)
    snapshot_id = source_snapshot_identity(sid, schema_version, source, skill_source)
    signature = input_signature(root, source, skill_source, base_entry, manifest, training_cap)
    previous_decisions = None
    if completed.exists():
        previous = json.loads(completed.read_text())
        previous_file = directory / previous.get('puzzle_file', 'puzzles.jsonl.gz')
        if (previous.get('input_signature') == signature and previous_file.exists()
                and digest(previous_file) == previous.get('puzzle_file_sha256')):
            previous_decisions = read_gzip_jsonl(previous_file)
    if not refresh and completed.exists():
        old = json.loads(completed.read_text())
        if old.get('input_signature') == signature and all((directory/old[k]).exists() and digest(directory/old[k]) == old[k+'_sha256'] for k in ['puzzle_file','ledger_file']):
            print(f'{sid}: complete checkpoint reused', flush=True); return old
    drafts, header, source_rows, conflicts = scan_metadata(path)
    if legacy:
        skills = legacy_skills(game_path, set(drafts))
        for did, item in drafts.items(): item.update(skills.get(did, {}))
        training_skills = {did:DraftSkill(arena_rank_proxy(d.get('rank'),did),d['games']) for did,d in drafts.items() if d.get('rank') and d.get('games') is not None and did not in conflicts}
    else: training_skills = {did:DraftSkill(d['rate'],d['games']) for did,d in drafts.items() if d['rate'] is not None and d['games'] is not None and did not in conflicts}
    experienced = {did:s for did,s in training_skills.items() if s.games_lower_bound>=100}
    training = []; cutoff = None
    if len(experienced)>=5:
        training, calculated, _ = select_strong_drafts(training_skills,100,.15,training_cap)
        cutoff = None if legacy else max(.6,calculated,manifest.get('cohort',{}).get('win_rate_cutoff',0))
    qualified_training, _, _ = select_strong_drafts(training_skills,100,.15,None)
    if CONTEXT_MODEL_VERSION in UNCAPPED_MODELS and set(training) != set(qualified_training):
        raise ValueError(f'{sid}: {CONTEXT_MODEL_VERSION} omitted qualified behavior-training evidence')
    if source_pin and not source_pin.get('source_refresh_authorized') and cutoff != source_pin.get('win_rate_cutoff'):
        raise ValueError(f'{sid}: pinned qualification cutoff changed')
    qualified, rejected = eligible_trophies(drafts, cutoff or .6, legacy, conflicts)
    old_rows = json.loads(gzip.decompress((root/'corpus/draft-run'/f'{sid}.json.gz').read_bytes())) if base_entry else []
    # A baseline written under a different corpus version is a SUPERSEDED
    # corpus, not a broken one. Its puzzle ids were hashed with that version, so
    # none of them can match under this one - re-verifying against it would fail
    # every decision and reusing its payloads would put two models in one corpus
    # under a single label. Both are wrong; the right answer is to rebuild.
    #
    # This is what makes a version bump a real regeneration instead of a no-op.
    # It does NOT weaken the in-place guard: at the SAME version the baseline is
    # still loaded, still re-verified, and still refuses a rewrite.
    superseded = [row for row in old_rows if row.get('corpus_version') != VERSION]
    if superseded:
        if len(superseded) != len(old_rows):
            raise ValueError(
                f'{sid}: baseline mixes corpus versions '
                f'({len(superseded)} of {len(old_rows)} rows are not {VERSION}); '
                f'refusing to guess which model produced which puzzle')
        print(f'{sid}: baseline is {old_rows[0].get("corpus_version")}, rebuilding '
              f'{len(old_rows)} decisions at {VERSION}', flush=True)
        old_rows = []
    old_by_id = {p['puzzle_id']:p for p in old_rows}
    old_sources = {p['source_draft_hash'] for p in old_rows}
    check_training_cap(sid, training_cap, len(old_rows))
    if qualified and len(training)<5: raise ValueError(f'{sid}: insufficient broad-elite training data')
    print(f'{sid}: {len(drafts)} drafts, {len(qualified)} qualifying trophies, {len(training)} training drafts',flush=True)
    additions=[]; dispositions=[]; reasons=Counter(); retained=set(); missing_names=set(); training_picks=0
    if qualified:
        # v4 is deliberately a separate model identity. The historical collect()
        # function above remains only so frozen v3 research can reproduce the
        # published evidence exactly; the live candidate never uses subtraction.
        fold_training, output, invalid, training_picks, colour_examples = collect_isolated(
            path, set(training), set(qualified), header)
        deck_fits = build_colour_tables_by_fold(
            game_path, colour_examples, fold_training, sid,
            COLOUR_POLICY['deck_colours'])
        all_names = {name for examples in output.values() for p in examples for name in list(p.candidates)+list(p.pool)}
        preferred_set = None if sid == 'powered-cube' else sid
        known = resolve_images(all_names, metadata(root, sid), directory/'images.json', preferred_set)
        for did,d in sorted(qualified.items()):
            valid, prior, why = trajectory(output.get(did,[]),12 if sid=='powered-cube' else 11)
            source_hash=hashlib.sha256(f'{sid}|{did}'.encode()).hexdigest()[:32]
            fold=stable_fold(did,5); fold_data=fold_training[fold]
            if did in training and (did not in fold_data.held_out_ids or did in fold_data.training_ids):
                raise AssertionError(f'{sid}/{did}: held-out draft reached its training fold')
            model=OutOfFoldModel(fold_data.counts,CountStore.empty(),deck_fits[fold],COLOUR_POLICY['zero_rates_are_data'])
            rendered=render_replay(did,valid,model,1,1,known)['picks']
            fingerprint=hashlib.sha256(encoded([{'pick':p.raw_pick_number,'choice':p.historical_pick,'pack':p.candidates,'pool':p.pool} for p in valid])).hexdigest()
            included=0; new=0; skipped=Counter()
            for p in rendered:
                n=p['pick_number'];pid=hashlib.sha256(f'{VERSION}|{snapshot_id}|{sid}|{did}|{n}'.encode()).hexdigest()[:32]
                cards=p['candidates'];history=[{**known.get(name,{}),'id':slugify(name),'name':name} for name in prior]
                pick_name=next(c['name'] for c in cards if c['id']==p['historical_pick_id'])
                prior.append(pick_name)
                if pid in old_by_id:
                    old=old_by_id[pid]
                    if [c['name'] for c in old['prior_picks']]!=[c['name'] for c in history] or old['historical_pick_id']!=p['historical_pick_id'] or {c['name'] for c in old['candidates']}!={c['name'] for c in cards}: raise ValueError(f'{sid}: existing puzzle source changed')
                    included+=1;retained.add(pid);continue
                if len(cards)<4: skipped['fewer_than_four_candidates']+=1;continue
                absent=[c['name'] for c in cards+history if not c.get('image_url','').startswith('https://')]
                if absent: missing_names.update(absent);skipped['image_unresolved']+=1;continue
                if len({c['id'] for c in cards})!=len(cards): skipped['card_identity_collision']+=1;continue
                additions.append({'puzzle_id':pid,'set_id':sid,'source_snapshot_id':snapshot_id,'source_draft_hash':source_hash,'source_fingerprint':fingerprint,'corpus_version':VERSION,**({'model_version':CONTEXT_MODEL_VERSION} if CONTEXT_MODEL_VERSION in UNCAPPED_MODELS else {}),'source_evidence':'official_archive_trajectory','skill_evidence':'earliest_game_arena_rank' if legacy else 'win_rate_bucket','player_rank_tier':d.get('rank') if legacy else None,'pick_number':n,'historical_pick_id':p['historical_pick_id'],'prior_picks':history,'candidates':cards,'event_match_wins':7,'player_games_lower_bound':d['games'],'player_win_rate_bucket':None if legacy else d['rate']})
                included+=1;new+=1
            status='included' if included else 'excluded'
            reason=why or ('invalid_source_pick' if invalid[did] else None)
            dispositions.append({'draft_id':did,'source_draft_hash':source_hash,'status':status,'qualified':True,'puzzles':included,'additional_puzzles':new,'trajectory_limit':reason,'excluded_decisions':dict(skipped),'source_fingerprint':fingerprint,'wins':d['wins'],'losses':d.get('losses'),'event_type':'PremierDraft'})
            if not included: reasons[reason or (next(iter(skipped)) if skipped else 'no_verified_decisions')]+=1
    for did,reason in sorted(rejected.items()):
        dispositions.append({'draft_id':did,'status':'excluded','qualified':False,'reason':reason,'source_draft_hash':hashlib.sha256(f'{sid}|{did}'.encode()).hexdigest()[:32],'wins':drafts[did]['wins'],'losses':drafts[did].get('losses'),'event_type':'PremierDraft'});reasons[reason]+=1
    # Snapshot identity intentionally gives a changed source object a new puzzle
    # namespace. Historical rows are immutable retained history, not rows this
    # snapshot must reproduce. Same-snapshot retries are protected by the
    # deterministic ID recipe and the loader's conflicting-payload rejection.
    trophy_count=sum(d['wins']==7 for d in drafts.values())
    if len(dispositions)!=trophy_count: raise ValueError('Incomplete trophy accounting')
    semantics_sha256=(verify_rebuild_determinism(sid,previous_decisions,additions)
                      if previous_decisions is not None else decision_semantics_digest(additions))
    puzzle_file=directory/'puzzles.jsonl.gz';ledger_file=directory/'trophies.jsonl.gz'
    write_gzip_jsonl(puzzle_file,sorted(additions,key=lambda p:p['puzzle_id']));write_gzip_jsonl(ledger_file,sorted(dispositions,key=lambda d:d['draft_id']))
    info={'id':sid,'import_version':IMPORT_VERSION,'corpus_version':VERSION,'source_snapshot_id':snapshot_id,'schema_version':schema_version,'input_signature':signature,'decision_semantics_sha256':semantics_sha256,'source_archive':source,'skill_source':skill_source,'schema_verified':True,'source_event_type':'PremierDraft','qualified_drafts':sum(1 for did,d in drafts.items() if did not in conflicts and (d.get('games') or 0)>=100 and (d.get('rank') in ('diamond','mythic') if legacy else d.get('rate') is not None and d['rate'] >= (cutoff or .6))),'trophy_outcomes':dict(Counter(f"7-{d.get('losses') if d.get('losses') is not None else 'unknown'}" for d in drafts.values() if d['wins']==7)),'source_rows':source_rows,'source_drafts':len(drafts),'source_trophies':trophy_count,'qualified_trophies':len(qualified),'included_trophies':sum(d['status']=='included' for d in dispositions),'excluded_trophies':sum(d['status']=='excluded' for d in dispositions),'exclusion_reasons':dict(reasons),'missing_image_names':sorted(missing_names),'existing_puzzles_preserved':len(retained),'additional_puzzles':len(additions),'total_puzzles':len(retained)+len(additions),'training_drafts':len(training),'training_cap':training_cap,'training_picks':training_picks,'model_version':CONTEXT_MODEL_VERSION,'holdout':'5-fold by draft_id','training_cohort':'broader elite players, independent of trophy outcome','win_rate_cutoff':cutoff,'minimum_games':100,'puzzle_file':puzzle_file.name,'puzzle_file_sha256':digest(puzzle_file),'ledger_file':ledger_file.name,'ledger_file_sha256':digest(ledger_file),'seconds':round(time.monotonic()-started)}
    info.update(qualified_training_drafts=len(qualified_training), training_mode=ALL_QUALIFIED if training_cap is None else 'stable-hash-capped')
    if CONTEXT_MODEL_VERSION in UNCAPPED_MODELS:
        validate_training_manifest(info, CONTEXT_MODEL_VERSION)
        if not legacy and info['training_drafts'] != info['qualified_drafts']:
            raise ValueError(f'{sid}: qualified and trained populations differ')
    atomic_json(completed,info);print(json.dumps(info),flush=True);return info


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sets',default='all');parser.add_argument('--workers',type=int,default=3)
    parser.add_argument('--output',default='generated/trophy-import');parser.add_argument('--refresh',action='store_true')
    parser.add_argument('--training-cap',type=int,default=TRAINING_DRAFT_CAP,help='training drafts per set; changing it from the published value is refused for sets that already have puzzles')
    parser.add_argument('--allow-historical-frozen-rebuild',action='store_true',
                        help='reproducibility only: allow explicitly named STX/MID/VOW; --sets all still excludes them')
    args=parser.parse_args()
    sources,discovery=discover()
    atomic_json(Path(args.output)/'discovery.json',discovery)
    ids=select_import_sets(sources,args.sets,args.allow_historical_frozen_rebuild)
    results=[];errors={}
    with ProcessPoolExecutor(max_workers=args.workers) as executor:
        jobs={executor.submit(build_set,sid,args.output,args.refresh,sources[sid]['expansion'],
                              args.training_cap,archive_urls=sources[sid]):sid for sid in ids}
        for future in as_completed(jobs):
            try:results.append(future.result())
            except Exception as exc:errors[jobs[future]]=str(exc);print(json.dumps({'set':jobs[future],'error':str(exc)}),flush=True)
    report={'import_version':IMPORT_VERSION,'corpus_version':VERSION,'requested_sets':ids,'sets':sorted(results,key=lambda s:s['id']),'errors':errors,'complete':not errors and len(results)==len(ids)}
    atomic_json(Path(args.output)/'catalog.json',report)
    if errors:raise SystemExit('Import incomplete; successful sets checkpointed. See catalog.json.')

if __name__=='__main__':main()
