#!/usr/bin/env python3
"""Recreate only the held-out feature rows needed to score frozen V7 fits.

The shipped builder still selects the exact training sources, builds the
source-isolated auxiliary counts and colors, and encodes the puzzles. The
matrix omits training rows and the strength prior, which only affect fitting.
The downstream research scorer verifies every resulting strong probability
against the original sealed corpus. This utility never fits a J-H model.
"""

import argparse
from pathlib import Path
from unittest.mock import patch

import numpy as np

import pool_aware_v7_joint_tables as joint


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--set', required=True)
    p.add_argument('--prior', type=Path, required=True)
    p.add_argument('--snapshot', type=Path, required=True)
    p.add_argument('--snapshot-sha256', required=True)
    p.add_argument('--parameters', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--connection-file', type=Path, required=True)
    p.add_argument('--policy', type=Path, required=True)
    p.add_argument('--private-output', type=Path, required=True)
    a = p.parse_args()
    with np.load(a.parameters, allow_pickle=False) as frozen:
        cards = frozen['cards'].tolist()
    base = joint.Builder

    class ScoringRows(base):
        def __init__(self, rules):
            super().__init__(rules)
            self.cards = cards.copy()
            self.index = {name: i for i, name in enumerate(cards)}

        def card(self, name):
            if name not in self.index:
                raise ValueError('A card is outside the frozen fit vocabulary.')
            return self.index[name]

        def add(self, draft, cohort, split, phase, *args, **kwargs):
            if phase == 'production':
                return super().add(draft, cohort, split, phase, *args, **kwargs)

    def no_strength_prior(*args):
        return None, {'status': 'unused_for_frozen_scoring'}

    with patch.object(joint, 'Builder', ScoringRows), patch.object(joint, 'restricted_strengths', no_strength_prior):
        joint.tables(a.set, a.prior, a.snapshot, a.snapshot_sha256, a.output, phase='shipped',
                     production=(a.connection_file, a.policy, a.private_output))


if __name__ == '__main__':
    main()
