#!/usr/bin/env python3
"""Replay frozen J-H parameters with explicit strong and ordinary cohorts."""

import argparse
from collections import defaultdict
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

import numpy as np

import pool_aware_v7_joint_model as joint
from pool_aware_v7_corpus_scores import map_b, rounded
from pool_aware_v7_joint_embedding import EmbeddedDesign


def score_cohorts(tables, mask, cfg, parameters, exponent):
    """Keep one ordinary design and derive strong predictions on the same rows."""
    population, _ = joint._embedding_view(tables, mask)
    population.isolation = tables.isolation[mask]
    population.strong = np.zeros(population.R, dtype=bool)
    design = EmbeddedDesign(population, cfg)
    if not np.array_equal(parameters['cards'], population.cards):
        raise ValueError('Frozen fit and feature tables have different card coordinates.')
    strong = np.empty(population.offsets[-1])
    ordinary = np.empty_like(strong)
    fits = np.unique(population.isolation)
    for fold in fits:
        prefix = '' if fold == -1 else f'fold{fold}_'
        w = parameters[f'{prefix}w']
        vectors = parameters['embedding_v' if fold == -1 else f'{prefix}v']
        if w.size != design.P or vectors.shape[0] != population.C:
            raise ValueError('Frozen fit has the wrong shape for its scoring features.')
        ordinary_utility = design.score(w, vectors)
        strong_utility = ordinary_utility + design.strong_scoring_correction(w)
        use = np.repeat(population.isolation == fold, population.sizes)
        strong[use] = design.probabilities(exponent * strong_utility)[0][use]
        ordinary[use] = design.probabilities(exponent * ordinary_utility)[0][use]
    return population, strong, ordinary


def puzzle_scores(strong, ordinary, trophy, tau, actual_probability=None):
    """Evaluate both distributions against one stored production grade vector."""
    grade_input = rounded(strong) if actual_probability is None else actual_probability
    grades = np.asarray(map_b(grade_input, trophy, tau))
    grades_no_override = np.asarray(map_b(grade_input, -1, tau))
    gap = strong - ordinary
    return {
        'strong': float(strong @ grades), 'ordinary': float(ordinary @ grades),
        'gap': float(gap @ grades), 'gap_map_b': float(gap @ grades_no_override),
        'findability': grade_input[trophy], 'ordinary_trophy_probability': float(ordinary[trophy]),
        'under_50': [float(strong[grades < 50].sum()), float(ordinary[grades < 50].sum())],
        'under_25': [float(strong[grades < 25].sum()), float(ordinary[grades < 25].sum())],
    }


def grading_summary(rows):
    quantiles = [.50, .75, .90, .95, .99]
    fields = ['strong', 'ordinary', 'gap', 'gap_map_b']
    return {field: {'mean': float(np.mean([r[field] for r in rows])),
                    'p50_p75_p90_p95_p99': np.quantile([r[field] for r in rows], quantiles).tolist()}
            for field in fields} | {'n': len(rows)}


def score_puzzles(tables, cfg, params, exponent, tau, metadata, stored):
    t, strong, ordinary = score_cohorts(tables, tables.production, cfg, params, exponent)
    records, unverified = {}, 0
    for i, d in enumerate(t.z['drafts'][t.z['row_draft']]):
        row = metadata[int(str(d).removeprefix('puzzle:'))]
        a, b = t.offsets[i:i+2]
        names = t.cards[t.z['cand_card'][a:b]].tolist()
        trophy = int(t.z['row_chosen'][i])
        if names != row['names'] or names[trophy] != row['trophy']:
            raise ValueError('Frozen V7 scoring candidate order or answer has changed.')
        original = stored.get(row['puzzle_id'])
        if original is None:
            unverified += 1
            continue
        if (original['names'] != names or original['trophy_index'] != trophy
                or not np.allclose(strong[a:b], original['probability'], rtol=0, atol=5.00001e-7)):
            raise ValueError('Frozen strong cohort does not reproduce the sealed V7 probabilities.')
        record = puzzle_scores(strong[a:b], ordinary[a:b], trophy, tau, original['probability'])
        if original['grades'] != map_b(original['probability'], trophy, tau):
            raise ValueError('Stored production grade vector did not reproduce.')
        records[row['puzzle_id']] = dict(record, source_hash=row['source_hash'], event=row['mode'],
                                         pick=row['pick'], strong_prob=original['probability'],
                                         names=names, trophy=row['trophy'])
    return records, unverified


def observed_holdout(tables, cfg, params, exponent, tau):
    """Compare observed and predicted strong-minus-ordinary, grading every card with Map B."""
    observed_cohort = tables.strong[tables.validation & ~tables.train]
    t, strong, ordinary = score_cohorts(tables, tables.validation & ~tables.train, cfg, params, exponent)
    cells = defaultdict(list)
    for i, cohort in enumerate(observed_cohort):
        a, b = t.offsets[i:i+2]
        grades = np.asarray(map_b(rounded(strong[a:b]), -1, tau))
        cells[int(t.pick[i]), bool(cohort)].append((
            grades[t.z['row_chosen'][i]], strong[a:b] @ grades, ordinary[a:b] @ grades))
    return [{'pick': pick, 'cohort': 'strong' if cohort else 'ordinary', 'n': len(rows),
             'mean_observed_strong_prediction_ordinary_prediction': np.mean(rows, axis=0).tolist()}
            for (pick, cohort), rows in sorted(cells.items())]


def self_test():
    # Use the repository's model contract tests before any real-data replay.
    joint.self_test()
    p, q = np.array([.55, .30, .15]), np.array([.35, .45, .20])
    scores = puzzle_scores(p, q, 0, 1.6366536582849087)
    assert abs(scores['gap'] - (scores['strong'] - scores['ordinary'])) < 1e-12
    assert abs(scores['gap'] - scores['gap_map_b'] - (.55 - .35) * 5) < 1e-12
    assert scores['findability'] == .55
    fixture = dict(
        cards=np.array(['A', 'B', 'C', 'D']), drafts=np.array(['train', 'puzzle:0', 'puzzle:1']),
        card_group=np.array(['common'] * 4), card_strength=np.zeros(4),
        card_status=np.array(['readable'] * 4), card_pips=np.ones((4, 5), dtype=np.int8),
        card_colours=np.tile([1, 2, 4, 0], (6, 1)).astype(np.int8),
        cand_offsets=np.array([0, 4, 8, 12]), pool_offsets=np.array([0, 1, 2, 3]),
        pool_card=np.array([0, 0, 0]), row_draft=np.arange(3), row_cohort=np.zeros(3, int),
        row_split=np.array([0, 2, 2]), row_phase=np.array([0, 3, 3]), row_pick=np.array([2, 2, 2]),
        row_chosen=np.zeros(3, int), row_model=np.array([5, 5, 1]), row_isolation=np.array([-1, -1, 1]),
        cand_card=np.tile(np.arange(4), 3), cand_logit_base=np.zeros(12), cand_shift=np.zeros(12),
        cand_context=np.zeros(12), cand_context_weight=np.zeros(12),
        cand_features=np.zeros((12, 6)), cand_v6_reviewed=np.full(12, .25),
    )
    with TemporaryDirectory() as folder:
        path = Path(folder) / 'tables.npz'
        np.savez_compressed(path, **fixture)
        tables = joint.Tables(path)
        config = joint.Config('study-fixture', skill='H', embedding=True)
        ref, _ = joint._embedding_view(tables, tables.production)
        strong_design = EmbeddedDesign(ref, config)
        w = np.zeros(strong_design.P)
        w[strong_design.block['skill_card']] = [.8, -.5, .1, .0]
        w[strong_design.block['skill_struct']] = .2
        v = np.asarray([[1., 0.], [0., 1.], [.4, .4], [.2, .1]])
        params = dict(cards=tables.cards, w=w, embedding_v=v, fold1_w=-w, fold1_v=v)
        view, strong, ordinary = score_cohorts(tables, tables.production, config, params, 1.05)
        assert view.R == 2 and view.isolation.tolist() == [-1, 1]
        expected = [strong_design.probabilities(1.05 * strong_design.score(fit, v))[0]
                    for fit in (w, -w)]
        assert np.allclose(strong, np.r_[expected[0][:4], expected[1][4:]])
        shared = strong_design.probabilities(1.05 * strong_design.score(np.zeros_like(w), v))[0]
        assert np.allclose(ordinary, shared) and not np.allclose(strong, ordinary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tables', type=Path)
    parser.add_argument('--parameters', type=Path)
    parser.add_argument('--config', type=Path, default=Path('research/POOL-AWARE-V7-JOINT-CONFIG.json'))
    parser.add_argument('--scope', choices=('strict', 'legacy'))
    parser.add_argument('--private-map', type=Path)
    parser.add_argument('--sealed-scores', type=Path, help='Already authenticated and opened by the corpus workflow')
    parser.add_argument('--private-output', type=Path)
    parser.add_argument('--summary', type=Path)
    parser.add_argument('--holdout', action='store_true')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    start = perf_counter()
    config = json.loads(args.config.read_text())
    cfg = joint.Config(**config['recipe'])
    if cfg.skill != 'H' or not cfg.embedding:
        raise ValueError('This study requires the frozen J-H embedding recipe.')
    tables = joint.Tables(args.tables)
    exponent = config['temperature_exponents']['J'][args.scope]
    tau = config['map_b']['tau_regular']
    with np.load(args.parameters, allow_pickle=False) as params:
        if args.holdout:
            report = {'holdout': observed_holdout(tables, cfg, params, exponent, tau)}
        else:
            with args.sealed_scores.open() as source:
                stored = {row['puzzle_id']: row for row in map(json.loads, source)}
            rows, unverified = score_puzzles(tables, cfg, params, exponent, tau,
                                            json.loads(args.private_map.read_text()), stored)
            args.private_output.write_text(json.dumps(rows) + '\n')
            report = {'unverified': unverified, 'metrics': grading_summary(list(rows.values())) if rows else {}}
    report['seconds'] = round(perf_counter() - start, 3)
    args.summary.write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    main()
