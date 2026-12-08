#!/usr/bin/env python3
"""Issue #1863 `v7-joint-v1`: read-only reader of stored Pack One puzzles.

Used by the final phase of the joint tables to score the production corpus
with J (the "shadow"). It uses exactly the membership and query of the
reviewed shadow audit (`pool_aware_v7_final_production_shadow.audit`): the
current production membership, minus removed picks and excluded sources, in
repeatable-read, read-only transactions. It never writes and never reads
player answers. Puzzle IDs and source-draft hashes stay in process memory and
in a private local file that workflows must not upload; artifacts carry only
ordinal keys. The source hash (sha256 of "set|draft id", 32 hex) lets the
tables score each puzzle without its own source draft (fold isolation).
"""
import json
from pathlib import Path

import pool_aware_v7_final_production_shadow as base

QUERY = """SELECT p.puzzle_id,p.corpus_version,coalesce(p.payload->>'source_event_type','PremierDraft'),
  p.payload->>'model_version',p.pick_number,p.interesting,p.payload->>'historical_pick_id',
  r.rating,r.band,r.top_two_ratio,r.target_support_ratio,
  (SELECT jsonb_agg(jsonb_build_array(c->>'id',c->>'name',c->'model_probability') ORDER BY ord)
    FROM jsonb_array_elements(p.payload->'candidates') WITH ORDINALITY AS t(c,ord)),
  (SELECT coalesce(jsonb_agg(c->>'name' ORDER BY ord),'[]'::jsonb)
    FROM jsonb_array_elements(p.payload->'prior_picks') WITH ORDINALITY AS t(c,ord)),
  p.source_draft_hash
  FROM draft_run_verified_puzzles p
  LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='support-ratio-v1'
  WHERE p.set_id=%s AND {where}
  ORDER BY p.puzzle_id"""


def where_clause(policy):
    if policy['parent'] != base.PARENT or policy['model'] != base.MODEL:
        raise ValueError('production version changed; do not infer the v6 baseline')
    membership = policy['membership'].replace('$1', "'" + base.PARENT + "'")
    if '$' in membership or ';' in membership:
        raise ValueError('unexpected membership template')
    return f"""({membership}) AND p.pack_number=1
      AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
          WHERE m.puzzle_id=p.puzzle_id AND q.removed)
      AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
          AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)"""


def puzzles(conn, policy, sid):
    """Yield (puzzle, audit) dicts for one set from a read-only transaction."""
    where = where_clause(policy)
    base.begin(conn)
    rev = base.revision(conn)
    audit = {'revision': rev, 'stored_rows': 0, 'invalid_payload': 0, 'non_v6_model': 0, 'pool_length_mismatch': 0}
    rows = []
    with conn.cursor(name='joint_shadow_puzzles') as cur:
        cur.itersize = 500
        cur.execute(QUERY.format(where=where), (sid,))
        for pid, version, mode, model, pick, interesting, target, rating, band, ratio, tr, pack, pool, source in cur:
            audit['stored_rows'] += 1
            if not pack or len({v[0] for v in pack}) != len(pack) or target not in [v[0] for v in pack]:
                audit['invalid_payload'] += 1
                continue
            if model != base.MODEL:
                audit['non_v6_model'] += 1
                continue
            if len(pool) != pick - 1:
                audit['pool_length_mismatch'] += 1
                continue
            ids, names, support = zip(*pack)
            if len(set(names)) != len(names):
                audit['invalid_payload'] += 1
                continue
            rows.append({'puzzle_id': pid, 'corpus_version': version, 'mode': mode, 'pick': int(pick),
                         'interesting': bool(interesting), 'names': list(names),
                         'trophy': names[ids.index(target)], 'support': [float(x) for x in support],
                         'pool': list(pool), 'source_hash': source,
                         'stored': {'rating': rating, 'band': band,
                                    'ratio': None if ratio is None else float(ratio),
                                    'target_ratio': None if tr is None else float(tr)}})
    if base.revision(conn) != rev:
        raise ValueError('serving revision changed during the read')
    conn.commit()
    audit['scorable'] = len(rows)
    return rows, audit


NEW_SET_ROWS = 'v7-new-set-parent-rows-1'


def parent_rows(path, sid):
    """A new set's parent rows (scripts/v7-new-set-parents.mjs), as `puzzles` returns them.

    The file is private: it names puzzles. Its rows are the importer's output
    filtered exactly as the stored serving membership (pack 1, the model's pick
    window, the loader's validation), with the v6 parent model's probabilities.
    """
    data = json.loads(Path(path).read_text())
    if data.get('format') != NEW_SET_ROWS or data.get('set_id') != sid or data.get('model_version') != base.MODEL \
            or data.get('parent_corpus_version') != base.PARENT:
        raise ValueError('new-set parent rows do not match this set and the v6 parent')
    rows = data['rows']
    if [r['puzzle_id'] for r in rows] != sorted({r['puzzle_id'] for r in rows}):
        raise ValueError('new-set parent rows must be unique and ordered by puzzle id')
    for r in rows:
        if (r['corpus_version'] != base.PARENT or len(r['names']) != len(r['support'])
                or r['trophy'] not in r['names'] or len(r['pool']) != r['pick'] - 1):
            raise ValueError('invalid new-set parent row')
        r.setdefault('stored', {'rating': None, 'band': None, 'ratio': None, 'target_ratio': None})
    audit = {'revision': 'new-set:' + data['source_snapshot_id'], 'stored_rows': len(rows), 'invalid_payload': 0,
             'non_v6_model': 0, 'pool_length_mismatch': 0, 'scorable': len(rows), 'source': 'importer output'}
    return rows, audit


def write_private(path, rows):
    """Ordinal -> puzzle identity. Local only: never upload this file."""
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps([{'ordinal': i, 'puzzle_id': r['puzzle_id'], 'corpus_version': r['corpus_version'],
                                       'source_hash': r.get('source_hash'),
                                       'mode': r['mode'], 'pick': r['pick'], 'interesting': r['interesting'],
                                       'pool': r['pool'], 'names': r['names'], 'trophy': r['trophy'],
                                       'support': r['support'], 'stored': r['stored']}
                                      for i, r in enumerate(rows)]) + '\n')


def self_test():
    policy = {'parent': base.PARENT, 'model': base.MODEL, 'membership': "p.corpus_version=$1"}
    w = where_clause(policy)
    assert base.PARENT in w and 'pack_number=1' in w
    try:
        where_clause({**policy, 'membership': 'x; DROP'})
    except ValueError:
        pass
    else:
        raise AssertionError('unsafe membership accepted')
    # puzzles() against a fake read-only connection: column order and filters
    pack = [['a', 'Card A', .6], ['b', 'Card B', .4]]
    good = ('pid1', 'v10', 'PremierDraft', base.MODEL, 2, True, 'b', 50, 'medium', .66, .66, pack, ['X'], 'h' * 32)
    rows_in = [good, ('pid2', 'v10', 'PremierDraft', 'other', 1, True, 'a', 1, 'easy', .1, 1., pack, [], 'h2'),
               ('pid3', 'v10', 'PremierDraft', base.MODEL, 3, True, 'a', 1, 'easy', .1, 1., pack, ['X'], None)]

    class Cur:
        def __init__(self, rows):
            self.rows, self.itersize = rows, 0
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False
        def execute(self, q, args=None):
            if 'draft_run_serving_revision' in q:
                self.rows = [('r1',)]
            assert ';' not in q
        def fetchone(self):
            return self.rows[0]
        def __iter__(self):
            return iter(self.rows)

    class Conn:
        def execute(self, q):
            return Cur([('on',)])
        def cursor(self, name=None):
            return Cur(list(rows_in) if name else [])
        def commit(self):
            pass
    out, audit = puzzles(Conn(), policy, 'ktk')
    assert len(out) == 1 and out[0]['source_hash'] == 'h' * 32 and out[0]['trophy'] == 'Card B'
    assert audit['non_v6_model'] == 1 and audit['pool_length_mismatch'] == 1 and audit['scorable'] == 1
    print('Joint production reader contracts passed: membership template guard, row parsing.')


if __name__ == '__main__':
    self_test()
