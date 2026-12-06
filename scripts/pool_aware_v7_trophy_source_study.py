#!/usr/bin/env python3
"""Compare Pack 1 situations in completed 17Lands trophy and non-trophy drafts."""

import argparse
from collections import Counter
import csv
import gzip
from io import StringIO
import json
from pathlib import Path
from time import perf_counter

import numpy as np
import pandas as pd

from pool_aware_v7_offer_study import BASICS, MIN_GAMES, STRONG_FRACTION, Percentiles
from build_replays import parse_games_lower_bound, parse_rate_bucket, quantile_cutoff


COLORS = 'WUBRG'
WEAK = .20
TAIL = .10
MIN_CELL = 20
METADATA = ('draft_id', 'pack_number', 'pick_number', 'pick', 'user_n_games_bucket',
            'user_game_win_rate_bucket', 'event_match_wins', 'event_match_losses')
STAGES = {'opening': (1, 1), 'early': (2, 4), 'later': (5, 8)}
MEASURES = {
    'weak_best': ('best card in bottom fifth', []),
    'weak_top_three': ('top-three average in bottom fifth', []),
    'premium_best': ('best card in top tenth', []),
    'premium_top_three': ('top-three average in top tenth', []),
    'repeat_weak': ('weak offer after a weak opener', []),
    'clear_color': ('clear leading color', []),
    'color_pressure': ('stronger off-color offer when a color leads', []),
    'picked_best': ('picked a strongest rated card', ['offer_bin', 'runner_up_tight', 'leader']),
    'picked_leading_color': ('picked the leading color in a color-pressure spot', ['offer_half', 'color_gap_large', 'leader']),
}


def make_pack_features(chunk, pack_columns, pool_columns, strengths, color_codes, pool_codes):
    offered = chunk[pack_columns].to_numpy() > 0
    pool = chunk[pool_columns].to_numpy()
    values = np.where(offered, strengths, -np.inf)
    three = np.partition(values, -3, axis=1)[:, -3:]
    three.sort(axis=1)
    top_by_color = {
        f'top_{color}': values[:, color_codes == color].max(axis=1, initial=-np.inf)
        for color in COLORS
    }
    prior = {f'prior_{color}': pool[:, pool_codes == color].sum(axis=1) for color in COLORS}
    return chunk.assign(best=three[:, 2], runner_up=three[:, 1],
                        top_three=three.mean(axis=1).round(8),
                        unrated=(offered & ~np.isfinite(strengths) & (color_codes != 'basic')).any(axis=1),
                        unknown_color=(offered & (color_codes == '?')).any(axis=1),
                        consistent_pool=pool.sum(axis=1) == (chunk.position.to_numpy() - 1),
                        unknown_prior=(pool[:, pool_codes == '?'] > 0).any(axis=1),
                        **top_by_color, **prior)


def first_pack_chunks(archive, columns, dtype, header):
    """Skip the wide card vectors for rows that cannot enter the analysis."""
    prefix = ['expansion', 'event_type', 'draft_id', 'draft_time', 'rank',
              'event_match_wins', 'event_match_losses', 'pack_number', 'pick_number']
    suffix = ['user_n_games_bucket', 'user_game_win_rate_bucket']
    options = dict(usecols=columns, dtype=dtype, keep_default_na=False)
    if list(header[:9]) != prefix or list(header[-2:]) != suffix:
        yield from pd.read_csv(archive, chunksize=16_000, **options)
        return
    positions = {str(n) for n in range(2, 8)}
    games, rates = {}, {}
    with gzip.open(archive, 'rt', newline='') as handle:
        line_header = next(handle)
        kept = [line_header]
        for line in handle:
            fields = line.split(',', 9)
            if len(fields) != 10 or any('"' in value for value in fields[:9]):
                fields = next(csv.reader([line]))
            pack, pick = fields[7:9]
            if pack != '0':
                continue
            if pick not in ('0', '1'):
                if pick not in positions:
                    continue
                _, raw_games, raw_rate = line.rstrip().rsplit(',', 2)
                if raw_games not in games:
                    games[raw_games] = parse_games_lower_bound(raw_games) or 0
                if raw_rate not in rates:
                    rates[raw_rate] = parse_rate_bucket(raw_rate) or 0
                if games[raw_games] < MIN_GAMES or rates[raw_rate] < .60:
                    continue
            kept.append(line)
            if len(kept) == 16_001:
                yield pd.read_csv(StringIO(''.join(kept)), **options)
                kept = [line_header]
        if len(kept) > 1:
            yield pd.read_csv(StringIO(''.join(kept)), **options)


def read_archive(archive, strength, colors, event):
    header = pd.read_csv(archive, nrows=0).columns
    columns = [name for name in header if name.startswith('pack_card_')]
    pool_columns = [name for name in header if name.startswith('pool_')]
    names = [name.removeprefix('pack_card_') for name in columns]
    scores = np.array([strength.get(name, -np.inf) if name not in BASICS else -np.inf for name in names])
    codes = np.array(['basic' if name in BASICS else colors.get(name, '?') for name in names])
    pool_names = [name.removeprefix('pool_') for name in pool_columns]
    pool_codes = np.array(['basic' if name in BASICS else colors.get(name, '?') for name in pool_names])
    dtype = {name: 'int8' for name in [*columns, *pool_columns]}
    dtype.update({name: str for name in METADATA})
    fragments, starters = [], []
    for chunk in first_pack_chunks(archive, [*METADATA, *columns, *pool_columns], dtype, header):
        first_eight = chunk.loc[chunk.pack_number.eq('0') & chunk.pick_number.isin(map(str, range(8)))]
        if first_eight.empty:
            continue
        first_eight = first_eight.assign(position=first_eight.pick_number.astype('int8') + 1)
        # Some published sets omit P1P1. Read the next available pre-event record
        # without treating an offer with a nonempty prior pool as an opener.
        openers = first_eight.loc[first_eight.position.le(2), list(METADATA) + ['position']]
        starters.append(openers)
        games = {raw: parse_games_lower_bound(raw) for raw in first_eight.user_n_games_bucket.unique()}
        rates = {raw: parse_rate_bucket(raw) for raw in first_eight.user_game_win_rate_bucket.unique()}
        qualified = first_eight.loc[first_eight.user_n_games_bucket.map(games).ge(MIN_GAMES)
                                    & first_eight.user_game_win_rate_bucket.map(rates).ge(.60)]
        if not qualified.empty:
            features = make_pack_features(qualified, columns, pool_columns, scores, codes, pool_codes)
            fragments.append(features.drop(columns=[*columns, *pool_columns]))

    opener = pd.concat(starters, ignore_index=True).drop_duplicates()
    opener = opener.loc[opener.draft_id.ne('') & ~opener.duplicated(['draft_id', 'position'], keep=False)]
    opener = opener.sort_values('position').drop_duplicates('draft_id').copy()
    opener['experience'] = opener.user_n_games_bucket.map(parse_games_lower_bound)
    opener['prior_win_rate'] = opener.user_game_win_rate_bucket.map(parse_rate_bucket)
    experienced = opener.loc[opener.experience.ge(MIN_GAMES), 'prior_win_rate'].dropna()
    cutoff = max(.60, quantile_cutoff(experienced.tolist(), STRONG_FRACTION))
    opener = opener.loc[opener.experience.ge(MIN_GAMES) & opener.prior_win_rate.ge(cutoff)].copy()
    wins = pd.to_numeric(opener.event_match_wins, errors='coerce')
    losses = pd.to_numeric(opener.event_match_losses, errors='coerce')
    if event == 'PremierDraft':
        trophy = wins.eq(7) & losses.isin([0, 1, 2])
        terminal = trophy | (losses.eq(3) & wins.isin(range(7)))
    else:
        trophy = wins.eq(3) & losses.eq(0)
        terminal = wins.isin(range(4)) & losses.eq(3 - wins)
    opener = opener.assign(trophy=trophy)
    rows = pd.concat(fragments, ignore_index=True).drop_duplicates()
    rows = rows.merge(opener.loc[terminal, ['draft_id', 'experience', 'prior_win_rate', 'trophy',
                                            'event_match_wins', 'event_match_losses']],
                      on=['draft_id', 'event_match_wins', 'event_match_losses'], validate='many_to_one')
    rows = rows.loc[~rows.duplicated(['draft_id', 'position'], keep=False)].copy()
    return rows, {'cutoff': cutoff, 'strong_source_drafts': len(opener),
                  'terminal_strong_source_drafts': int(terminal.sum()),
                  'drafts': rows.draft_id.nunique(), 'decisions': len(rows),
                  'opening_packs': int(rows.position.eq(1).sum()),
                  'valid_pool_context': int(rows.consistent_pool.sum())}


def fractional_rank(values):
    reference = Percentiles(Counter(values))
    return reference.bounds(values.to_numpy())


def opportunity(rows):
    for metric in ('best', 'top_three'):
        rows['weak_' + metric] = np.nan
        rows['premium_' + metric] = np.nan
        for _, offer in rows.loc[np.isfinite(rows[metric])].groupby('position'):
            lo, hi = fractional_rank(offer[metric])
            rows.loc[offer.index, 'weak_' + metric] = ((WEAK - lo) / (hi - lo)).clip(0, 1)
            rows.loc[offer.index, 'premium_' + metric] = ((hi - 1 + TAIL) / (hi - lo)).clip(0, 1)
            if metric == 'top_three':
                mid = (lo + hi) / 2
                rows.loc[offer.index, 'offer_bin'] = (5 * mid).astype(int)
                rows.loc[offer.index, 'offer_half'] = (2 * mid).astype(int)
    opening_weak = rows.loc[rows.position.eq(1)].set_index('draft_id').weak_top_three
    rows['repeat_weak'] = rows.draft_id.map(opening_weak).mul(rows.weak_top_three)


def draft_context(rows, strength, colors):
    picked_color = rows.pick.map(colors)
    prior = rows[[f'prior_{color}' for color in COLORS]].set_axis(list(COLORS), axis=1)
    counts = np.sort(prior.to_numpy(), axis=1)
    known_pick = rows.pick.isin(colors) | rows.pick.isin(BASICS)
    clear = (counts[:, -1] >= 3) & (counts[:, -1] - counts[:, -2] >= 2)
    rows['leader'] = prior.idxmax(axis=1).where(clear, '')
    rows.loc[rows.unknown_prior | ~rows.consistent_pool, 'leader'] = None
    rows['clear_color'] = rows.leader.ne('').astype(float).where(rows.leader.notna())

    # Limit the diagnostic to mono-color candidates. A splash, land, or gold card
    # may still be the right pick. This is a color-pressure proxy, not a pivot label.
    by_color = rows[[f'top_{color}' for color in COLORS]].to_numpy()
    lead_index = prior.to_numpy().argmax(axis=1)
    in_color = by_color[np.arange(len(rows)), lead_index].copy()
    by_color[np.arange(len(rows)), lead_index] = -np.inf
    outside = by_color.max(axis=1)
    measured = clear & ~rows.unknown_color & ~rows.unrated & rows.leader.notna()
    gap = outside - np.where(np.isfinite(in_color), in_color, -1_000_000.)
    pressure = np.isfinite(outside) & (gap >= 1.)
    rows['color_pressure'] = pd.Series(pressure, index=rows.index).where(measured).astype(float)
    rows['picked_leading_color'] = picked_color.eq(rows.leader).where(measured & pressure & known_pick).astype(float)
    rows['color_gap_large'] = gap >= 2.

    pick_value = rows.pick.map(strength)
    rows['picked_best'] = pick_value.ge(rows.best).where(pick_value.notna() & np.isfinite(rows.best)).astype(float)
    rows['runner_up_tight'] = rows.best.sub(rows.runner_up).lt(1.)


def analyze(rows, metric, extra_context):
    keys = ['set', 'event', 'position', 'experience', 'prior_win_rate', *extra_context]
    frame = rows.dropna(subset=[metric, *extra_context])
    n = frame.groupby('trophy').size().reindex([False, True], fill_value=0)
    means = frame.groupby('trophy')[metric].mean()
    levels = frame.groupby([*keys, 'trophy'], observed=True)[metric].agg(['size', 'mean']).unstack()
    if levels.empty or not n.all():
        return None
    cells = levels.loc[levels['size'].ge(MIN_CELL).all(axis=1)]
    if cells.empty:
        return None
    size = cells['size']
    weight = size[True] * size[False] / (size[True] + size[False])
    total_weight = float(weight.sum())
    weight /= total_weight
    matched = cells['mean'].mul(weight, axis=0).sum(axis=0)
    # Cluster uncertainty by draft because the later-pick rows share a drafter and pool.
    weights = pd.DataFrame({'weight': weight})
    for cohort in [False, True]:
        weights['mean_' + str(cohort)] = cells['mean'][cohort]
        weights['scale_' + str(cohort)] = weight / size[cohort]
    residual = frame.join(weights, on=keys, how='inner')
    contribution = np.where(residual.trophy,
                            (residual[metric] - residual.mean_True) * residual.scale_True,
                            -(residual[metric] - residual.mean_False) * residual.scale_False)
    cluster = residual.assign(contribution=contribution).groupby(['set', 'event', 'draft_id']).contribution.sum()
    se = float(np.sqrt(np.square(cluster).sum()))
    gap = float(matched[True] - matched[False])
    return dict(non_trophy=int(n[False]), trophy=int(n[True]),
                raw_non_trophy=float(means[False]), raw_trophy=float(means[True]),
                matched_non_trophy=float(matched[False]), matched_trophy=float(matched[True]),
                support_non_trophy=float(size[False].sum() / n[False]),
                support_trophy=float(size[True].sum() / n[True]), cells=len(cells),
                matched_weight=total_weight, standard_error=se,
                gap=gap, ci_low=gap - 1.96 * se, ci_high=gap + 1.96 * se)


def summarize(rows, group):
    output = []
    for stage, (start, end) in STAGES.items():
        for metric, (_, extra_context) in MEASURES.items():
            if metric in {'clear_color', 'color_pressure', 'picked_leading_color'} and stage != 'later':
                continue
            if metric == 'repeat_weak' and stage == 'opening':
                continue
            result = analyze(rows.loc[rows.position.between(start, end)], metric, extra_context)
            if result is not None:
                output.append(dict(group=group, stage=stage, metric=metric, **result))
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archives', type=Path, required=True)
    parser.add_argument('--colors', type=Path, required=True,
                        help='17Lands Premier card-ratings JSON by uppercase set code')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--summary', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--only', metavar='SET/EVENT',
                        help='Process a single archive for parallel scan and cache building')
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    analyses, data, coverage = [], [], []
    for archive in sorted(args.archives.glob('draft_data_public.*.csv.gz')):
        name = archive.name.split('.')
        sid, event = name[1:3]
        if args.only and args.only != f'{sid}/{event}':
            continue
        started = perf_counter()
        cached_rows = args.cache / f'{sid}-{event}.pkl'
        if cached_rows.exists():
            rows, info = pd.read_pickle(cached_rows)
        else:
            strength_path = Path('corpus/card-strength') / f'{sid.lower()}.json'
            strength = {card: row[0] for card, row in json.loads(strength_path.read_text())['cards'].items()}
            ratings_path = args.colors / f'{sid}.json'
            ratings = json.loads(ratings_path.read_text()) if ratings_path.exists() else []
            colors = {card['name']: card['color'] for card in ratings if isinstance(card.get('color'), str)}
            rows, info = read_archive(archive, strength, colors, event)
            rows = rows.sort_values(['draft_id', 'position'], ignore_index=True)
            rows[['set', 'event']] = [sid, event]
            opportunity(rows)
            draft_context(rows, strength, colors)
            rows = rows[['set', 'event', 'draft_id', 'position', 'experience', 'prior_win_rate', 'trophy',
                         *MEASURES, 'offer_bin', 'offer_half', 'runner_up_tight', 'leader', 'color_gap_large']]
            info.update(set=sid, event=event, bytes=archive.stat().st_size,
                        trophy_drafts=rows.loc[rows.trophy, 'draft_id'].nunique(),
                        measured_seconds=round(perf_counter() - started, 2))
            pd.to_pickle((rows, info), cached_rows)
        coverage.append(info)
        data.append(rows)
        analyses.extend(summarize(rows, f'{sid}/{event}'))
        print(sid, event, info['drafts'], info['trophy_drafts'], info['opening_packs'], info['measured_seconds'], flush=True)
    if not data:
        parser.error('No matching draft archives found')
    full = pd.concat(data, ignore_index=True)
    for event, rows in full.groupby('event'):
        analyses.extend(summarize(rows, event))
    pd.DataFrame(analyses).to_csv(args.output, index=False, float_format='%.8f')
    args.summary.write_text(json.dumps(coverage, indent=2) + '\n')


if __name__ == '__main__':
    main()
