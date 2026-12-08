"""Pack One's local PostyBirb bridge. No Patreon cookies or remote control port."""
import datetime as dt
import hashlib
import hmac
import html
import http.client
import json
import os
from pathlib import Path
import re
import socket
import shutil
import ssl
import sys
import threading
import urllib.parse
import urllib.request
import uuid
from zoneinfo import ZoneInfo

BASE = 'https://raw.githubusercontent.com/killjoy00/mtg-ev-analyzer/packone-patreon-feed/'
CAMPAIGN = '16808916'
MAX_BYTES = 12_000_000
STATE = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'PackOnePatreon'


class BridgeError(Exception):
    pass


def require(ok, message):
    if not ok:
        raise BridgeError(message)


def public_url(value):
    return isinstance(value, str) and bool(re.fullmatch(r'https://www\.patreon\.com/posts/[A-Za-z0-9_-]+', value))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise BridgeError('Unexpected download redirect; stopped.')


def download(path):
    require(re.fullmatch(r'(latest\.json|20\d\d-\d\d-\d\d/featured-cover\.jpg)', path), 'Invalid feed path.')
    req = urllib.request.Request(BASE + path + '?v=' + str(int(dt.datetime.now().timestamp()) // 60),
                                 headers={'User-Agent': 'PackOnePatreon/1', 'Cache-Control': 'no-cache'})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=25) as response:
        data = response.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES, 'Download too large; stopped.')
    return data


def has_edition(feed):
    return 'publication_key' in feed or 'edition_sha256' in feed


def edition_hash(feed):
    values = [feed[k] for k in ('campaign_id', 'publication_day', 'week_start', 'week_end',
                                'feature_day', 'body', 'image_sha256')]
    return hashlib.sha256(json.dumps(values, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


def safe_weekly_title(title):
    return isinstance(title, str) and 0 < len(title) <= 150 and title == title.strip() and not re.search(r'[\x00-\x1f\x7f]', title)


def validate_feed(feed, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    if feed.get('version') == 2:
        today = now.astimezone(ZoneInfo('America/Chicago')).date()
        require(today.weekday() in (2, 3)
                and now.astimezone(ZoneInfo('America/Chicago')).hour >= 9
                and feed.get('kind') == 'pick-of-week',
                'Pick of the Week is only available Wednesday or Thursday.')
        wednesday = today - dt.timedelta(days=today.weekday() - 2)
        sunday = wednesday - dt.timedelta(days=3)
        monday = sunday - dt.timedelta(days=6)
        publication_day = str(wednesday)
        require(feed.get('publication_day') == publication_day
                and feed.get('week_start') == str(monday)
                and feed.get('week_end') == str(sunday), 'Unexpected weekly publication window.')
        day = feed.get('feature_day')
        require(isinstance(day, str) and bool(re.fullmatch(r'20\d\d-\d\d-\d\d', day))
                and str(monday) <= day <= str(sunday), 'Unexpected source date.')
        try:
            require(str(dt.date.fromisoformat(day)) == day, 'Unexpected source date.')
        except ValueError:
            raise BridgeError('Unexpected source date.') from None
        if has_edition(feed):
            require(safe_weekly_title(feed.get('title')) and
                    feed.get('publication_key') == 'pick-of-week:' + publication_day,
                    'Invalid weekly post identity or headline.')
        else:
            # Frozen historical v2 feeds retain their exact original title.
            require(feed.get('title') == 'Pack One Pick of the Week — ' + str(sunday),
                    'Invalid legacy weekly post title.')
    else:
        # Legacy input validation is retained for old local regression fixtures.
        # Reviewed main no longer generates a daily Patreon feed.
        today = now.astimezone(ZoneInfo('America/Los_Angeles')).date()
        publication_day = str(today)
        require(feed.get('version') == 1 and feed.get('publication_day') == publication_day,
                "Today's post is not ready yet. The helper will check again.")
        day = str(today - dt.timedelta(days=1))
        require(feed.get('feature_day') == day, 'Unexpected source date.')
        require(isinstance(feed.get('title'), str) and 0 < len(feed['title']) <= 150
                and re.findall(r'20\d\d-\d\d-\d\d', feed['title']) == [day], 'Invalid post title.')
    require(feed.get('campaign_id') == CAMPAIGN and feed.get('public') is True,
            'Unexpected post destination; stopped.')
    require(isinstance(feed.get('body'), str) and day in feed['body']
            and 'https://packone.pro/' in feed['body'] and len(feed['body']) < 30000
            and not any(c in feed['body'] for c in '{}'), 'Invalid post text.')
    require(feed.get('image_path') == publication_day + '/featured-cover.jpg'
            and re.fullmatch(r'[a-f0-9]{64}', feed.get('image_sha256', '')), 'Invalid image manifest.')
    if feed.get('version') == 2 and has_edition(feed):
        require(feed.get('edition_sha256') == edition_hash(feed), 'Weekly edition fingerprint changed.')
    try:
        checked = dt.datetime.fromisoformat(feed['checked_at'].replace('Z', '+00:00'))
        age = (now - checked).total_seconds()
    except (KeyError, ValueError, TypeError):
        raise BridgeError('Public-post check is unavailable; stopped.') from None
    require(-120 <= age <= 1800 and feed.get('read_check') == 'ok',
            'Waiting for a fresh public-post check. Please leave the helper open.')
    require(feed.get('verified_public_url') is None or public_url(feed['verified_public_url']),
            'Invalid public post link.')
    return feed


def post_html(body):
    return ''.join('<p>' + html.escape(p).replace('\n', '<br />') + '</p>' for p in body.split('\n\n'))


class PinnedConnection(http.client.HTTPSConnection):
    """Trust the app's exact local certificate before sending its auth header.

    PostyBirb generates its own self-signed certificate. PKI verification is
    replaced ONLY on this loopback socket by exact certificate pinning.
    """
    def __init__(self, certificate):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        self.expected = ssl.PEM_cert_to_DER_cert(certificate)
        super().__init__('127.0.0.1', 9247, timeout=35, context=context)

    def connect(self):
        sock = socket.create_connection(('127.0.0.1', 9247), self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname='postybirb.com')
            require(hmac.compare_digest(self.sock.getpeercert(binary_form=True), self.expected),
                    'PostyBirb certificate changed; stopped before sending credentials.')
        except Exception:
            sock.close()
            if self.sock:
                self.sock.close()
            raise


class PostyBirb:
    def __init__(self):
        appdata = Path(os.environ.get('APPDATA', ''))
        candidates = []
        for name in ('postybirb-plus', 'PostyBirb+'):
            root = appdata / name / 'data'
            try:
                token = (root / 'id.txt').read_text().strip()
                certificate = (root / 'cert.pem').read_text()
                require(bool(re.fullmatch(r'[A-Za-z0-9_-]{10,100}', token)), 'Invalid local auth data.')
                candidates.append((token, certificate))
            except (OSError, BridgeError):
                continue
        require(bool(candidates), 'Open PostyBirb+ on this Windows account, then try again.')
        # Packaged Electron versions can use either product name. The active
        # listener's certificate identifies the correct profile without sending auth.
        if len(candidates) > 1:
            active = []
            for token, certificate in candidates:
                connection = PinnedConnection(certificate)
                try:
                    connection.connect()
                    active.append((token, certificate))
                except (OSError, BridgeError):
                    pass
                finally:
                    connection.close()
            candidates = active
        require(len(candidates) == 1, 'Cannot identify the active PostyBirb profile. Keep PostyBirb open.')
        self.token, self.certificate = candidates[0]

    def request(self, method, path, body=None, content_type='application/json'):
        require(path.startswith('/') and not path.startswith('//') and '\r' not in path
                and '\n' not in path, 'Invalid local request.')
        conn = PinnedConnection(self.certificate)
        try:
            # Explicit connect enforces the pin before HTTP/auth bytes are sent.
            conn.connect()
            headers = {'Authorization': self.token}
            if body is not None:
                headers['Content-Type'] = content_type
                if not isinstance(body, bytes):
                    body = json.dumps(body).encode()
            conn.request(method, path, body=body, headers=headers)
            response = conn.getresponse()
            data = response.read(MAX_BYTES + 1)
            require(200 <= response.status < 300 and len(data) <= MAX_BYTES,
                    'PostyBirb did not accept the request. Check its window for details.')
            return json.loads(data) if data else None
        finally:
            conn.close()

    def account(self):
        accounts = self.request('GET', '/account/statuses')
        require(isinstance(accounts, list), 'Unexpected PostyBirb account response.')
        matches = []
        for account in accounts:
            if account.get('website') != 'Patreon' or account.get('loggedIn') is not True:
                continue
            aid = urllib.parse.quote(str(account['_id']), safe='')
            campaign = self.request('GET', '/patreon/info/' + aid + '?prop=campaignId')
            if str(campaign) == CAMPAIGN:
                matches.append((account, aid))
        require(len(matches) == 1, 'PostyBirb needs exactly one logged-in Pack One Patreon account.')
        account, aid = matches[0]
        folders = self.request('GET', '/patreon/folders/' + aid)
        everyone = [f['value'] for f in folders if f.get('label') == 'Everyone']
        require(len(everyone) == 1 and isinstance(everyone[0], str),
                'Could not confirm the Everyone audience. No post was queued.')
        return account['_id'], everyone[0]

    def history(self, title):
        logs = self.request('GET', '/submission-log/FILE')
        submissions = self.request('GET', '/submission?type=FILE&packaged=true')
        require(isinstance(logs, list) and isinstance(submissions, list), 'Cannot check local post history.')
        logged = any(p.get('part', {}).get('website') == 'Patreon'
                     and p.get('part', {}).get('data', {}).get('title') == title
                     for record in logs for p in record.get('parts', []))
        drafts = [record for record in submissions if any(
            p.get('website') == 'Patreon' and p.get('data', {}).get('title') == title
            for p in record.get('parts', {}).values())]
        return logged, drafts

    def existing(self, title):
        logged, drafts = self.history(title)
        return logged or bool(drafts)

    def edition_history(self, feed, account_id):
        # No public headline is a unique key. Inspect exact description and
        # provenance for local history. An unclear matching title blocks.
        if feed.get('version') != 2 or not has_edition(feed):
            return self.history(feed['title'])
        logs = self.request('GET', '/submission-log/FILE')
        submissions = self.request('GET', '/submission?type=FILE&packaged=true')
        require(isinstance(logs, list) and isinstance(submissions, list), 'Cannot check local post history.')
        expected = post_html(feed['body'])
        def normalized(value):
            if not isinstance(value, str) or len(value) > 100000:
                return None
            value = re.sub(r'</?(?:p|div|br|li|ul|ol|h[1-6]|blockquote)\b[^>]*>', ' ', value, flags=re.I)
            value = re.sub(r'</?[a-z][^>]*>', '', value, flags=re.I)
            return ' '.join(html.unescape(value).split())
        expected_text = normalized(expected)
        def matches(part):
            if part.get('website') != 'Patreon':
                return False
            data = part.get('data', {})
            same_title = data.get('title') == feed['title']
            description = data.get('description')
            value = description.get('value') if isinstance(description, dict) else description
            actual = normalized(value)
            same_body = actual is not None and actual == expected_text
            if same_body:
                require(part.get('accountId') in (None, account_id) and same_title,
                        'Matching edition changed account or headline; review required.')
                return True
            if not same_title:
                return False
            provenance = re.match(r'^.{1,180} · P1P\d+ · (20\d\d-\d\d-\d\d)(?:\s|$)', actual or '')
            if provenance:
                try:
                    day = dt.date.fromisoformat(provenance.group(1))
                    if str(day) < feed['week_start']:
                        return False  # a distinct prior edition
                except ValueError:
                    pass
            raise BridgeError('A matching headline has ambiguous edition evidence. No duplicate was queued.')
        logged = any(matches(p.get('part', {})) for record in logs for p in record.get('parts', []))
        drafts = [record for record in submissions if any(matches(p) for p in record.get('parts', {}).values())]
        return logged, drafts

    def recover_rating_draft(self, feed, cover, account_id, everyone):
        logged, drafts = self.edition_history(feed, account_id)
        require(not logged and len(drafts) == 1,
                'Cannot safely identify one unposted draft. No duplicate was queued.')
        sid = drafts[0].get('submission', {}).get('_id', '')
        require(isinstance(sid, str) and re.fullmatch(r'[A-Za-z0-9_-]+', sid), 'Invalid local draft.')
        package = self.request('GET', '/submission/' + sid + '?packaged=true')
        options = patreon_options(feed, everyone)
        verify_package(package, account_id, options, len(cover), allow_missing_rating=True)
        verify_draft_image(package, feed['image_sha256'])
        default = package['parts']['default']
        if default['data'].get('rating') != 'general':
            patched = {**default, 'data': {**default['data'], 'rating': 'general'}}
            self.request('PATCH', '/submission/update',
                         {'id': sid, 'parts': [patched], 'removedParts': [], 'altTexts': {}})
        # Re-read after the update; no queue request is made until every guard passes.
        package = self.request('GET', '/submission/' + sid + '?packaged=true')
        verify_package(package, account_id, options, len(cover))
        verify_draft_image(package, feed['image_sha256'])
        return sid

    def create(self, feed, cover, account_id, everyone):
        options = patreon_options(feed, everyone)
        # PostyBirb validates the default part independently of website ratings.
        common = {k: options[k] for k in ('title', 'description', 'tags', 'rating', 'sources')}
        parts = [{'accountId': 'default', 'website': 'default', 'isDefault': True, 'data': common},
                 {'accountId': account_id, 'website': 'Patreon', 'isDefault': False, 'data': options}]
        boundary = 'PackOne' + uuid.uuid4().hex
        chunks = []
        for name, value in [('type', 'FILE'), ('title', feed['title']), ('parts', json.dumps(parts))]:
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="featured-cover.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'.encode())
        chunks.extend([cover, f'\r\n--{boundary}--\r\n'.encode()])
        submission = self.request('POST', '/submission/create', b''.join(chunks), 'multipart/form-data; boundary=' + boundary)
        sid = submission.get('_id', '')
        require(isinstance(sid, str) and re.fullmatch(r'[A-Za-z0-9_-]+', sid), 'Cannot confirm the created local draft.')
        package = self.request('GET', '/submission/' + sid + '?packaged=true')
        verify_package(package, account_id, options, len(cover))
        verify_draft_image(package, feed['image_sha256'])
        return sid


def weekly_post_html(body):
    # Explicit allowlisted links in the caption, not just badges baked into
    # the JPEG. Never turn arbitrary input into a clickable URL.
    destinations = {
        'Play Pack One': 'https://packone.pro/',
        'Download on the App Store': 'https://apps.apple.com/app/id6814318676',
        'Get it on Google Play': 'https://play.google.com/store/apps/details?id=pro.packone.app',
        '17Lands public datasets': 'https://www.17lands.com/public_datasets',
        'Data license': 'https://creativecommons.org/licenses/by/4.0/'
    }
    def line_markup(line):
        for label, url in destinations.items():
            if line == label + ': ' + url:
                return '<a href="' + html.escape(url, quote=True) + '">' + html.escape(label) + '</a>'
        if line.startswith('17Lands source: '):
            url = line[len('17Lands source: '):]
            u = urllib.parse.urlsplit(url)
            params = urllib.parse.parse_qs(u.query)
            valid_set = len(params.get('expansion', [])) == 1 and re.fullmatch(r'[A-Za-z0-9-]{1,120}', params['expansion'][0])
            all_time = (u.path == '/deck_color_data' and set(params) == {'expansion', 'format', 'time_period', 'separate_splashes'}
                        and params['format'] == ['PremierDraft'] and params['time_period'] == ['ALL_TIME']
                        and params['separate_splashes'] == ['true'])
            date_range = (u.path == '/color_ratings/data' and set(params) == {'expansion', 'event_type', 'start_date', 'end_date', 'combine_splash'}
                          and params['event_type'] == ['PremierDraft'] and params['combine_splash'] == ['false']
                          and all(len(params[k]) == 1 and re.fullmatch(r'\d{4}-\d{2}-\d{2}', params[k][0]) for k in ('start_date', 'end_date'))
                          and params['start_date'][0] <= params['end_date'][0])
            if u.scheme == 'https' and u.netloc == 'www.17lands.com' and not u.fragment and valid_set and (all_time or date_range):
                return '<a href="' + html.escape(url, quote=True) + '">17Lands source</a>'
        return html.escape(line)
    return ''.join('<p>' + '<br />'.join(line_markup(line) for line in p.split('\n')) + '</p>' for p in body.split('\n\n'))


def patreon_options(feed, everyone):
    content = weekly_post_html(feed['body']) if feed.get('kind') != 'pick-of-week' and feed['title'].startswith(('Pack One Weekly | ', 'Pack One Season Results & Awards | ', 'Pack One Midseason Set Guide | ', 'Pack One Lab | ')) else post_html(feed['body'])
    return {'title': feed['title'], 'description': {'value': content, 'overwriteDefault': True},
            'tags': {'value': [], 'extendDefault': False}, 'rating': 'general', 'sources': [],
            'tiers': [everyone], 'charge': False, 'collections': [], 'allAsAttachment': False,
            'useThumbnail': False, 'autoScale': False}


def verify_draft_image(package, expected_hash):
    path = Path(package.get('submission', {}).get('primary', {}).get('location', ''))
    require(path.is_absolute() and path.suffix.lower() in ('.jpg', '.jpeg'), 'Cannot verify the stored draft image.')
    with path.open('rb') as handle:
        cover = handle.read(MAX_BYTES + 1)
    require(len(cover) <= MAX_BYTES and hashlib.sha256(cover).hexdigest() == expected_hash,
            'The stored draft image changed; no post was queued.')


def verify_package(package, account_id, options, image_size, allow_missing_rating=False):
    parts = [p for p in package.get('parts', {}).values() if not p.get('isDefault')]
    require(len(parts) == 1 and parts[0].get('website') == 'Patreon'
            and parts[0].get('accountId') == account_id, 'Unexpected posting destination; stopped.')
    defaults = [p for p in package.get('parts', {}).values() if p.get('isDefault')]
    require(len(defaults) == 1 and package.get('parts', {}).get('default') == defaults[0]
            and defaults[0].get('accountId') == 'default' and defaults[0].get('website') == 'default',
            'Cannot confirm the default draft settings.')
    default_rating = defaults[0].get('data', {}).get('rating')
    require(default_rating == 'general' or (allow_missing_rating and not default_rating),
            'The default draft rating must be General.')
    allowed = ['Please provide a rating.'] if allow_missing_rating and not default_rating else []
    actual = []
    for account, problem in package.get('problems', {}).items():
        errors = problem.get('problems', [])
        require(not errors or (account == 'default' and errors == allowed),
                'PostyBirb reported another validation problem. Check its window.')
        actual.extend(errors)
    require(actual == allowed and package.get('hasProblems') is bool(actual),
            'PostyBirb reported a validation problem. Check its window.')
    require(parts[0].get('postStatus') == 'UNPOSTED' and not parts[0].get('postedTo'),
            'This draft has already been attempted. No duplicate was queued.')
    for key, value in options.items():
        require(parts[0].get('data', {}).get(key) == value, 'PostyBirb changed a post option; stopped.')
    data = parts[0]['data']
    require(not any(data.get(k) for k in ('schedule', 'earlyAccess', 'teaser')), 'Unexpected scheduling option.')
    submission = package.get('submission', {})
    require(not submission.get('isPosting') and not submission.get('isQueued')
            and not submission.get('schedule', {}).get('isScheduled')
            and not submission.get('schedule', {}).get('postAt') and not submission.get('additional')
            and submission.get('primary', {}).get('mimetype') == 'image/jpeg'
            and submission['primary'].get('size') == image_size, 'Unexpected image or schedule; stopped.')


def journal_identity(feed):
    fields = {'title': feed['title'], 'image_sha256': feed['image_sha256']}
    if feed.get('version') == 2 and has_edition(feed):
        fields.update(publication_key=feed['publication_key'], edition_sha256=feed['edition_sha256'])
    return fields


def matching_journal(record, feed):
    if not isinstance(record, dict) or record.get('title') != feed['title']:
        return False
    if feed.get('version') == 2 and has_edition(feed):
        return all(record.get(k) == v for k, v in journal_identity(feed).items())
    # Old queued records did not carry the image hash. Preserve them as
    # non-retryable receipts, while claimed recovery still requires it.
    return ('publication_key' not in record and 'edition_sha256' not in record
            and ('image_sha256' not in record or record['image_sha256'] == feed['image_sha256']))


class Journal:
    def __init__(self, root=STATE):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

    def claim(self, feed):
        path = self.root / (feed['publication_day'] + '.json')
        try:
            with path.open('x', encoding='utf-8') as handle:
                json.dump({'state': 'claimed', **journal_identity(feed)}, handle)
                handle.flush()
                os.fsync(handle.fileno())
        except FileExistsError:
            raise BridgeError('Already attempted today. Waiting for verification; no duplicate will be queued.') from None
        return path

    def recovery_claim(self, feed):
        path = self.root / (feed['publication_day'] + '.json')
        if not path.exists():
            return None
        try:
            record = json.loads(path.read_text())
        except (OSError, ValueError):
            raise BridgeError('Cannot read the prior attempt. No duplicate was queued.') from None
        require(record.get('state') == 'claimed' and matching_journal(record, feed)
                and record.get('image_sha256') == feed['image_sha256'],
                'Already attempted today. Waiting for verification; no duplicate will be queued.')
        return path

    def record(self, path, state, **data):
        tmp = path.with_suffix('.tmp')
        with tmp.open('w', encoding='utf-8') as handle:
            json.dump({'state': state, **data}, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)


def run_once(publish=False, fetch=download, client_factory=PostyBirb, journal=None, *, weekly_only=False, clock=None):
    now = lambda: clock() if clock else None
    feed = json.loads(fetch('latest.json'))
    require(not weekly_only or feed.get('version') == 2, 'Only the weekly pick feed is supported.')
    feed = validate_feed(feed, now=now())
    if feed['verified_public_url']:
        return 'Public post verified: ' + feed['verified_public_url'], True
    client = client_factory()
    account, everyone = client.account()
    if not publish:
        return 'Connected to Pack One. Today’s post is ready. Click Publish today once.', False
    cover = fetch(feed['image_path'])
    require(5000 <= len(cover) <= MAX_BYTES and cover.startswith(b'\xff\xd8\xff')
            and hashlib.sha256(cover).hexdigest() == feed['image_sha256'], 'Image validation failed; stopped.')
    validate_feed(feed, now=now())  # Downloads must not carry an old day over midnight.
    journal = journal or Journal()
    claim = journal.recovery_claim(feed)
    if claim:
        # Only a never-queued, exact-content draft with the known missing-rating
        # problem can resume. An ambiguous queue is never retried.
        sid = client.recover_rating_draft(feed, cover, account, everyone)
    else:
        if feed.get('version') == 2 and has_edition(feed):
            logged, drafts = client.edition_history(feed, account)
            require(not logged and not drafts, 'A matching edition exists in PostyBirb. No duplicate was queued.')
        else:
            require(not client.existing(feed['title']), 'A matching post or draft exists in PostyBirb. No duplicate was queued.')
        claim = journal.claim(feed)
        sid = client.create(feed, cover, account, everyone)
    validate_feed(feed, now=now())
    journal.record(claim, 'queue-uncertain', submission_id=sid, **journal_identity(feed))
    client.request('POST', '/post/queue/' + sid)
    journal.record(claim, 'queued', submission_id=sid, **journal_identity(feed))
    return 'Sent to PostyBirb. Waiting for the public-post check (usually within 20 minutes).', False



def weekly_pick_tick(fetch=download, client_factory=PostyBirb, journal=None, clock=None):
    """Only the unified, paired publisher calls this v2-only automatic lane.

    Keep the existing Wednesday journal path across upgrades. A public API
    receipt confirms publication, not independent visual acceptance.
    """
    clock = clock or (lambda: dt.datetime.now(dt.timezone.utc))
    local = clock().astimezone(ZoneInfo('America/Chicago'))
    if local.weekday() not in (2, 3) or local.hour < 9:
        return 'outside-window'
    try:
        raw = fetch('latest.json')
        feed = json.loads(raw)
        wednesday = str(local.date() - dt.timedelta(days=local.weekday() - 2))
        if feed.get('version') != 2 or feed.get('publication_day') != wednesday:
            return 'waiting-feed'
        try:
            validate_feed(feed, now=clock())
        except BridgeError as error:
            if 'fresh public-post check' in str(error):
                return 'waiting-feed'
            return 'review-required'
        journal = journal or Journal()
        path = journal.root / (feed['publication_day'] + '.json')
        if path.exists():
            prior = json.loads(path.read_text(encoding='utf-8'))
            if not matching_journal(prior, feed):
                return 'review-required'
            if feed['verified_public_url']:
                return 'public-confirmed'
            if prior.get('state') == 'queued':
                return 'queued-awaiting-verification'
            if prior.get('state') != 'claimed':
                return 'review-required'
        elif feed['verified_public_url']:
            return 'public-confirmed'
        _, verified = run_once(True, lambda p: raw if p == 'latest.json' else fetch(p),
                               client_factory, journal, weekly_only=True, clock=clock)
        return 'public-confirmed' if verified else 'queued-awaiting-verification'
    except BridgeError:
        return 'review-required'
    except Exception:
        # Never surface local credentials, draft contents, or provider errors.
        return 'failed-closed'


def disable_legacy_automatic(root=STATE):
    """Retire the old helper without clearing any Wednesday journal receipt."""
    root.mkdir(parents=True, exist_ok=True)
    path = root / 'automatic.json'
    try:
        old = json.loads(path.read_text(encoding='utf-8'))
        verified = isinstance(old, dict) and old.get('verified_once') is True
    except (OSError, ValueError):
        verified = False
    temporary = path.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as handle:
        json.dump({'enabled': False, 'verified_once': verified}, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)

def lock_instance():
    STATE.mkdir(parents=True, exist_ok=True)
    handle = (STATE / 'running.lock').open('a+b')
    handle.seek(0)
    handle.write(b'0')
    handle.flush()
    handle.seek(0)
    if os.name == 'nt':
        import msvcrt
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    return handle


def automatic_settings():
    try:
        data = json.loads((STATE / 'automatic.json').read_text())
        return data.get('enabled') is True and data.get('verified_once') is True
    except (OSError, ValueError, AttributeError):
        return False


def save_automatic(enabled):
    # Opt-in includes starting the installed helper at Windows sign-in.
    # No scheduled task, administrator privileges or open inbound port.
    if os.name == 'nt' and getattr(sys, 'frozen', False):
        import winreg
        target = STATE / 'PackOnePatreon.exe'
        if enabled and Path(sys.executable).resolve() != target.resolve():
            shutil.copy2(sys.executable, target)
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Run') as key:
            if enabled:
                winreg.SetValueEx(key, 'PackOnePatreon', 0, winreg.REG_SZ, '"' + str(target) + '"')
            else:
                try:
                    winreg.DeleteValue(key, 'PackOnePatreon')
                except FileNotFoundError:
                    pass
    (STATE / 'automatic.json').write_text(json.dumps({'enabled': enabled, 'verified_once': True}))


def gui():
    import tkinter as tk
    from tkinter import messagebox
    import queue
    try:
        instance_lock = lock_instance()
    except OSError:
        messagebox.showinfo('Pack One Patreon', 'The helper is already running.')
        return
    startup_enabled = automatic_settings()
    if startup_enabled:
        try:
            save_automatic(True)
        except OSError:
            messagebox.showerror('Pack One Patreon', 'Could not update automatic startup. Close the old helper and open this update again.')
            instance_lock.close()
            return
    root = tk.Tk()
    root.title('Pack One → Patreon')
    root.geometry('610x330')
    root.resizable(False, False)
    messages = queue.Queue()
    busy = False
    verified = startup_enabled
    auto = tk.BooleanVar(value=verified)
    status = tk.StringVar(value='Keep PostyBirb open. Checking the connection…')
    tk.Label(root, text='Pack One → Patreon', font=('Segoe UI', 19, 'bold')).pack(pady=(20, 8))
    tk.Label(root, text='Uses your saved PostyBirb login. Posts are public and free.', font=('Segoe UI', 10)).pack()
    tk.Label(root, textvariable=status, wraplength=550, justify='left', font=('Segoe UI', 11)).pack(padx=25, pady=20)
    buttons = tk.Frame(root)
    buttons.pack()

    def work(publish=False):
        nonlocal busy
        if busy:
            return
        busy = True
        status.set('Checking today’s post and PostyBirb…')
        def worker():
            try:
                messages.put(run_once(publish))
            except BridgeError as error:
                messages.put((str(error), False))
            except Exception:
                # Never show raw auth-bearing network exceptions or account records.
                messages.put(('Connection unavailable. Keep PostyBirb open and check again. If a post was attempted, it will not be queued twice.', False))
        threading.Thread(target=worker, daemon=True).start()

    tk.Button(buttons, text='Check connection', command=work, width=20).pack(side='left', padx=5)
    tk.Button(buttons, text='Publish today', command=lambda: work(True), width=20).pack(side='left', padx=5)
    auto_button = tk.Checkbutton(root, text='Post automatically and start this helper at Windows sign-in', variable=auto,
                                 state='normal' if verified else 'disabled')
    auto_button.pack(pady=(18, 3))
    tk.Label(root, text='Automatic mode unlocks after a public post is verified.\nYour PC, this helper and PostyBirb must stay running.', fg='#555', font=('Segoe UI', 9)).pack()

    def poll_messages():
        nonlocal busy, verified
        try:
            message, found = messages.get_nowait()
            status.set(message)
            busy = False
            if found:
                verified = True
                auto_button.config(state='normal')
        except queue.Empty:
            pass
        root.after(200, poll_messages)

    def save_auto(*_):
        if verified:
            try:
                save_automatic(auto.get())
            except OSError:
                auto.set(False) if auto.get() else None
                status.set('Could not save automatic startup. Leave the helper open and try again.')
    auto.trace_add('write', save_auto)
    def scheduled():
        work(auto.get() and verified)
        root.after(300000, scheduled)
    root.after(200, poll_messages)
    root.after(500, scheduled)
    root.mainloop()
    instance_lock.close()


if __name__ == '__main__':
    if '--self-test' in sys.argv:
        assert ZoneInfo('America/Los_Angeles')
        assert post_html('<x>\nline') == '<p>&lt;x&gt;<br />line</p>'
        assert public_url('https://www.patreon.com/posts/123')
        assert not public_url('https://evil.example/posts/123')
        if getattr(sys, 'frozen', False):
            # --noconsole builds have no stdout. A packaging check needs evidence.
            Path(sys.executable).with_name('runtime-self-test.ok').write_text('passed')
        elif sys.stdout is not None:
            print('Pack One desktop runtime self-test passed')
    else:
        gui()
