"""Read the PremierDraft rows of an official 17Lands combined Premier archive."""
from collections import Counter
from contextlib import contextmanager
import csv
import gzip
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import urlparse


COMBINED_FORMAT = 'PremierDraftCombined'
PREMIER_EVENT = 'PremierDraft'
COMBINED_EVENTS = {b'PremierDraft', b'ContenderDraft'}
OFFICIAL_HOSTS = {'17lands-public.s3.amazonaws.com', 'data.17landscapes.com'}
DRAFT_ID = re.compile(rb'[0-9a-f]{32}')


def is_combined_premier(url):
    return urlparse(url).path.endswith(f'.{COMBINED_FORMAT}.csv.gz')


def select_premier_rows(archive, destination, expansion):
    event_counts = Counter()
    draft_events = {}
    expansion = expansion.encode('ascii')
    with gzip.open(archive, 'rb') as source, gzip.open(destination, 'wb', compresslevel=1) as output:
        header = source.readline()
        fields = next(csv.reader([header.decode('utf-8-sig')]))
        # Preserve the original CSV bytes, including quoting and metadata. Only
        # the three scalar identity fields are inspected during the filter.
        if fields[:3] != ['expansion', 'event_type', 'draft_id']:
            raise ValueError('Combined Premier archive has an unexpected identity prefix')
        output.write(header)
        for line in source:
            if not line.strip():
                continue
            prefix = line.split(b',', 3)
            if len(prefix) != 4:
                raise ValueError('Combined Premier archive has a malformed row')
            set_code, event, draft_id = (field.strip(b'"') for field in prefix[:3])
            if set_code != expansion or event not in COMBINED_EVENTS or not DRAFT_ID.fullmatch(draft_id):
                raise ValueError('Combined Premier archive has an unexpected row identity')
            if draft_events.setdefault(draft_id, event) != event:
                raise ValueError('Draft ID appears under multiple events in a combined Premier archive')
            event_counts[event] += 1
            if event == b'PremierDraft':
                output.write(line)
    if not event_counts[b'PremierDraft']:
        raise ValueError('Combined Premier archive contains no PremierDraft rows')
    return {event.decode('ascii'): count for event, count in sorted(event_counts.items())}


@contextmanager
def premier_archive_view(archive, url, expansion):
    """Yield a row-only view while callers retain original hashes and URLs."""
    archive = Path(archive)
    if not is_combined_premier(url):
        yield archive, None
        return
    parsed = urlparse(url)
    expected_paths = {
        f'/analysis_data/{kind}_data/{kind}_data_public.{expansion}.{COMBINED_FORMAT}.csv.gz'
        for kind in ('draft', 'game')
    }
    if parsed.scheme != 'https' or parsed.netloc not in OFFICIAL_HOSTS or parsed.path not in expected_paths:
        raise ValueError('Expected an official combined Premier archive for the same expansion')
    with TemporaryDirectory(prefix='packone-premier-', dir=archive.parent) as directory:
        view = Path(directory) / 'premier.csv.gz'
        counts = select_premier_rows(archive, view, expansion)
        yield view, counts
