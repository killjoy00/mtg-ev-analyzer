import copy
import datetime as dt
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock

spec = importlib.util.spec_from_file_location('packone_patreon', Path(__file__).parents[1] / 'scripts/patreon-desktop/packone_patreon.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def fixture():
    now = dt.datetime.now(dt.timezone.utc)
    today = now.astimezone(bridge.ZoneInfo('America/Los_Angeles')).date()
    day = str(today - dt.timedelta(days=1))
    cover = b'\xff\xd8\xff' + b'x' * 6000
    feed = {'version': 1, 'publication_day': str(today), 'feature_day': day,
            'campaign_id': bridge.CAMPAIGN, 'public': True,
            'title': "Pack One's Contested Daily Pick " + day,
            'body': day + '\nhttps://packone.pro/', 'image_path': str(today) + '/featured-cover.jpg',
            'image_sha256': hashlib.sha256(cover).hexdigest(), 'checked_at': now.isoformat(),
            'read_check': 'ok', 'verified_public_url': None}
    return feed, cover


class FakeClient:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    def account(self):
        return 'account', 'everyone'

    def existing(self, title):
        return False

    def edition_history(self, feed, account_id):
        return False, []

    def create(self, *args):
        self.calls.append('create')
        return 'submission'

    def request(self, method, path):
        self.calls.append('queue')
        if self.fail:
            raise TimeoutError('ambiguous')


class DraftApp:
    """Source-derived PostyBirb contract: creation adds an unrated default part."""
    def __init__(self, root, feed, cover):
        self.image = root / 'stored.jpg'
        self.image.write_bytes(cover)
        self.cover = cover
        self.feed = feed
        self.calls = []
        self.logs = []
        self.multiple = False
        self.fail_patch = False
        self.fail_queue = False
        self.created_parts = []
        self.package = {'parts': {
            'default': {'accountId': 'default', 'website': 'default', 'isDefault': True,
                        'data': {'title': 'featured-cover', 'description': {'value': '', 'overwriteDefault': False}},
                        'postStatus': 'UNPOSTED'},
            'account': {'accountId': 'account', 'website': 'Patreon', 'isDefault': False,
                        'data': bridge.patreon_options(feed, 'everyone'), 'postStatus': 'UNPOSTED'}},
            'submission': {'_id': 'draft123', 'type': 'FILE', 'isPosting': False, 'isQueued': False,
                           'schedule': {}, 'additional': [],
                           'primary': {'mimetype': 'image/jpeg', 'size': len(cover), 'location': str(self.image)}},
            'problems': {}, 'hasProblems': False}
        self.validate()

    def validate(self):
        errors = [] if self.package['parts']['default']['data'].get('rating') else ['Please provide a rating.']
        self.package['problems'] = {'default': {'problems': errors}}
        self.package['hasProblems'] = bool(errors)

    def client(self):
        client = object.__new__(bridge.PostyBirb)
        client.request = self.request
        client.account = lambda: ('account', 'everyone')
        return client

    def request(self, method, path, body=None, content_type=None):
        if path == '/submission-log/FILE':
            return self.logs
        if path == '/submission?type=FILE&packaged=true':
            return [copy.deepcopy(self.package)] * (2 if self.multiple else 1)
        if path == '/submission/draft123?packaged=true':
            return copy.deepcopy(self.package)
        if path == '/submission/create':
            self.calls.append('create')
            boundary = content_type.split('boundary=')[1].encode()
            piece = next(p for p in body.split(b'--' + boundary) if b'name="parts"' in p)
            parts = json.loads(piece.split(b'\r\n\r\n', 1)[1].strip())
            self.created_parts = [p['accountId'] for p in parts]
            for part in parts:
                self.package['parts'][part['accountId']] = {**part, 'postStatus': 'UNPOSTED'}
            self.validate()
            assert self.cover in body
            return {'_id': 'draft123'}
        if method == 'PATCH' and path == '/submission/update':
            self.calls.append('patch')
            assert body['id'] == 'draft123' and body['removedParts'] == []
            assert len(body['parts']) == 1 and body['parts'][0]['accountId'] == 'default'
            original = self.package['parts']['default']
            expected = {**original, 'data': {**original['data'], 'rating': 'general'}}
            assert body['parts'][0] == expected
            self.package['parts']['default'] = body['parts'][0]
            self.validate()
            if self.fail_patch:
                raise TimeoutError('rating update response lost')
            return copy.deepcopy(self.package)
        if path == '/post/queue/draft123':
            self.calls.append('queue')
            assert not self.package['hasProblems']
            if self.fail_queue:
                raise TimeoutError('queue response lost')
            return None
        raise AssertionError('Unexpected local request')


class DesktopTests(unittest.TestCase):
    @staticmethod
    def weekly_edition(wed, day, cover, title='Pack One Pick of the Week'):
        date = wed.astimezone(bridge.ZoneInfo('America/Chicago')).date()
        end = date - dt.timedelta(days=3)
        start = end - dt.timedelta(days=6)
        feed = {'version': 2, 'kind': 'pick-of-week', 'publication_day': str(date),
                'week_start': str(start), 'week_end': str(end), 'feature_day': day,
                'campaign_id': bridge.CAMPAIGN, 'public': True, 'title': title,
                'body': 'Reality Fracture · P1P2 · ' + day + '\n\nPlay today’s Daily: https://packone.pro/',
                'image_path': str(date) + '/featured-cover.jpg',
                'image_sha256': hashlib.sha256(cover).hexdigest(), 'checked_at': wed.isoformat(),
                'read_check': 'ok', 'verified_public_url': None,
                'publication_key': 'pick-of-week:' + str(date)}
        feed['edition_sha256'] = bridge.edition_hash(feed)
        return feed

    def test_same_headline_two_weeks_and_server_defined_future_title(self):
        wed = dt.datetime(2026, 12, 2, 16, tzinfo=dt.timezone.utc)
        _, cover = fixture()
        first = self.weekly_edition(wed, '2026-11-27', cover)
        second_wed = wed + dt.timedelta(days=7)
        second = self.weekly_edition(second_wed, '2026-12-04', cover)
        self.assertEqual(first['title'], second['title'])
        self.assertNotEqual(first['publication_key'], second['publication_key'])
        self.assertNotEqual(first['edition_sha256'], second['edition_sha256'])
        retitled = {**second, 'title': 'A different future editorial headline'}
        self.assertEqual(bridge.edition_hash(retitled), second['edition_sha256'])
        bridge.validate_feed(retitled, now=second_wed)
        for changes in [{'publication_key': first['publication_key']}, {'edition_sha256': first['edition_sha256']},
                        {'body': second['body']+' edited'}, {'title': 'Bad\nTitle'}]:
            with self.assertRaises(bridge.BridgeError):
                bridge.validate_feed({**second, **changes}, now=second_wed)
        client = FakeClient()
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            for now, feed in [(wed, first), (second_wed, second)]:
                fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
                self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: now), 'queued-awaiting-verification')
                thu = now+dt.timedelta(days=1)
                feed['checked_at'] = thu.isoformat()
                self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: thu), 'queued-awaiting-verification')
                record = json.loads((Path(root)/(feed['publication_day']+'.json')).read_text())
                self.assertEqual(record['publication_key'], feed['publication_key'])
                self.assertEqual(record['edition_sha256'], feed['edition_sha256'])
                self.assertEqual(record['state'], 'queued')
            self.assertEqual(client.calls, ['create','queue','create','queue'])
            self.assertEqual(len(list(Path(root).glob('20*.json'))),2)
            second['title'] = 'Changed after claim'
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: thu), 'review-required')
            self.assertEqual(client.calls, ['create','queue','create','queue'])

    def test_edition_history_ignores_proven_prior_edition_but_refuses_ambiguous_or_changed_current(self):
        wed = dt.datetime(2026, 12, 9, 16, tzinfo=dt.timezone.utc)
        _, cover = fixture()
        current = self.weekly_edition(wed, '2026-12-04', cover)
        prior = self.weekly_edition(wed-dt.timedelta(days=7), '2026-11-27', cover)
        with tempfile.TemporaryDirectory() as root:
            app = DraftApp(Path(root), current, cover)
            client = app.client()
            old_part = {'website':'Patreon','accountId':'account','data':bridge.patreon_options(prior,'everyone')}
            app.logs = [{'parts':[{'part':old_part}]}]
            logged, drafts = client.edition_history(current, 'account')
            self.assertFalse(logged)
            self.assertEqual(len(drafts),1)
            journal = bridge.Journal(Path(root)/'journal')
            journal.claim(current)
            fetch = lambda path: json.dumps(current).encode() if path == 'latest.json' else cover
            bridge.run_once(True, fetch, app.client, journal, weekly_only=True, clock=lambda:wed)
            self.assertEqual(app.calls,['patch','queue'])
            for data in [dict(old_part['data'],description=None),dict(bridge.patreon_options(current,'everyone'),title='Renamed edition'),
                         dict(bridge.patreon_options(current,'everyone'),description={'value':'<p>Changed body</p>'})]:
                app.logs = [{'parts':[{'part':{**old_part,'data':data}}]}]
                with self.assertRaises(bridge.BridgeError):
                    client.edition_history(current,'account')
            app.logs = [{'parts':[{'part':{'website':'Patreon','accountId':'account','data':bridge.patreon_options(current,'everyone')}}]}]
            self.assertTrue(client.edition_history(current,'account')[0])

    def test_identical_headline_ambiguous_queue_stays_protected(self):
        wed = dt.datetime(2026, 12, 9, 16, tzinfo=dt.timezone.utc)
        _, cover = fixture()
        feed = self.weekly_edition(wed,'2026-12-04',cover)
        client = FakeClient(fail=True)
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
            self.assertEqual(bridge.weekly_pick_tick(fetch,lambda:client,journal,lambda:wed),'failed-closed')
            thu=wed+dt.timedelta(days=1)
            feed['checked_at']=thu.isoformat()
            self.assertEqual(bridge.weekly_pick_tick(fetch,lambda:client,journal,lambda:thu),'review-required')
            self.assertEqual(client.calls,['create','queue'])
            record=json.loads((Path(root)/(feed['publication_day']+'.json')).read_text())
            self.assertEqual(record['edition_sha256'],feed['edition_sha256'])
            self.assertEqual(record['state'],'queue-uncertain')

    def test_unified_pick_rejects_legacy_feed_and_uses_same_wednesday_journal(self):
        wed = dt.datetime(2026, 12, 2, 16, tzinfo=dt.timezone.utc)
        thu = wed + dt.timedelta(days=1)
        feed, cover = fixture()
        client = FakeClient()
        fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: wed), 'waiting-feed')
            self.assertEqual(client.calls, [])
            feed.update(version=2, kind='pick-of-week', publication_day='2026-12-02',
                        week_start='2026-11-23', week_end='2026-11-29',
                        feature_day='2026-11-27', title='Pack One Pick of the Week — 2026-11-29',
                        body='2026-11-27\nhttps://packone.pro/',
                        image_path='2026-12-02/featured-cover.jpg', checked_at=wed.isoformat())
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: wed), 'queued-awaiting-verification')
            feed['checked_at'] = thu.isoformat()
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: thu), 'queued-awaiting-verification')
            self.assertEqual(client.calls, ['create', 'queue'])
            feed['verified_public_url'] = 'https://www.patreon.com/posts/123'
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: thu), 'public-confirmed')
            self.assertEqual(bridge.weekly_pick_tick(lambda _: self.fail('off-day network'), lambda: client,
                                                     journal, lambda: thu + dt.timedelta(days=1)), 'outside-window')

    def test_unified_pick_does_not_retry_an_ambiguous_wednesday_handoff_on_thursday(self):
        wed = dt.datetime(2026, 12, 2, 16, tzinfo=dt.timezone.utc)
        thu = wed + dt.timedelta(days=1)
        feed, cover = fixture()
        feed.update(version=2, kind='pick-of-week', publication_day='2026-12-02',
                    week_start='2026-11-23', week_end='2026-11-29',
                    feature_day='2026-11-27', title='Pack One Pick of the Week — 2026-11-29',
                    body='2026-11-27\nhttps://packone.pro/',
                    image_path='2026-12-02/featured-cover.jpg', checked_at=wed.isoformat())
        fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
        client = FakeClient(fail=True)
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: wed), 'failed-closed')
            feed['checked_at'] = thu.isoformat()
            self.assertEqual(bridge.weekly_pick_tick(fetch, lambda: client, journal, lambda: thu), 'review-required')
            self.assertEqual(client.calls, ['create', 'queue'])

    def test_legacy_takeover_disables_startup_without_erasing_receipts(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            journal_path = root / '2026-12-02.json'
            journal_path.write_text('{"state":"queue-uncertain","title":"fixture"}')
            (root / 'automatic.json').write_text('{"enabled":true,"verified_once":true}')
            bridge.disable_legacy_automatic(root)
            self.assertEqual(json.loads((root / 'automatic.json').read_text()),
                             {'enabled': False, 'verified_once': True})
            self.assertEqual(journal_path.read_text(), '{"state":"queue-uncertain","title":"fixture"}')

    def test_feed_rejects_stale_paid_wrong_campaign_and_wrong_image(self):
        feed, _ = fixture()
        bridge.validate_feed(feed)
        for key, value in [('publication_day', '2000-01-01'), ('public', False),
                           ('campaign_id', 'other'), ('image_path', '../private'),
                           ('checked_at', '2000-01-01T00:00:00Z'),
                           ('verified_public_url', 'https://evil.test/posts/12')]:
            with self.subTest(key=key), self.assertRaises(bridge.BridgeError):
                bridge.validate_feed({**feed, key: value})

    def test_title_wording_can_change_without_losing_date_provenance(self):
        feed, _ = fixture()
        day = feed['feature_day']
        for title in ["Pack One's Contested Daily Pick " + day,
                      'Legacy headline | Pack One Daily ' + day,
                      'Pack One draft discussion ' + day]:
            bridge.validate_feed({**feed, 'title': title})
        for title in ['Missing date', "Pack One's Contested Daily Pick 2000-01-01",
                      day + ' and 2026-01-01']:
            with self.assertRaises(bridge.BridgeError):
                bridge.validate_feed({**feed, 'title': title})

    def test_weekly_wednesday_thursday_share_the_same_receipt(self):
        wed = dt.datetime(2026, 12, 2, 16, tzinfo=dt.timezone.utc)
        thu = wed + dt.timedelta(days=1)
        feed, _ = fixture()
        feed.update(version=2, kind='pick-of-week', publication_day='2026-12-02',
                    week_start='2026-11-23', week_end='2026-11-29',
                    feature_day='2026-11-27', title='Pack One Pick of the Week — 2026-11-29',
                    body='2026-11-27\nhttps://packone.pro/',
                    image_path='2026-12-02/featured-cover.jpg',
                    checked_at=wed.isoformat())
        bridge.validate_feed(feed, now=wed)
        backup = {**feed, 'checked_at': thu.isoformat()}
        bridge.validate_feed(backup, now=thu)
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            claim = journal.claim(feed)
            journal.record(claim, 'queue-uncertain', title=feed['title'])
            with self.assertRaises(bridge.BridgeError):
                journal.recovery_claim(backup)
        for now in [wed-dt.timedelta(days=1), thu+dt.timedelta(days=1)]:
            with self.assertRaises(bridge.BridgeError):
                bridge.validate_feed({**feed, 'checked_at': now.isoformat()}, now=now)
        for changes in [{'week_end': '2026-11-22'}, {'publication_day': '2026-12-03'},
                        {'feature_day': '2026-11-30'}, {'title': 'different title'}]:
            with self.assertRaises(bridge.BridgeError):
                bridge.validate_feed({**backup, **changes}, now=thu)

    def test_exact_image_and_single_durable_claim(self):
        feed, cover = fixture()
        client = FakeClient()
        fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            bridge.run_once(True, fetch, lambda: client, journal)
            with self.assertRaises(bridge.BridgeError):
                bridge.run_once(True, fetch, lambda: client, journal)
            self.assertEqual(client.calls, ['create', 'queue'])
            record = json.loads(next(Path(root).glob('20*.json')).read_text())
            self.assertEqual(record['state'], 'queued')

    def test_ambiguous_queue_is_never_retried_after_restart(self):
        feed, cover = fixture()
        client = FakeClient(fail=True)
        fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
        with tempfile.TemporaryDirectory() as root:
            journal = bridge.Journal(Path(root))
            with self.assertRaises(TimeoutError):
                bridge.run_once(True, fetch, lambda: client, journal)
            with self.assertRaises(bridge.BridgeError):
                bridge.run_once(True, fetch, lambda: client, bridge.Journal(Path(root)))
            self.assertEqual(client.calls, ['create', 'queue'])
            self.assertEqual(json.loads(next(Path(root).glob('20*.json')).read_text())['state'], 'queue-uncertain')

    def test_image_mismatch_and_existing_draft_never_mutate(self):
        feed, cover = fixture()
        client = FakeClient()
        fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover + b'changed'
        with self.assertRaises(bridge.BridgeError):
            bridge.run_once(True, fetch, lambda: client)
        client.existing = lambda _: True
        with self.assertRaises(bridge.BridgeError):
            bridge.run_once(True, fetch, lambda: client)
        self.assertEqual(client.calls, [])

    def test_verified_feed_does_not_require_or_contact_local_app(self):
        feed, _ = fixture()
        feed['verified_public_url'] = 'https://www.patreon.com/posts/123'
        _, verified = bridge.run_once(True, lambda _: json.dumps(feed).encode(), lambda: self.fail('local app contacted'))
        self.assertTrue(verified)

    def test_account_requires_live_correct_campaign_and_public_folder(self):
        client = object.__new__(bridge.PostyBirb)
        def request(method, path):
            if path == '/account/statuses':
                return [{'_id': 'a', 'website': 'Patreon', 'loggedIn': True}]
            if 'info/' in path:
                return bridge.CAMPAIGN
            return [{'label': 'Everyone', 'value': 'public-rule'}, {'label': 'Patrons Only', 'value': 'paid'}]
        client.request = request
        self.assertEqual(client.account(), ('a', 'public-rule'))
        client.request = lambda method, path: [{'_id': 'a', 'website': 'Patreon', 'loggedIn': False}]
        with self.assertRaises(bridge.BridgeError):
            client.account()

    def test_create_sets_both_required_ratings_and_validates_stored_image(self):
        feed, cover = fixture()
        with tempfile.TemporaryDirectory() as root:
            app = DraftApp(Path(root), feed, cover)
            client = app.client()
            self.assertEqual(client.create(feed, cover, 'account', 'everyone'), 'draft123')
            self.assertEqual(app.created_parts, ['default', 'account'])
            self.assertEqual(app.package['parts']['default']['data']['rating'], 'general')
            self.assertEqual(app.package['parts']['account']['data']['rating'], 'general')
            self.assertFalse(app.package['hasProblems'])
            options = bridge.patreon_options(feed, 'everyone')
            for key, value in [('charge', True), ('tiers', ['paid']), ('schedule', 'tomorrow')]:
                changed = copy.deepcopy(app.package)
                changed['parts']['account']['data'][key] = value
                with self.assertRaises(bridge.BridgeError):
                    bridge.verify_package(changed, 'account', options, len(cover))

    def test_validator_reproduces_reported_missing_default_rating(self):
        feed, cover = fixture()
        with tempfile.TemporaryDirectory() as root:
            app = DraftApp(Path(root), feed, cover)
            self.assertTrue(app.package['hasProblems'])
            self.assertEqual(app.package['problems']['default']['problems'], ['Please provide a rating.'])
            with self.assertRaises(bridge.BridgeError):
                bridge.verify_package(app.package, 'account', bridge.patreon_options(feed, 'everyone'), len(cover))

    def test_recovers_the_original_never_queued_draft_without_duplicate_creation(self):
        feed, cover = fixture()
        with tempfile.TemporaryDirectory() as root:
            app = DraftApp(Path(root), feed, cover)
            journal = bridge.Journal(Path(root) / 'journal')
            journal.claim(feed)  # Original helper stopped during validation.
            fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
            bridge.run_once(True, fetch, app.client, journal)
            self.assertEqual(app.calls, ['patch', 'queue'])
            self.assertEqual(app.package['submission']['_id'], 'draft123')
            self.assertEqual(app.package['parts']['default']['data']['rating'], 'general')
            with self.assertRaises(bridge.BridgeError):
                bridge.run_once(True, fetch, app.client, bridge.Journal(Path(root) / 'journal'))
            self.assertEqual(app.calls, ['patch', 'queue'])

    def test_recovery_refuses_changed_attempted_or_ambiguous_drafts_before_mutation(self):
        feed, cover = fixture()
        scenarios = ['queued', 'posting', 'failed', 'paid', 'other-error', 'changed-image', 'prior-log', 'multiple', 'mature']
        for scenario in scenarios:
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as root:
                app = DraftApp(Path(root), feed, cover)
                if scenario == 'queued':
                    app.package['submission']['isQueued'] = True
                elif scenario == 'posting':
                    app.package['submission']['isPosting'] = True
                elif scenario == 'failed':
                    app.package['parts']['account']['postStatus'] = 'FAILED'
                elif scenario == 'paid':
                    app.package['parts']['account']['data']['charge'] = True
                elif scenario == 'other-error':
                    app.package['problems']['account'] = {'problems': ['Other validation problem.']}
                elif scenario == 'changed-image':
                    app.image.write_bytes(b'changed')
                elif scenario == 'prior-log':
                    app.logs.append({'parts': [{'part': copy.deepcopy(app.package['parts']['account'])}]})
                elif scenario == 'multiple':
                    app.multiple = True
                elif scenario == 'mature':
                    app.package['parts']['default']['data']['rating'] = 'mature'
                journal = bridge.Journal(Path(root) / 'journal')
                journal.claim(feed)
                fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
                with self.assertRaises(bridge.BridgeError):
                    bridge.run_once(True, fetch, app.client, journal)
                self.assertEqual(app.calls, [])

    def test_rating_patch_timeout_can_resume_but_queue_timeout_cannot(self):
        feed, cover = fixture()
        with tempfile.TemporaryDirectory() as root:
            app = DraftApp(Path(root), feed, cover)
            app.fail_patch = True
            journal = bridge.Journal(Path(root) / 'journal')
            journal.claim(feed)
            fetch = lambda path: json.dumps(feed).encode() if path == 'latest.json' else cover
            with self.assertRaises(TimeoutError):
                bridge.run_once(True, fetch, app.client, journal)
            self.assertEqual(app.calls, ['patch'])
            app.fail_patch = False
            app.fail_queue = True
            with self.assertRaises(TimeoutError):
                bridge.run_once(True, fetch, app.client, journal)
            with self.assertRaises(bridge.BridgeError):
                bridge.run_once(True, fetch, app.client, journal)
            self.assertEqual(app.calls, ['patch', 'queue'])

    def test_tls_pin_is_checked_before_auth_header(self):
        client = object.__new__(bridge.PostyBirb)
        client.token = 'SECRET_TEST_ONLY'
        client.certificate = 'fixture'
        with patch.object(bridge, 'PinnedConnection') as factory:
            connection = factory.return_value
            connection.connect.side_effect = bridge.BridgeError('pin mismatch')
            with self.assertRaises(bridge.BridgeError):
                client.request('GET', '/account/statuses')
            connection.request.assert_not_called()
            connection.close.assert_called_once()

    def test_connection_uses_loopback_and_compares_exact_peer(self):
        pem = ssl_fixture()
        connection = bridge.PinnedConnection(pem)
        peer = MagicMock()
        peer.getpeercert.return_value = b'wrong'
        sock = MagicMock()
        context = MagicMock()
        context.wrap_socket.return_value = peer
        connection._context = context
        with patch.object(bridge.socket, 'create_connection', return_value=sock) as connect:
            with self.assertRaises(bridge.BridgeError):
                connection.connect()
            self.assertEqual(connect.call_args.args[0], ('127.0.0.1', 9247))
            peer.close.assert_called_once()

    def test_html_escapes_generated_text(self):
        self.assertEqual(bridge.post_html('<script>\n&'), '<p>&lt;script&gt;<br />&amp;</p>')


def ssl_fixture():
    # DER parsing is not needed by this socket mock; the pin still compares bytes.
    return '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----'


if __name__ == '__main__':
    unittest.main()
