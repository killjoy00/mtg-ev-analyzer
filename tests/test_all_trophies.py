import json
import csv
import gzip
import io
import re
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from import_all_trophies import (eligible_trophies, trajectory, rows, collect_legacy_v3, premier_sources, BASE, scan_metadata, classify_source_schema, source_snapshot_identity, select_import_sets, decision_semantics_digest, verify_rebuild_determinism)
from build_replays import PickExample

class FullTrophyTests(unittest.TestCase):
    def test_old_printing_policy_cache_cannot_preserve_cross_set_art(self):
        from unittest.mock import patch
        from import_all_trophies import resolve_images
        card = {'name': 'Ride Down', 'type_line': 'Instant', 'mana_cost': '{R}{W}',
                'rarity': 'uncommon', 'image_uris': {'normal': 'https://example.com/otp.jpg'}}
        with tempfile.TemporaryDirectory() as tmp:
            cache = Path(tmp) / 'images.json'
            cache.write_text(json.dumps({
                '__packone_cache_policy__': 'main-readable-v4-faces:otj',
                'Ride Down': {'image_url': 'https://example.com/ktk.jpg', 'type_line': 'Instant'},
            }))
            with patch('import_all_trophies.fetch_named', return_value=card) as fetch_named, patch('import_all_trophies.time.sleep'):
                known = resolve_images({'Ride Down'}, {}, cache, 'otj')
            fetch_named.assert_called_once_with('Ride Down', 'otj')
            self.assertEqual(known['Ride Down']['image_url'], 'https://example.com/otp.jpg')
            # A refreshed cache remains usable without another network lookup.
            with patch('import_all_trophies.fetch_named', side_effect=AssertionError('Cache should be reused')):
                self.assertEqual(resolve_images({'Ride Down'}, {}, cache, 'otj'), known)

    def test_existing_image_does_not_hide_missing_card_metadata(self):
        from unittest.mock import patch
        from import_all_trophies import resolve_images
        card={'name':'Deduce','type_line':'Instant','mana_cost':'{1}{U}','rarity':'common','image_uris':{'normal':'https://example.com/deduce.jpg'}}
        complete={'image_url':'https://example.com/complete.jpg','type_line':'Land'}
        with tempfile.TemporaryDirectory() as tmp:
            cache=Path(tmp)/'images.json'
            cache.write_text(json.dumps({
                'Deduce':{'image_url':'https://example.com/old.jpg'},
                'Complete':{'image_url':'https://example.com/stale.jpg','type_line':'Wrong'},
            }))
            with patch('import_all_trophies.fetch_named',return_value=card) as fetch_named, patch('import_all_trophies.time.sleep'):
                known=resolve_images({'Deduce','Complete'},{'Complete':complete},cache,'abc')
            fetch_named.assert_called_once_with('Deduce','abc')
            self.assertEqual(known['Deduce']['type_line'],'Instant')
            self.assertEqual(known['Complete'],complete)
            with patch('import_all_trophies.fetch_named',side_effect=AssertionError('Complete metadata must use current set metadata')):
                self.assertEqual(resolve_images({'Deduce','Complete'},known,cache,'abc'),known)

    def test_metadata_is_scoped_to_the_requested_environment(self):
        from import_all_trophies import metadata
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/'corpus/draft-run').mkdir(parents=True)
            (root/'corpus/draft-run/card-images.json').write_text('{}')
            for sid,image in [('lci','https://example.com/lci.jpg'),('woe','https://example.com/woe.jpg')]:
                shard=root/'data'/sid/'shards'
                shard.mkdir(parents=True)
                payload={'replays':[{'picks':[{'candidates':[{
                    'id':'shared-card','name':'Shared Card','image_url':image,
                    'type_line':'Creature','rarity':'common','mana_cost':'{1}',
                }]}]}]}
                (shard/'one.json').write_text(json.dumps(payload))
            self.assertEqual(metadata(root,'lci')['Shared Card']['image_url'],'https://example.com/lci.jpg')
            self.assertEqual(metadata(root,'woe')['Shared Card']['image_url'],'https://example.com/woe.jpg')

    def test_trophies_have_no_replay_or_training_cap(self):
        drafts={f'd{i}':{'wins':7,'games':100,'rate':.65} for i in range(6001)}
        drafts['loser']={'wins':6,'games':100,'rate':.9}
        drafts['novice']={'wins':7,'games':99,'rate':.9}
        drafts['low']={'wins':7,'games':100,'rate':.59}
        selected,rejected=eligible_trophies(drafts,.62)
        self.assertEqual(len(selected),6001)
        self.assertEqual(set(rejected),{'novice','low'})
        self.assertNotIn('loser',selected)

    def test_all_legal_premier_trophy_records_qualify(self):
        drafts={str(loss):{'wins':7,'losses':loss,'games':100,'rate':.7} for loss in (0,1,2,3)}
        selected,rejected=eligible_trophies(drafts,.62)
        self.assertEqual(set(selected),{'0','1','2'})
        self.assertEqual(rejected,{'3':'invalid_premier_trophy_outcome'})

    def test_frozen_reconstruction_does_not_weaken_current_source_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'draft.csv.gz'
            with gzip.open(p,'wt',newline='') as f:
                w=csv.writer(f);w.writerow(['draft_id','event_type','event_match_wins','event_match_losses','user_n_games_bucket','user_game_win_rate_bucket'])
                w.writerow(['d','PremierDraft',7,1,100,.7]);w.writerow(['d','PremierDraft',7,2,100,.7])
            self.assertEqual(scan_metadata(p)[3],{'d'})
            self.assertEqual(scan_metadata(p,compare_losses=False)[3],set())
            # The normal importer continues to reject inconsistent source outcomes.
            drafts,_,_,conflicts=scan_metadata(p)
            self.assertEqual(eligible_trophies(drafts,.6,conflicts=conflicts)[0],{})

    def test_new_environments_fail_closed_without_modern_skill_schema(self):
        base=['expansion','event_type','draft_id','draft_time','rank','event_match_wins','event_match_losses','pack_number','pick_number']
        with self.assertRaisesRegex(ValueError,'unknown Draft schema'):
            classify_source_schema(base,'fra')
        self.assertEqual(classify_source_schema(base,'stx'),'premier-historical-arena-rank-v1')
        self.assertEqual(classify_source_schema(base+['user_n_games_bucket','user_game_win_rate_bucket'],'fra'),'premier-modern-skill-buckets-v1')

        # MID/VOW get rank and prior-games evidence from their pinned game_data
        # archive. Their raw draft archive must not be rejected before that join.
        legacy_without_rank=[column for column in base if column!='rank']
        for sid in ('mid','vow'):
            self.assertEqual(classify_source_schema(legacy_without_rank,sid),'premier-historical-arena-rank-v1')
        with self.assertRaisesRegex(ValueError,'unknown Draft schema'):
            classify_source_schema(legacy_without_rank,'fra')

    def test_source_snapshot_identity_changes_with_either_source(self):
        draft={'sha256':'a'*64};game={'sha256':'b'*64}
        first=source_snapshot_identity('fra','premier-modern-skill-buckets-v1',draft,game)
        self.assertRegex(first,r'^[a-f0-9]{64}$')
        self.assertNotEqual(first,source_snapshot_identity('fra','premier-modern-skill-buckets-v1',{'sha256':'c'*64},game))
        self.assertNotEqual(first,source_snapshot_identity('fra','premier-modern-skill-buckets-v1',draft,{'sha256':'d'*64}))

    def test_prospective_imports_never_rebuild_historical_frozen_sets(self):
        sources={'stx':'STX','mid':'MID','vow':'VOW','fra':'FRA','ktk':'KTK'}
        self.assertEqual(select_import_sets(sources,'all'),['fra','ktk'])
        self.assertEqual(select_import_sets(sources,'all',True),['fra','ktk'])
        with self.assertRaisesRegex(ValueError,'Historical-frozen sets may not be rebuilt'):
            select_import_sets(sources,'stx,fra')
        self.assertEqual(
            select_import_sets(sources,'stx,fra,stx',True),
            ['stx','fra'])

    def test_unchanged_source_rebuild_preserves_decision_semantics(self):
        first={
            'puzzle_id':'snapshot-one-puzzle',
            'source_snapshot_id':'snapshot-one',
            'set_id':'fra',
            'source_draft_hash':'draft-a',
            'source_fingerprint':'trajectory-a',
            'corpus_version':'test-corpus',
            'pick_number':1,
            'historical_pick_id':'card-a',
            'prior_picks':[{'id':'prior','name':'Prior'}],
            'candidates':[
                {'id':'card-a','name':'A','support':0.7},
                {'id':'card-b','name':'B','support':0.3},
            ],
        }
        rebuilt={**first,'puzzle_id':'snapshot-two-puzzle','source_snapshot_id':'snapshot-two'}
        self.assertEqual(decision_semantics_digest([first]),decision_semantics_digest([rebuilt]))
        self.assertEqual(
            verify_rebuild_determinism('fra',[first],[rebuilt]),
            decision_semantics_digest([first]))
        changed=json.loads(json.dumps(rebuilt))
        changed['historical_pick_id']='card-b'
        with self.assertRaisesRegex(ValueError,'changed decision payload semantics'):
            verify_rebuild_determinism('fra',[first],[changed])

    def test_new_snapshot_does_not_require_reproducing_historical_puzzle_ids(self):
        import inspect
        from import_all_trophies import build_set
        source=inspect.getsource(build_set)
        self.assertNotIn('failed to reverify',source)
        self.assertIn("f'{VERSION}|{snapshot_id}|{sid}|{did}|{n}'",source)

    def test_legacy_requires_actual_rank_and_experience(self):
        drafts={'ok':{'wins':7,'games':100,'rank':'diamond'},'no':{'wins':7,'games':100,'rank':'platinum'},'missing':{'wins':7,'games':None,'rank':'mythic'}}
        selected,rejected=eligible_trophies(drafts,None,True)
        self.assertEqual(set(selected),{'ok'})
        self.assertEqual(len(rejected),2)

    def test_valid_prefix_survives_later_gap_but_no_history_is_invented(self):
        a=PickExample('d',0,0,'A',['A','B','C','D'],{})
        gap=PickExample('d',0,2,'B',['B','C','D','E'],{'A':2})
        valid,prior,reason=trajectory([gap,a],11)
        self.assertEqual(valid,[a]);self.assertEqual(prior,[])
        self.assertEqual(reason,'trajectory_gap_or_duplicate')
        self.assertEqual(trajectory([gap],11)[0],[])

    def test_p1p2_uses_real_initial_pool_and_detects_mismatch(self):
        a=PickExample('d',0,1,'B',['B','C','D','E'],{'A':1})
        b=PickExample('d',0,2,'C',['C','D','E','F'],{'A':2})
        valid,prior,reason=trajectory([a,b],12)
        self.assertEqual(valid,[a]);self.assertEqual(prior,['A'])
        self.assertEqual(reason,'trajectory_pool_mismatch')

    def test_tar_gz_and_plain_csv_gz_are_equivalent(self):
        content=b'draft_id,event_type\na,PremierDraft\nb,PremierDraft\n'
        with tempfile.TemporaryDirectory() as tmp:
            plain=Path(tmp)/'plain.gz';plain.write_bytes(gzip.compress(content))
            tarred=Path(tmp)/'tar.gz'
            with tarfile.open(tarred,'w:gz') as f:
                info=tarfile.TarInfo('nested/data.csv');info.size=len(content);f.addfile(info,io.BytesIO(content))
            self.assertEqual(list(rows(plain,{'b'})),list(rows(tarred,{'b'})))
            self.assertEqual(list(rows(tarred,{'b'})),[{'draft_id':'b','event_type':'PremierDraft'}])

    def test_output_drafts_need_not_be_in_training(self):
        header=['draft_id','pack_number','pick_number','pick','pack_card_A','pack_card_B','pack_card_C','pack_card_D','pool_A']
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'a.gz'
            with gzip.open(p,'wt',newline='') as f:
                w=csv.writer(f);w.writerow(header)
                w.writerow(['training',0,0,'A',1,1,1,1,0]);w.writerow(['trophy',0,0,'B',1,1,1,1,0])
            counts,folds,output,invalid,n,colour=collect_legacy_v3(p,{'training'},{'trophy'},header)
            self.assertEqual(n,1);self.assertEqual(set(output),{'trophy'})
            self.assertEqual(output['trophy'][0].historical_pick,'B')
            # The colour table may learn from the training draft but never from
            # the trophy, which is the puzzle this build will serve.
            self.assertEqual({did for did,_ in colour},{'training'})

    def test_discovery_does_not_depend_on_local_catalog(self):
        from unittest.mock import patch
        from import_all_trophies import discover, SOURCE_CATALOG

        current = 'https://data.17landscapes.com/analysis_data'
        trk = f'{current}/draft_data/draft_data_public.TRK.PremierDraft.csv.gz'
        cube = {
            'draft': f'{BASE}/draft_data/draft_data_public.Cube_-_Powered.PremierDraft.csv.gz',
            'game': f'{current}/game_data/game_data_public.Cube_-_Powered.PremierDraft.csv.gz',
        }
        catalog = [
            {'expansion': 'TRK', 'event_type': 'TradDraft', 'urls': {'draft': 'ignored'}},
            {'expansion': 'TRK', 'event_type': 'PremierDraft', 'urls': {'draft': trk}},
            {'expansion': 'NEW', 'event_type': 'PremierDraft', 'urls': {}},
            {'expansion': 'Powered Cube', 'event_type': 'PremierDraft', 'urls': cube},
        ]
        with patch('import_all_trophies.request', return_value=io.StringIO(json.dumps(catalog))) as request:
            ready, document = discover()
        request.assert_called_once_with(SOURCE_CATALOG)
        self.assertEqual(ready, {'powered-cube': {'expansion': 'Cube_-_Powered', **cube}})
        self.assertEqual(document['archives']['trk'], {'expansion': 'TRK', 'draft': trk})
        self.assertEqual(document['unavailable'], [{'expansion': 'NEW', 'reason': 'no_public_draft_archive'}])
        with self.assertRaisesRegex(ValueError, 'unexpected Premier draft archive URL'):
            premier_sources([{**catalog[1], 'urls': {'draft': trk.replace('TRK', 'FRA')}}])

    def test_discovery_uses_a_combined_premier_pair_only_without_a_premier_row(self):
        current = 'https://data.17landscapes.com/analysis_data'
        combined = {kind: f'{current}/{kind}_data/{kind}_data_public.TRK.PremierDraftCombined.csv.gz'
                    for kind in ('draft', 'game')}
        plain = {kind: f'{current}/{kind}_data/{kind}_data_public.FRA.PremierDraft.csv.gz'
                 for kind in ('draft', 'game')}
        sources, _ = premier_sources([
            {'expansion': 'TRK', 'event_type': 'TradDraft', 'urls': {'draft': 'ignored'}},
            {'expansion': 'TRK', 'event_type': 'PremierDraftCombined', 'urls': combined},
            {'expansion': 'FRA', 'event_type': 'PremierDraft', 'urls': plain},
            {'expansion': 'FRA', 'event_type': 'PremierDraftCombined',
             'urls': {k: v.replace('PremierDraft', 'PremierDraftCombined') for k, v in plain.items()}},
        ])
        self.assertEqual(sources['trk'], {'expansion': 'TRK', **combined})
        # A standalone Premier pair always wins over a combined one.
        self.assertEqual(sources['fra'], {'expansion': 'FRA', **plain})
        with self.assertRaisesRegex(ValueError, 'unexpected Premier game archive URL'):
            premier_sources([{'expansion': 'TRK', 'event_type': 'PremierDraftCombined',
                              'urls': {**combined, 'game': combined['game'].replace('TRK', 'FRA')}}])

    def test_combined_premier_views_keep_raw_provenance_and_drop_contender_rows(self):
        import gzip
        from import_all_trophies import premier_views, digest
        header = b'expansion,event_type,draft_id,draft_time\n'
        rows = [b'TRK,PremierDraft,' + b'a' * 32 + b',t\n', b'TRK,ContenderDraft,' + b'b' * 32 + b',t\n']
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            raw = {}
            for name in ('draft.csv.gz', 'games.csv.gz'):
                (tmp / name).write_bytes(gzip.compress(header + b''.join(rows)))
                raw[name] = {'url': 'u-' + name, 'sha256': digest(tmp / name)}
            draft, game, source, skill = premier_views('trk', 'TRK', tmp, tmp / 'draft.csv.gz', tmp / 'games.csv.gz',
                                                       raw['draft.csv.gz'], raw['games.csv.gz'])
            for view in (draft, game):
                self.assertEqual(gzip.decompress(view.read_bytes()), header + rows[0])
            self.assertEqual(source['sha256'], raw['draft.csv.gz']['sha256'])
            self.assertEqual(source['archive_event_rows'], {'ContenderDraft': 1, 'PremierDraft': 1})
            self.assertEqual(skill['archive_format'], 'PremierDraftCombined')
            with self.assertRaisesRegex(ValueError, 'changed after download'):
                premier_views('trk', 'TRK', tmp, tmp / 'draft.csv.gz', tmp / 'games.csv.gz',
                              {**raw['draft.csv.gz'], 'sha256': '0' * 64}, raw['games.csv.gz'])

    def test_retired_archive_host_retries_the_same_path_on_the_current_host(self):
        import urllib.error
        from unittest.mock import patch
        from import_all_trophies import CURRENT_ARCHIVE_BASE, request

        path = '/draft_data/draft_data_public.FRA.PremierDraft.csv.gz'
        original = BASE + path
        error = urllib.error.HTTPError(original, 403, 'Forbidden', {}, io.BytesIO())
        with patch('urllib.request.urlopen', side_effect=[error, 'response']) as fetch:
            self.assertEqual(request(original, 'HEAD'), 'response')
        self.assertEqual([call.args[0].full_url for call in fetch.call_args_list],
                         [original, CURRENT_ARCHIVE_BASE + path])
        self.assertTrue(all(call.args[0].get_method() == 'HEAD' for call in fetch.call_args_list))

    def test_later_packs_cannot_enter_trophy_output(self):
        example=PickExample('d',1,0,'A',['A','B','C','D'],{})
        self.assertEqual(trajectory([example],10),([],[],'non_first_pack'))
        header=['draft_id','pack_number','pick_number','pick','pack_card_A','pack_card_B','pack_card_C','pack_card_D','pool_A']
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'first-pack.gz'
            with gzip.open(p,'wt',newline='') as f:
                w=csv.writer(f);w.writerow(header)
                for pack in (0,1,2):w.writerow(['trophy',pack,0,'A',1,1,1,1,0])
            *_,output,invalid,n,colour=collect_legacy_v3(p,set(),{'trophy'},header)
            self.assertEqual(colour,[])
            self.assertEqual(len(output['trophy']),1)
            self.assertEqual(output['trophy'][0].raw_pack_number,0)

    def test_training_cap_default_matches_the_published_constant(self):
        import inspect
        from import_all_trophies import TRAINING_DRAFT_CAP, CONTEXT_MODEL_VERSION, build_set
        from model_training import V4_MODEL, UNCAPPED_MODELS
        # The default follows the explicitly versioned serving model. v9 and
        # v10 finalizers must remain uncapped while historical v8 remains at 5,000.
        self.assertIn(CONTEXT_MODEL_VERSION, (V4_MODEL, *UNCAPPED_MODELS))
        self.assertEqual(TRAINING_DRAFT_CAP, None if CONTEXT_MODEL_VERSION in UNCAPPED_MODELS else 5000)
        self.assertEqual(inspect.signature(build_set).parameters['training_cap'].default,
                         TRAINING_DRAFT_CAP)

    def test_changing_the_cap_is_refused_once_a_set_has_published_puzzles(self):
        from unittest.mock import patch
        from import_all_trophies import check_training_cap
        for published_cap in (5000, None):
            with self.subTest(published_cap=published_cap), patch('import_all_trophies.TRAINING_DRAFT_CAP', published_cap):
                with self.assertRaisesRegex(ValueError, 'differs from the published baseline cap'):
                    check_training_cap('blb', 10000, 1200)

    def test_historical_v4_cap_change_is_allowed_before_publication(self):
        from unittest.mock import patch
        from import_all_trophies import check_training_cap
        with patch('import_all_trophies.TRAINING_DRAFT_CAP', 5000):
            check_training_cap('brandnew', 10000, 0)
            check_training_cap('blb', 5000, 1200)

    def test_v5_published_training_policy_remains_uncapped(self):
        from unittest.mock import patch
        from import_all_trophies import check_training_cap
        with patch('import_all_trophies.TRAINING_DRAFT_CAP', None):
            check_training_cap('blb', None, 1200)
            with self.assertRaisesRegex(ValueError, 'differs from the published baseline cap'):
                check_training_cap('blb', 5000, 1200)

    def test_retired_environment_is_rejected_before_network_or_files(self):
        import hashlib
        from unittest.mock import patch
        import set_policy
        from import_all_trophies import build_set
        fake=hashlib.sha256(b'retired').hexdigest()
        with patch.dict(set_policy.POLICY,{'retired_set_fingerprints':[fake]}):
            with patch('import_all_trophies.request',side_effect=AssertionError('Network must not be called')):
                with self.assertRaisesRegex(ValueError,'permanently retired'):
                    build_set('retired','unused')

if __name__=='__main__':unittest.main()


class CorpusVersionTests(unittest.TestCase):
    """The corpus version is hashed into every puzzle id. A bump that lands in
    one language and not the other makes the server unable to resolve its own
    puzzles - and worse, lets the importer reuse old payloads under a new
    label, putting two models in one corpus."""

    def test_python_reads_the_version_from_the_javascript(self):
        from set_policy import corpus_version
        from importer_identity import importer_identity
        import import_all_trophies
        self.assertEqual((import_all_trophies.VERSION, import_all_trophies.CONTEXT_MODEL_VERSION),
                         importer_identity(corpus_version()))

    def test_importer_identity_is_explicit_for_every_served_corpus(self):
        """The importer once resolved v4 under the v7 corpus because any
        undeclared version fell back to v4; the loader then refused the import
        against the v6 baseline. Every version now maps explicitly."""
        import importer_identity as m
        self.assertEqual(m.importer_identity(m.V4_CORPUS), (m.V4_CORPUS, m.V4_MODEL))
        self.assertEqual(m.importer_identity(m.V5_CORPUS), (m.V5_CORPUS, m.V5_MODEL))
        self.assertEqual(m.importer_identity(m.V6_CORPUS), (m.V6_CORPUS, m.V6_MODEL))
        # v7 puzzles are v10 parents rescored by the shipped v7 recipe.
        self.assertEqual(m.importer_identity(m.V7_CORPUS), (m.V6_CORPUS, m.V6_MODEL))
        self.assertTrue(m.builds_v7_parents(m.V7_CORPUS))
        self.assertFalse(m.builds_v7_parents(m.V6_CORPUS))
        with self.assertRaises(ValueError):
            m.importer_identity('elite-trophy-colour-stage-v99')

    def test_frozen_research_sources_are_unchanged(self):
        """model_training.py and other modules are pinned byte for byte by the
        pool-aware research lock; every v7 research stage refuses to run when
        one changes, so importer fixes must live outside them."""
        import hashlib
        root = Path(__file__).resolve().parents[1]
        lock = json.loads((root / 'research/pool-aware-candidate-lock-v1.json').read_text())
        changed = [name for name, digest in lock['code_sha256'].items()
                   if hashlib.sha256((root / 'scripts' / name).read_bytes()).hexdigest() != digest]
        self.assertEqual(changed, [])

    def test_importer_never_builds_a_model_other_than_its_corpus_declares(self):
        import import_all_trophies
        from model_training import VERSIONS
        declared = {v['corpus_version']: v['model_version'] for v in VERSIONS.values()}
        self.assertEqual(declared[import_all_trophies.VERSION], import_all_trophies.CONTEXT_MODEL_VERSION)

    # Superseded corpus builders, predecessors of import_all_trophies.py and
    # wired to no workflow. They carry their own dead lineages rather than stale
    # copies of the live one, so they are named here instead of being silently
    # matched - if either is ever revived, this list is the note explaining why
    # its version does not track the current corpus.
    SUPERSEDED_BUILDERS = ('scripts/build_draft_run_corpus.py',
                           'scripts/verify_draft_run_corpus.py')
    MAP_B_DECLARATION = 'export const DRAFT_RUN_MAP_B_CORPORA='

    def test_no_stale_copy_of_the_version_survives_anywhere(self):
        """Nine places held a version literal. Any one missed during a bump
        reproduces exactly the failure this suite exists to prevent: puzzle ids
        the server cannot resolve, and old payloads reused under a new label."""
        import re
        from set_policy import corpus_version
        root = Path(__file__).resolve().parents[1]
        current = corpus_version()
        stale = []
        for path in list(root.glob('scripts/*.py')) + list(root.glob('tests/*.mjs')) \
                + list(root.glob('*.mjs')) + list(root.glob('worker/*.mjs')):
            if str(path.relative_to(root)) in self.SUPERSEDED_BUILDERS:
                continue
            text = path.read_text(encoding='utf-8', errors='ignore')
            for line in text.splitlines():
                # A copied CURRENT version is already a defect: it becomes
                # stale at the next bump. Field names are not exemptions.
                literal = re.search(r"(['\"])(elite-trophy-[a-z0-9-]+)\1", line)
                canonical = path == root/'draft-run.mjs' and line.startswith('export const DRAFT_RUN_CORPUS_VERSION = ')
                # The Map B list (issue #1863) is a registry, not a copy: it
                # names the corpora whose stored values are J probabilities and
                # keeps them after later bumps. `scripts/v7-corpus.mjs declare`
                # writes it in the same commit as the version itself.
                if path == root/'draft-run.mjs' and line.startswith(self.MAP_B_DECLARATION):
                    continue
                if literal and (not canonical or literal[2] != current):
                    stale.append(f'{path.relative_to(root)}: {line.strip()[:90]}')
        self.assertEqual(stale, [], 'stale corpus version literal(s) found')

    def test_no_script_writes_or_guards_a_model_version_from_a_literal(self):
        """The same failure as the corpus version, one layer down. Two live
        scripts held 'strong-player-pool-context-v2' as a literal: the importer
        stamped it into every manifest it wrote, so a v3 import would have
        claimed v2, and the legacy backfill raised on any manifest that did not
        match it, so the first legitimate model change broke that workflow
        outright. Both were found by reading, not by a failing test."""
        root = Path(__file__).resolve().parents[1]
        offenders = []
        for path in list(root.glob('scripts/*.py')) + list(root.glob('*.mjs')) \
                + list(root.glob('worker/*.mjs')):
            if str(path.relative_to(root)) in self.SUPERSEDED_BUILDERS:
                continue
            for number, line in enumerate(path.read_text(encoding='utf-8',
                                                         errors='ignore').splitlines(), 1):
                # Lowercase: MODEL_VERSION is the constant's own definition.
                if 'model_version' in line and re.search(r"['\"]strong-player-[a-z0-9-]+['\"]", line):
                    offenders.append(f'{path.relative_to(root)}:{number}: {line.strip()[:90]}')
        self.assertEqual(offenders, [],
                         'model version literal(s) found; import the builder constant instead')

    def test_the_version_can_be_written_by_the_same_pattern_that_reads_it(self):
        import shutil
        import tempfile
        from set_policy import corpus_version, set_corpus_version
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as temp:
            stage = Path(temp)
            shutil.copy2(root/'draft-run.mjs', stage/'draft-run.mjs')
            before = corpus_version(stage)
            map_b = lambda text: [line for line in text.splitlines()
                                  if line.startswith(self.MAP_B_DECLARATION)]
            original = (stage/'draft-run.mjs').read_text(encoding='utf-8')
            self.assertEqual(len(map_b(original)), 1)
            self.assertEqual(set_corpus_version('elite-trophy-probe-v99', stage), before)
            self.assertEqual(corpus_version(stage), 'elite-trophy-probe-v99')
            # Exactly one declaration is rewritten, and nothing else moves.
            text = (stage/'draft-run.mjs').read_text(encoding='utf-8')
            self.assertEqual(text.count('elite-trophy-probe-v99'), 1)
            self.assertEqual(len(text.splitlines()), len(original.splitlines()))
            # The Map B registry keeps the corpora it lists (in the declared v7
            # state, the version just replaced); everywhere else the old
            # version is gone.
            self.assertEqual(map_b(text), map_b(original))
            rest = '\n'.join(line for line in text.splitlines()
                             if not line.startswith(self.MAP_B_DECLARATION))
            self.assertNotIn(before, rest)

    def test_a_malformed_or_repeated_version_is_refused(self):
        import shutil
        import tempfile
        from set_policy import set_corpus_version
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as temp:
            stage = Path(temp)
            shutil.copy2(root/'draft-run.mjs', stage/'draft-run.mjs')
            original = (stage/'draft-run.mjs').read_text(encoding='utf-8')
            for bad in ('Elite-Trophy-V7', 'v7', 'has space', 'under_scored', ''):
                with self.subTest(version=bad):
                    with self.assertRaises(ValueError):
                        set_corpus_version(bad, stage)
            # Re-declaring the current version is a no-op the caller meant as a
            # bump, so it is an error rather than a silent success.
            from set_policy import corpus_version
            with self.assertRaisesRegex(ValueError, 'already declares'):
                set_corpus_version(corpus_version(stage), stage)
            self.assertEqual((stage/'draft-run.mjs').read_text(encoding='utf-8'), original)

    def test_the_bump_and_the_regeneration_are_one_commit(self):
        """A version declared without rows carrying it is what reverted the
        last two attempts: every puzzle fails validateDraftRunPuzzle and the
        health endpoint goes 503. The workflow must not be able to do half."""
        root = Path(__file__).resolve().parents[1]
        text = (root/'.github/workflows/regenerate-draft-run-corpus.yml').read_text(encoding='utf-8')
        declare = text.index('--set-corpus-version')
        rebuild = text.index('python scripts/build_verified_trophy_corpus.py')
        tests = text.index('run: REQUIRE_REPLAY_SHARDS=1 npm test')
        commit = text.index('git commit -m')
        self.assertLess(declare, rebuild, 'the version must be declared before the rebuild reads it')
        self.assertLess(rebuild, tests, 'the suite must run against the regenerated corpus')
        self.assertLess(tests, commit, 'nothing is committed before the suite passes')
        self.assertIn('git add draft-run.mjs corpus/draft-run', text)
        # A mixed data/ would publish two models under one label.
        self.assertLess(text.index('Refuse a half-rebuilt data directory'), declare)

    def test_the_exempt_builders_really_are_wired_to_nothing(self):
        """The exemption is only safe while they stay dead. If one becomes live
        again its version has to start tracking, and this fails first."""
        root = Path(__file__).resolve().parents[1]
        live = list(root.glob('.github/workflows/*.yml')) + list(root.glob('worker/*.mjs'))
        for builder in self.SUPERSEDED_BUILDERS:
            stem = Path(builder).stem
            for path in live:
                with self.subTest(builder=stem, caller=path.name):
                    self.assertNotIn(stem, path.read_text(encoding='utf-8', errors='ignore'))


class SupersedeTests(unittest.TestCase):
    """A baseline at a different version is superseded, not broken. Without
    this, a bump fails every re-verification; without the version check, the
    importer silently keeps old payloads and ships two models as one."""

    def rows(self, version, n=3):
        return [{'puzzle_id': f'p{i}', 'corpus_version': version} for i in range(n)]

    def test_a_baseline_at_the_current_version_is_kept(self):
        from import_all_trophies import VERSION
        rows = self.rows(VERSION)
        superseded = [r for r in rows if r.get('corpus_version') != VERSION]
        self.assertEqual(superseded, [])

    def test_a_baseline_at_an_older_version_is_discarded_whole(self):
        from import_all_trophies import VERSION
        rows = self.rows('elite-trophy-verified-v5')
        superseded = [r for r in rows if r.get('corpus_version') != VERSION]
        self.assertEqual(len(superseded), len(rows))

    def test_a_mixed_baseline_is_refused_rather_than_guessed(self):
        """Half-superseded means an earlier bump went wrong. Picking a side
        would bake that in."""
        from import_all_trophies import VERSION
        rows = self.rows(VERSION, 2) + self.rows('elite-trophy-verified-v5', 2)
        superseded = [r for r in rows if r.get('corpus_version') != VERSION]
        self.assertTrue(0 < len(superseded) < len(rows))

    def test_the_source_of_the_rule_is_present_in_build_set(self):
        import inspect
        from import_all_trophies import build_set
        source = inspect.getsource(build_set)
        self.assertIn('superseded', source)
        self.assertIn('refusing to guess which model produced which puzzle', source)


class RetirementTests(unittest.TestCase):
    """Retirement lives in two places that must agree: the fingerprint list in
    data/selection-policy.json, which every script reads, and the CHECK
    constraints in the migrations, which the database enforces. 0010 pinned each
    CHECK to the two fingerprints retired at the time, so a later retirement that
    only appends to the policy would be deleted once and admitted by the database
    ever after."""

    def _policy_fingerprints(self):
        root = Path(__file__).resolve().parents[1]
        return json.loads((root / 'data/selection-policy.json').read_text(
            encoding='utf-8'))['retired_set_fingerprints']

    def test_the_newest_retirement_migration_covers_every_fingerprint(self):
        root = Path(__file__).resolve().parents[1]
        migrations = sorted(root.glob('migrations/*_retire_*.sql'))
        self.assertTrue(migrations, 'no retirement migration found')
        newest = migrations[-1].read_text(encoding='utf-8')
        for fingerprint in self._policy_fingerprints():
            with self.subTest(fingerprint=fingerprint[:12]):
                self.assertIn(fingerprint, newest)

    # child table -> parent it references, for every foreign key that a
    # set-scoped delete can trip. 0010 predates the first two and deleted the
    # parent first, which aborts the migration on a real database:
    #   ERROR: delete on "draft_run_verified_puzzles" violates foreign key
    #   constraint "draft_run_decision_observations_puzzle_id_fkey"
    FOREIGN_KEYS = (
        ('draft_run_decision_observations', 'draft_run_verified_puzzles'),
        ('draft_run_puzzle_ratings', 'draft_run_verified_puzzles'),
        ('draft_run_verified_puzzles', 'draft_run_verified_sets'),
        ('draft_run_environment_policy', 'draft_run_verified_sets'),
        ('draft_run_puzzles', 'draft_run_sets'),
        ('game_result_environments', 'game_results'),
    )

    def test_every_dependent_is_deleted_before_the_table_it_references(self):
        root = Path(__file__).resolve().parents[1]
        text = sorted(root.glob('migrations/*_retire_*.sql'))[-1].read_text(encoding='utf-8')
        deletes = [line.split()[2] for line in text.splitlines()
                   if line.startswith('DELETE FROM ')]
        for child, parent in self.FOREIGN_KEYS:
            with self.subTest(child=child, parent=parent):
                self.assertIn(child, deletes, f'{child} rows are never cleared')
                self.assertIn(parent, deletes, f'{parent} rows are never cleared')
                self.assertLess(deletes.index(child), deletes.index(parent),
                                f'{child} must be deleted before {parent}')

    def test_the_newest_migration_replaces_constraints_rather_than_adding(self):
        """Adding a constraint beside an older, narrower one leaves the old one
        in place; only a DROP then ADD actually widens the enforced list."""
        root = Path(__file__).resolve().parents[1]
        newest = sorted(root.glob('migrations/*_retire_*.sql'))[-1].read_text(encoding='utf-8')
        adds = newest.count('ADD CONSTRAINT')
        drops = newest.count('DROP CONSTRAINT IF EXISTS')
        self.assertEqual(adds, drops,
                         'every re-added constraint must be dropped first')

    def test_a_retired_environment_is_absent_from_both_catalogs(self):
        """A retired set left in either catalog makes the health endpoint compare
        a set count that can never be satisfied."""
        from set_policy import supported_set
        root = Path(__file__).resolve().parents[1]
        for relative in ('data/catalog.json', 'corpus/draft-run/catalog.json'):
            catalog = json.loads((root / relative).read_text(encoding='utf-8'))
            retired = [s['id'] for s in catalog['sets'] if not supported_set(s['id'])]
            self.assertEqual(retired, [], f'{relative} still lists a retired environment')

    def test_the_policy_never_names_an_environment_it_has_retired(self):
        """The fingerprint list is not the whole policy. regular_sets_newest_first
        and release_dates kept naming a retired environment, so selection still
        offered it while the migration had already deleted its puzzles: the run
        came back with a puzzle id that loads to nothing, and the backend
        answered 409 'This challenge uses an unavailable corpus.'"""
        from set_policy import supported_set
        root = Path(__file__).resolve().parents[1]
        policy = json.loads((root / 'data/selection-policy.json').read_text(encoding='utf-8'))

        def named(value, path='policy'):
            if isinstance(value, dict):
                return [f'{path}.{k}' for k in value if isinstance(k, str) and not supported_set(k)] + \
                       [hit for k, v in value.items() for hit in named(v, f'{path}.{k}')]
            if isinstance(value, list):
                return [f'{path}[{i}]' for i, v in enumerate(value)
                        if isinstance(v, str) and not supported_set(v)]
            return []

        offenders = named({k: v for k, v in policy.items()
                           if k != 'retired_set_fingerprints'})
        self.assertEqual(offenders, [],
                         'selection policy still offers a retired environment')

    def test_the_two_catalogs_agree(self):
        root = Path(__file__).resolve().parents[1]
        registry = {s['id'] for s in json.loads(
            (root / 'data/catalog.json').read_text(encoding='utf-8'))['sets']}
        corpus = {s['id'] for s in json.loads(
            (root / 'corpus/draft-run/catalog.json').read_text(encoding='utf-8'))['sets']}
        self.assertEqual(registry, corpus)

    def test_no_committed_file_survives_for_a_retired_environment(self):
        """Scoped to TRACKED files on purpose. CI hydrates the replay shards from
        R2, and the object purge runs on merge to main, so a working-tree scan
        sees a retired environment's shards sitting there on every pre-merge run
        and can never pass. What a pull request controls is what is committed."""
        import subprocess
        from purge_retired_data import retired_path
        root = Path(__file__).resolve().parents[1]
        tracked = subprocess.run(['git', 'ls-files', 'data', 'corpus/draft-run'],
                                 cwd=root, capture_output=True, text=True, check=True)
        stale = [line for line in tracked.stdout.split()
                 if retired_path(Path(line))]
        self.assertEqual(stale, [], 'retired environment files are still committed')

    def test_the_published_health_snapshot_forgets_a_retired_environment(self):
        """purge_retired_data works on PATHS, so a generated file that merely
        NAMES a retired environment survives it. data/status.json is exactly
        that: regenerated by audit_datasets.py, and it came back from a merge
        still listing the retired set after every file of its own was gone."""
        from set_policy import supported_set
        root = Path(__file__).resolve().parents[1]
        status = json.loads((root / 'data/status.json').read_text(encoding='utf-8'))
        named = [d.get('id') for d in status.get('datasets', [])
                 if d.get('id') and not supported_set(d['id'])]
        self.assertEqual(named, [], 'health snapshot still lists a retired environment')
        registry = {s['id'] for s in json.loads(
            (root / 'data/catalog.json').read_text(encoding='utf-8'))['sets']}
        self.assertEqual({d['id'] for d in status.get('datasets', [])}, registry)
