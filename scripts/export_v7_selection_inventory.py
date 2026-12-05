#!/usr/bin/env python3
"""Snapshot the V7 Daily research inventory without reading any player data."""

import argparse
import gzip
from datetime import date
import json
from pathlib import Path
from subprocess import check_output

import psycopg
from psycopg.rows import dict_row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--connection-file', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--day', type=date.fromisoformat, required=True)
    a = parser.parse_args()
    sql = json.loads(check_output(['node', 'scripts/export-v7-selection-study.mjs']))
    summary = {}
    with psycopg.connect(a.connection_file.read_text().strip(), row_factory=dict_row,
                          options='-c default_transaction_read_only=on -c statement_timeout=180000') as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        if conn.execute('SHOW transaction_read_only').fetchone()['transaction_read_only'] != 'on':
            raise RuntimeError('Selection research requires a read-only snapshot.')
        with gzip.open(a.output, 'wt', encoding='utf-8') as out:
            sets = conn.execute(sql['sets'], (sql['parent'],)).fetchall()
            history = conn.execute(sql['history'], (a.day, a.day)).fetchall()
            if not sets:
                raise ValueError('No active V7 Daily inventory found.')
            out.write(json.dumps(dict(parent=sql['parent'], sets=sets, history=history)) + '\n')
            for item in sets:
                sid = item['set_id']
                with conn.cursor(name='selection_study_inventory') as cursor:
                    cursor.execute(sql['rows'], (sid,))
                    n = 0
                    for row in cursor:
                        out.write(json.dumps(dict(row, set_id=sid), separators=(',', ':')) + '\n')
                        n += 1
                    summary[sid] = n
    print(json.dumps({'parent': sql['parent'], 'eligible_puzzles': summary, 'history_rows': len(history)}))


if __name__ == '__main__':
    main()
