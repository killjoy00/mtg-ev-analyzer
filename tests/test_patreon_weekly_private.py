import base64
import hashlib
import importlib.util
import os
import sys
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).parents[1] / 'scripts' / 'patreon-desktop'
sys.path.insert(0, str(ROOT))
try:
    spec = importlib.util.spec_from_file_location('weekly_private_bridge_fixture', ROOT / 'weekly_private_bridge.py')
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    setup_spec = importlib.util.spec_from_file_location('weekly_setup_fixture', ROOT / 'weekly_setup.py')
    setup = importlib.util.module_from_spec(setup_spec)
    setup_spec.loader.exec_module(setup)
finally:
    sys.path.remove(str(ROOT))

IMAGE = b'\xff\xd8\xff' + b'x' * 6000
POST = {'title': 'Pack One Weekly | 2026-11-29',
        'body': 'Play Pack One: https://packone.pro/\nDownload on the App Store: https://apps.apple.com/app/id6814318676\nGet it on Google Play: https://play.google.com/store/apps/details?id=pro.packone.app',
        'image_sha256': hashlib.sha256(IMAGE).hexdigest()}
FLAGS = {'PACKONE_WEEKLY_PRIVATE_RUNTIME': 'true',
         'PACKONE_WEEKLY_PUBLICATION_ENABLED': 'true',
         'PACKONE_WEEKLY_NOTICE_VERIFIED': 'true'}

class WeeklyPrivateBridgeTests(unittest.TestCase):
    def test_private_environment_is_explicit_and_ci_is_denied(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(bridge.allowed_environment())
        with patch.dict(os.environ, FLAGS, clear=True):
            self.assertTrue(bridge.allowed_environment())
            with patch.dict(os.environ, {'CI': 'true'}):
                self.assertFalse(bridge.allowed_environment())

    def test_recap_caption_contains_actual_allowed_hyperlinks(self):
        markup = bridge.patreon_options(POST, 'everyone')['description']['value']
        self.assertIn('<a href="https://packone.pro/">Play Pack One</a>', markup)
        self.assertIn('<a href="https://apps.apple.com/app/id6814318676">Download on the App Store</a>', markup)
        self.assertIn('<a href="https://play.google.com/store/apps/details?id=pro.packone.app">Get it on Google Play</a>', markup)
        unsafe = {**POST, 'body': 'Play Pack One: https://evil.example/'}
        self.assertNotIn('<a href=', bridge.patreon_options(unsafe, 'everyone')['description']['value'])

    def test_season_titles_and_source_allowlist(self):
        for title in ('Pack One Season Results & Awards | Fixture Set', 'Pack One Midseason Set Guide | Fixture Set', 'Pack One Lab | Fixture question'):
            feed = {**POST, 'title': title}
            self.assertEqual(bridge.valid_payload(feed)['title'], title)
            source = 'https://www.17lands.com/deck_color_data?expansion=TRK&format=PremierDraft&time_period=ALL_TIME&separate_splashes=true'
            feed['body'] += '\n17Lands source: ' + source
            markup = bridge.patreon_options(feed, 'everyone')['description']['value']
            self.assertIn('>17Lands source</a>', markup)
            self.assertIn('>Play Pack One</a>', markup)
            feed['body'] = feed['body'].replace('www.17lands.com', 'evil.example')
            self.assertNotIn('>17Lands source</a>', bridge.patreon_options(feed, 'everyone')['description']['value'])
        with self.assertRaises(Exception):
            bridge.valid_payload({**POST, 'title': 'Pack One Season Results & Awards | Fixture\nOther'})

    def test_stage_does_not_queue_or_allow_mismatched_art(self):
        client = Mock()
        client.account.return_value = ('fixture-account', 'everyone')
        client.existing.return_value = False
        client.create.return_value = 'fixture-draft'
        data = {**POST, 'action': 'stage', 'image_b64': base64.b64encode(IMAGE).decode()}
        self.assertEqual(bridge.handle(data, client), {'id': 'fixture-draft'})
        client.create.assert_called_once_with(POST, IMAGE, 'fixture-account', 'everyone')
        client.request.assert_not_called()
        with self.assertRaises(Exception):
            bridge.handle({**data, 'image_sha256': '0' * 64}, client)
        self.assertEqual(client.create.call_count, 1)

    def test_queue_rechecks_exact_draft_before_single_submission(self):
        client = Mock()
        client.account.return_value = ('fixture-account', 'everyone')
        client.history.return_value = (False, [{'submission': {'_id': 'fixture-draft'}}])
        package = {'synthetic': True}
        client.request.side_effect = [package, None]
        data = {**POST, 'action': 'queue', 'id': 'fixture-draft', 'image_size': len(IMAGE)}
        with patch.object(bridge, 'verify_package') as verify, patch.object(bridge, 'verify_draft_image') as verify_image:
            self.assertEqual(bridge.handle(data, client), {'queued': True})
            verify.assert_called_once()
            verify_image.assert_called_once_with(package, POST['image_sha256'])
        self.assertEqual([call.args[:2] for call in client.request.call_args_list],
                         [('GET', '/submission/fixture-draft?packaged=true'), ('POST', '/post/queue/fixture-draft')])
        client.history.return_value = (True, [])
        with self.assertRaises(Exception):
            bridge.handle(data, client)
        self.assertEqual(client.request.call_count, 2)

class WeeklyPublisherSetupTests(unittest.TestCase):
    def test_connection_and_native_review_status_are_executable(self):
        config = {'pairing': 'fixture', 'enabled': True}
        for code in ['native-editor-connected', 'native-editor-browser-closed', 'native-editor-creator-mismatch']:
            with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+code+'\n')):
                self.assertEqual(setup.run_tick(ROOT, config, native_connect=True), code)
                self.assertTrue(setup.NATIVE_CONNECTION_MESSAGES[code])
        import json
        status = {key: 'outside-window' for key in setup.LANES}
        status['recap'] = 'review-audience'
        status['email'] = 'email-none'
        with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+json.dumps(status)+'\n')):
            self.assertEqual(setup.run_tick(ROOT, config), status)
            self.assertIn('public audience', setup.LANE_MESSAGES[status['recap']])
        with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:native-diagnostic-verified\n')) as run:
            self.assertEqual(setup.run_tick(ROOT, config, diagnostic=True), 'native-diagnostic-verified')
            self.assertIn('--test-native-editor', run.call_args.args[0])
        code = 'native-diagnostic-layout-t0-b1-p1-e2-i0-s1-v1-n1-rnew'
        with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+code+'\n')):
            self.assertEqual(setup.run_tick(ROOT, config, diagnostic=True), code)
            self.assertIn('title not recognized', setup.diagnostic_layout_message(code))
            self.assertIn('rich body found', setup.diagnostic_layout_message(code))
        audience = 'native-diagnostic-audience-selection'
        with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+audience+'\n')):
            self.assertEqual(setup.run_tick(ROOT, config, diagnostic=True), audience)
            self.assertIn('selected radio state', setup.DIAGNOSTIC_MESSAGES[audience])
        for stage in ('marker', 'plus', 'menu', 'dialog', 'file', 'confirm', 'inserted', 'alt'):
            inline = 'native-diagnostic-inline-' + stage
            with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+inline+'\n')):
                self.assertEqual(setup.run_tick(ROOT, config, diagnostic=True), inline)
                self.assertIn('Inline image:', setup.DIAGNOSTIC_MESSAGES[inline])
        for unsafe in (code+'-secret', 'native-diagnostic-layout-t0-b1-p1-e99-i0-s1-v1-rnew', 'draft data', {'code': code}):
            self.assertIsNone(setup.diagnostic_layout_message(unsafe))


class FreshPublisherTests(unittest.TestCase):
    def test_clean_local_generation_does_not_read_old_pairing(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            local = Path(d)
            old = local / 'PackOneWeekly'
            old.mkdir()
            (old / 'settings.dpapi').write_bytes(b'old fixture')
            with patch.object(setup, 'APP', local / 'PackOnePublisher'), patch.object(setup, 'CONFIG', local / 'PackOnePublisher' / 'settings.dpapi'):
                self.assertEqual(setup.load_config(), {'pairing': '', 'enabled': False})
            self.assertEqual((old / 'settings.dpapi').read_bytes(), b'old fixture')

    def test_new_shell_distinguishes_each_lane_and_email_without_bridge(self):
        import json
        result = {'recap': 'draft-ready', 'pick': 'outside-window', 'season': 'draft-incomplete',
                  'guide': 'guide-draft-awaiting-approval', 'email': 'email-pending'}
        with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+json.dumps(result)+'\n')) as run:
            self.assertEqual(setup.run_tick(ROOT, {'pairing': 'fixture', 'enabled': True}), result)
            self.assertNotIn('PACKONE_WEEKLY_BRIDGE_EXE', run.call_args.kwargs['env'])
        for code in setup.CONNECTION_MESSAGES:
            with patch.object(setup.subprocess, 'run', return_value=Mock(returncode=0, stdout='pack-one-publisher:'+code+'\n')):
                self.assertEqual(setup.run_tick(ROOT, {'pairing': 'fixture', 'enabled': False}, check=True), code)

if __name__ == '__main__':
    unittest.main()
