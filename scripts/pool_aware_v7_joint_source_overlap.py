#!/usr/bin/env python3
"""Issue #1863: how many stored Pack One puzzles come from drafts J trains on?

Read-only. For one format, hashes every draft in J's v4 development tables the
way the corpus does (sha256 of "set|draft id", 32 hex) and counts how many
stored puzzles in the production serving membership (the shadow's own query
filter) have a source draft among J's development training drafts or its
development holdout drafts. Both groups are training drafts of the final fit,
which trains on the whole residual window. Only counts leave the process: no
puzzle IDs, hashes or draft IDs are printed or written.
"""
from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np

import pool_aware_v7_joint_production as prod
import pool_aware_v7_joint_tables as jt
import pool_aware_v7_final_production_shadow as base

QUERY = """SELECT p.source_draft_hash, coalesce(p.payload->>'source_event_type','PremierDraft')
  FROM draft_run_verified_puzzles p WHERE p.set_id=%s AND {where}"""


def overlap(sid, tables, connection_file, policy, output):
    import psycopg
    with np.load(tables, allow_pickle=False) as z:
        drafts, split, row_draft = z['drafts'], z['row_split'], z['row_draft']
    train = set(np.unique(row_draft[split == 0]).tolist())
    names = [str(d) for d in drafts]
    kind = {jt.source_hash(sid, d): ('development_training' if i in train else 'development_holdout')
            for i, d in enumerate(names)}
    counts = Counter()
    with psycopg.connect(Path(connection_file).read_text().strip(), autocommit=False,
                         options='-c default_transaction_read_only=on -c statement_timeout=120000 '
                                 '-c application_name=packone-v7-source-overlap') as conn:
        base.begin(conn)
        with conn.cursor() as cur:
            cur.execute(QUERY.format(where=prod.where_clause(json.loads(Path(policy).read_text()))), (sid,))
            for source, mode in cur:
                counts[(mode, kind.get(source, 'not_in_j_data'))] += 1
        conn.commit()
    out = {'set': sid, 'read_only': True, 'validation_opened': False,
           'puzzles': {f'{m}|{k}': n for (m, k), n in sorted(counts.items())},
           'total': sum(counts.values()),
           'source_in_final_training': sum(n for (m, k), n in counts.items() if k != 'not_in_j_data')}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, indent=2, sort_keys=True) + '\n')
    print(json.dumps(out), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--set', required=True)
    p.add_argument('--tables', type=Path, required=True)
    p.add_argument('--connection-file', type=Path, required=True)
    p.add_argument('--policy', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    overlap(a.set, a.tables, a.connection_file, a.policy, a.output)


if __name__ == '__main__':
    main()
