#!/usr/bin/env python3
"""Research sources for a v7 new set, from the importer's own download (issue #1728).

research/v7-new-set-source-pins.json pins each new set's raw public archives
(17Lands URL, SHA-256, size and, for a combined Premier archive, its event
rows). The v7 new-set fit runs the trophy importer first; this step checks the
importer's downloaded archives against those pins and places the research
input for each one where the research stages restore it from
(raw-data/pool-refit/SET/SHA.csv.gz, so `pool_aware_restore.restore` is local):

  * a plain PremierDraft archive is the raw file itself;
  * a combined archive (PremierDraftCombined) is the importer's PremierDraft
    view of it (scripts/premier_archive.py), whose event rows must equal the pin.

It writes the effective pins (v7_new_set_driver.new_set_pins format) that the
driver registers. A view's gzip bytes are not reproducible across runs, so its
digest is recorded here per run; its raw source and row counts are pinned.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil

from premier_archive import COMBINED_FORMAT

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / 'research/v7-new-set-source-pins.json'
FORMAT = 'v7-new-set-source-pins-1'
KINDS = (('source_archive', 'draft'), ('skill_source', 'games'))


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def read_pins(path=PINS):
    pins = json.loads(Path(path).read_text(encoding='utf8'))
    if pins.get('format') != FORMAT or not pins.get('sets'):
        raise ValueError('not a v7 new-set source pins file')
    for row in pins['sets']:
        for kind, _ in KINDS:
            pin = row[kind]
            if len(pin.get('sha256', '')) != 64 or not pin.get('compressed_bytes') or not pin.get('url', '').startswith('https://'):
                raise ValueError(f"{row['id']}: incomplete {kind} pin")
            combined = pin.get('archive_format') == COMBINED_FORMAT
            if combined != pin['url'].endswith(f'.{COMBINED_FORMAT}.csv.gz') or (combined and not pin.get('event_rows', {}).get('PremierDraft')):
                raise ValueError(f"{row['id']}: {kind} archive format does not match its URL")
    return pins


def prepare(pins, import_dir, sets, output, research_root=ROOT / 'raw-data/pool-refit'):
    import_dir = Path(import_dir)
    catalog = json.loads((import_dir / 'catalog.json').read_text(encoding='utf8'))
    entries = {s['id']: s for s in catalog['sets']}
    rows = []
    for row in pins['sets']:
        sid = row['id']
        if sid not in sets:
            continue
        entry = entries.get(sid)
        if not entry:
            raise ValueError(f'{sid}: not in the import')
        effective = {k: v for k, v in row.items() if k not in dict(KINDS)}
        for kind, name in KINDS:
            pin, raw = row[kind], import_dir / sid / f'{name}.csv.gz'
            if entry[kind]['sha256'] != pin['sha256'] or entry[kind]['url'] != pin['url']:
                raise ValueError(f'{sid}: the importer read a different {kind} than the pin')
            if raw.stat().st_size != pin['compressed_bytes'] or sha256(raw) != pin['sha256']:
                raise ValueError(f'{sid}: downloaded {kind} differs from the pin')
            derivation = {'event_type': 'PremierDraft', 'raw_sha256': pin['sha256'],
                          'raw_compressed_bytes': pin['compressed_bytes']}
            if pin.get('archive_format') == COMBINED_FORMAT:
                if entry[kind].get('archive_event_rows') != pin['event_rows']:
                    raise ValueError(f'{sid}: {kind} event rows differ from the pin')
                source = import_dir / sid / f'{name}.premier.csv.gz'
                derivation.update(event_rows=pin['event_rows'], filter='scripts/premier_archive.py select_premier_rows')
            else:
                source = raw
            digest = sha256(source)
            destination = Path(research_root) / sid / f'{digest}.csv.gz'
            destination.parent.mkdir(parents=True, exist_ok=True)
            if not destination.exists():
                shutil.copyfile(source, destination)
            effective[kind] = {'url': pin['url'], 'sha256': digest,
                               'compressed_bytes': destination.stat().st_size, 'derivation': derivation}
        rows.append(effective)
    if {r['id'] for r in rows} != set(sets):
        raise ValueError('a requested set has no pin')
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps({'format': FORMAT + '-effective', 'sets': rows}, indent=1, sort_keys=True) + '\n')
    print(json.dumps({'sets': sorted(sets), 'effective_pins_sha256': sha256(output)}), flush=True)
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--import-dir', type=Path, required=True)
    p.add_argument('--sets', required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--pins', type=Path, default=Path(os.environ.get('V7_NEW_SET_SOURCE_PINS') or PINS))
    a = p.parse_args()
    prepare(read_pins(a.pins), a.import_dir, [s for s in a.sets.split(',') if s], a.output)


if __name__ == '__main__':
    main()
