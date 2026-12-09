"""v7 new-set research inputs (issue #1728): pins, run-time registration, parent rows.

Synthetic files only; no archive is downloaded.
"""
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))

import v7_new_set_sources as sources  # noqa: E402

# The research stages need the scientific stack (and psycopg, imported by the
# shared production helpers); the offline CI test job does not install them.
RESEARCH = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'pandas', 'sklearn', 'psycopg'))


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def gz(path, text):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, 'wt') as f:
        f.write(text)


class PinsFile(unittest.TestCase):
    def test_committed_pins_are_valid_and_never_touch_the_v6_registry(self):
        pins = sources.read_pins()
        v6 = json.loads((ROOT / 'research/v6-build-source-pins.json').read_text())
        self.assertEqual(len(v6['sets']), 31)
        self.assertFalse({r['id'] for r in pins['sets']} & {r['id'] for r in v6['sets']})
        trk = next(r for r in pins['sets'] if r['id'] == 'trk')
        self.assertEqual(trk['source_archive']['sha256'], '88cce6cc81d87c1ae9920a83fd0dd82999ac54fc527cbfd16e05e6cf6d947fff')
        self.assertEqual(trk['skill_source']['sha256'], 'adc19bf9aedd603b5e0d441788b8a3610445ba2616dd4003bc3f70fbdbae2841')

    def test_a_combined_pin_needs_its_event_rows_and_a_matching_url(self):
        pins = sources.read_pins()
        with tempfile.TemporaryDirectory() as tmp:
            for change in ({'event_rows': {}}, {'archive_format': None}, {'url': 'http://example.invalid/x.csv.gz'}):
                bad = json.loads(json.dumps(pins))
                bad['sets'][0]['source_archive'].update(change)
                path = Path(tmp) / 'p.json'
                path.write_text(json.dumps(bad))
                with self.assertRaises(ValueError):
                    sources.read_pins(path)


class EffectivePins(unittest.TestCase):
    def fixture(self, tmp, combined=True):
        imp = Path(tmp) / 'import'
        fmt = 'PremierDraftCombined' if combined else 'PremierDraft'
        rows = {'ContenderDraft': 1, 'PremierDraft': 2}
        pins = {'format': sources.FORMAT, 'sets': [{'id': 'zzt', 'status': 'Candidate', 'source_policy': 'v7-new-set'}]}
        entry = {'id': 'zzt'}
        for kind, name in sources.KINDS:
            raw = imp / 'zzt' / f'{name}.csv.gz'
            gz(raw, f'raw {name}\n')
            url = f'https://example.invalid/{name}.TST.{fmt}.csv.gz'
            pin = {'url': url, 'sha256': sha(raw), 'compressed_bytes': raw.stat().st_size}
            info = {'url': url, 'sha256': sha(raw)}
            if combined:
                gz(imp / 'zzt' / f'{name}.premier.csv.gz', f'view {name}\n')
                pin.update(archive_format=fmt, event_rows=rows)
                info.update(archive_format=fmt, archive_event_rows=rows)
            pins['sets'][0][kind] = pin
            entry[kind] = info
        (imp / 'catalog.json').write_text(json.dumps({'sets': [entry]}))
        return imp, pins

    def test_combined_archives_become_their_premier_views(self):
        with tempfile.TemporaryDirectory() as tmp:
            imp, pins = self.fixture(tmp)
            rows = sources.prepare(pins, imp, ['zzt'], Path(tmp) / 'effective.json', research_root=Path(tmp) / 'research')
            pin = rows[0]['source_archive']
            view = imp / 'zzt' / 'draft.premier.csv.gz'
            self.assertEqual(pin['sha256'], sha(view))
            self.assertEqual(pin['derivation']['raw_sha256'], pins['sets'][0]['source_archive']['sha256'])
            self.assertEqual(pin['derivation']['event_type'], 'PremierDraft')
            self.assertTrue((Path(tmp) / 'research' / 'zzt' / f"{pin['sha256']}.csv.gz").exists())

    def test_plain_archives_are_used_as_they_are(self):
        with tempfile.TemporaryDirectory() as tmp:
            imp, pins = self.fixture(tmp, combined=False)
            rows = sources.prepare(pins, imp, ['zzt'], Path(tmp) / 'effective.json', research_root=Path(tmp) / 'research')
            self.assertEqual(rows[0]['skill_source']['sha256'], pins['sets'][0]['skill_source']['sha256'])

    def test_a_download_that_differs_from_the_pin_is_refused(self):
        for change in ('bytes', 'rows', 'missing'):
            with tempfile.TemporaryDirectory() as tmp:
                imp, pins = self.fixture(tmp)
                catalog = json.loads((imp / 'catalog.json').read_text())
                if change == 'bytes':
                    gz(imp / 'zzt' / 'draft.csv.gz', 'something else\n')
                    catalog['sets'][0]['source_archive']['sha256'] = sha(imp / 'zzt' / 'draft.csv.gz')
                elif change == 'rows':
                    catalog['sets'][0]['skill_source']['archive_event_rows'] = {'PremierDraft': 3}
                (imp / 'catalog.json').write_text(json.dumps(catalog))
                with self.assertRaises(ValueError):
                    sources.prepare(pins, imp, ['zzt', 'other'] if change == 'missing' else ['zzt'],
                                    Path(tmp) / 'effective.json', research_root=Path(tmp) / 'research')


@unittest.skipUnless(RESEARCH, 'research dependencies not installed')
class Driver(unittest.TestCase):
    def run_driver(self, code, pins=None):
        env = dict(os.environ, PYTHONPATH=f'{ROOT / "scripts"}:{ROOT}')
        env.pop('V7_NEW_SET_PINS', None)
        if pins is not None:
            env['V7_NEW_SET_PINS'] = str(pins)
        return subprocess.run([sys.executable, '-c', code], cwd=ROOT, env=env, capture_output=True, text=True)

    def effective(self, tmp, sid='zzt', derivation=True):
        pin = {'url': 'https://example.invalid/a.csv.gz', 'sha256': 'a' * 64, 'compressed_bytes': 1,
               **({'derivation': {'event_type': 'PremierDraft'}} if derivation else {})}
        path = Path(tmp) / 'effective.json'
        path.write_text(json.dumps({'sets': [{'id': sid, 'source_archive': pin, 'skill_source': pin}]}))
        return path

    def test_registers_new_sets_at_run_time_without_changing_the_v6_pins(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = self.run_driver(
                'import v7_new_set_driver as d, pool_aware_skill_expansion as exp, pool_aware_restore as restore, json\n'
                'print(json.dumps([d.register(), "zzt" in exp.SETS, len(json.loads(restore.PINS.read_text())["sets"])]))',
                self.effective(tmp))
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(json.loads(r.stdout.strip().splitlines()[-1]), [['zzt'], True, 32])
            self.assertEqual(len(json.loads((ROOT / 'research/v6-build-source-pins.json').read_text())['sets']), 31)

    def test_refuses_missing_pins_repeats_and_undeclared_derivations(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertNotEqual(self.run_driver('import v7_new_set_driver as d; d.register()').returncode, 0)
            self.assertNotEqual(self.run_driver('import v7_new_set_driver as d; d.register()',
                                                self.effective(tmp, sid='tmt')).returncode, 0)
            self.assertNotEqual(self.run_driver('import v7_new_set_driver as d; d.register()',
                                                self.effective(tmp, derivation=False)).returncode, 0)
            r = self.run_driver('import pool_aware_v7_joint_tables, v7_new_set_driver as d; d.register()', self.effective(tmp))
            self.assertIn('register before importing', r.stderr)


@unittest.skipUnless(RESEARCH, 'research dependencies not installed')
class ParentRows(unittest.TestCase):
    def rows(self, tmp, **change):
        import pool_aware_v7_final_production_shadow as base
        row = {'puzzle_id': 'b' * 32, 'corpus_version': base.PARENT, 'mode': 'PremierDraft', 'pick': 2, 'interesting': True,
               'names': ['A', 'B', 'C', 'D'], 'trophy': 'B', 'support': [.4, .3, .2, .1], 'pool': ['P'], 'source_hash': 'c' * 32}
        data = {'format': 'v7-new-set-parent-rows-1', 'set_id': 'zzt', 'parent_corpus_version': base.PARENT,
                'model_version': base.MODEL, 'source_snapshot_id': 'd' * 64, 'rows': [dict(row, puzzle_id='a' * 32), row]}
        data.update(change)
        path = Path(tmp) / 'rows.json'
        path.write_text(json.dumps(data))
        return path

    def test_reads_the_same_row_shape_as_the_stored_membership(self):
        import pool_aware_v7_joint_production as prod
        with tempfile.TemporaryDirectory() as tmp:
            rows, audit = prod.parent_rows(self.rows(tmp), 'zzt')
            self.assertEqual(len(rows), 2)
            self.assertEqual(rows[0]['stored'], {'rating': None, 'band': None, 'ratio': None, 'target_ratio': None})
            self.assertEqual(audit['revision'], 'new-set:' + 'd' * 64)
            data = json.loads(self.rows(tmp).read_text())
            unordered = {'rows': data['rows'][::-1]}
            short_pool = {'rows': [dict(r, pool=[]) for r in data['rows']]}
            for change in ({'set_id': 'other'}, {'model_version': 'x'}, unordered, short_pool):
                with self.assertRaises((ValueError, KeyError)):
                    prod.parent_rows(self.rows(tmp, **change), 'zzt')


if __name__ == '__main__':
    unittest.main()
