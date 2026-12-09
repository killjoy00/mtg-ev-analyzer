#!/usr/bin/env python3
"""Rarity snapshot for a new set's v7 tables (issue #1728).

The joint tables read each format's card rarity from the pinned production
snapshot (`pool_aware_v7_rarity_shrinkage_ab.snapshot`: distinct exact
candidate name and printed rarity of the stored v10 puzzles). A new set is not
stored yet, so its entry is read the same way from the importer's v10 parent
puzzles; every existing entry is copied unchanged from the pinned snapshot.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import gzip
import hashlib
import json
from pathlib import Path


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def extend(base_path, base_sha, import_dir, sid, output):
    if sha256(base_path) != base_sha:
        raise ValueError('pinned rarity snapshot digest mismatch')
    base = json.loads(Path(base_path).read_text())
    if sid in base['sets']:
        raise ValueError(f'{sid} is already in the pinned snapshot')
    catalog = json.loads((Path(import_dir) / 'catalog.json').read_text())
    entry = next(s for s in catalog['sets'] if s['id'] == sid)
    if entry['corpus_version'] != base['corpus_version']:
        raise ValueError('the new set must be read from v10 parent puzzles, as the snapshot was')
    puzzles = Path(import_dir) / sid / entry['puzzle_file']
    if sha256(puzzles) != entry['puzzle_file_sha256']:
        raise ValueError('puzzle file checksum mismatch')
    cards = defaultdict(set)
    with gzip.open(puzzles, 'rt', encoding='utf8') as handle:
        for line in handle:
            if line.strip():
                for c in json.loads(line)['candidates']:
                    if c.get('name') and c.get('rarity'):
                        cards[c['name']].add(c['rarity'])
    if not cards:
        raise ValueError('no candidate rarity in the new set')
    snapshot = dict(base, sets={**base['sets'], sid: {n: sorted(v) for n, v in sorted(cards.items())}},
                    new_sets={sid: {'source': 'importer v10 parent puzzles: distinct exact candidate name and rarity',
                                    'source_snapshot_id': entry['source_snapshot_id'],
                                    'puzzle_file_sha256': entry['puzzle_file_sha256'],
                                    'base_snapshot_sha256': base_sha}})
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(snapshot, sort_keys=True) + '\n')
    print(json.dumps({'set': sid, 'distinct_card_names': len(cards), 'sha256': sha256(output)}), flush=True)
    return sha256(output)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--base', type=Path, required=True)
    p.add_argument('--base-sha256', required=True)
    p.add_argument('--import-dir', type=Path, required=True)
    p.add_argument('--set', required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    extend(a.base, a.base_sha256, a.import_dir, a.set, a.output)


if __name__ == '__main__':
    main()
