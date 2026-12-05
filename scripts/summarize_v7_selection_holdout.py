#!/usr/bin/env python3
"""Use existing anonymized V7 acceptance artifacts to check observed choices."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archives', nargs='+', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    cells = defaultdict(lambda: ([], []))
    for archive in args.archives:
        with ZipFile(archive) as bundle:
            candidates = [f for f in bundle.namelist() if f.endswith('.json')]
            for name in candidates:
                report = json.loads(bundle.read(name))
                if report.get('phase') != 'validation' or 'bank' not in report or 'J' not in report['bank_arms']:
                    continue
                j = 5 + report['bank_arms'].index('J')
                for row in report['bank']:
                    cohort, _, pick = row[:3]
                    if not 1 <= pick <= 8 or report['set'] == 'powered-cube':
                        continue
                    cells[report['set'], pick][0 if cohort == 'elite' else 1].append(row[j])
    results = []
    for (sid, pick), (strong, ordinary) in sorted(cells.items()):
        if len(strong) < 30 or len(ordinary) < 30:
            continue
        results.append(dict(set=sid, pick=pick, strong_n=len(strong), ordinary_n=len(ordinary),
                            observed_strong=float(np.mean(strong)), observed_ordinary=float(np.mean(ordinary)),
                            observed_gap=float(np.mean(strong) - np.mean(ordinary))))
    if not results:
        raise ValueError('No comparable observed V7 cohort choices in the supplied archives.')
    args.output.write_text(json.dumps(results, indent=2) + '\n')


if __name__ == '__main__':
    main()
