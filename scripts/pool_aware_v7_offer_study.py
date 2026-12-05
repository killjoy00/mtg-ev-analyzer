#!/usr/bin/env python3
"""Pack 1 opportunity baselines for #1975. Inputs are 17Lands draft archives."""

import argparse
from collections import Counter, defaultdict
import csv
import json
from pathlib import Path
from time import perf_counter

import numpy as np

from build_card_strength_tables import BASICS
from build_replays import open_text, parse_games_lower_bound, parse_rate_bucket, quantile_cutoff


METRICS = ('best', 'top_three')
TAILS = (.90, .95, .99)
MIN_GAMES = 100
STRONG_FRACTION = .15
AVAILABILITY_MIN = 30


def measure(names, strength):
    """Use rated card names, counting a repeated printing once as a choice."""
    names = set(names) - BASICS
    scores = sorted((strength[name] for name in names if name in strength), reverse=True)
    best = scores[0] if scores else None
    top_three = round(sum(scores[:3]) / 3, 8) if len(scores) >= 3 else None
    return (best, top_three), len(names) - len(scores)


def scan(path, event, strength, cutoff=None, max_pick=10):
    """Read once, then classify by the uncapped, event-specific strong cohort."""
    skills, counts = {}, {}
    # Denominators include every valid offer, even when one or both measures are missing.
    packs, unrated, cards = Counter(), Counter(), Counter()
    min_pick = max_pick
    skipped = Counter()
    with open_text(path) as handle:
        reader = csv.reader(handle)
        header = next(reader)
        indices = {name: header.index(name) for name in (
            'draft_id', 'pack_number', 'pick_number', 'user_n_games_bucket',
            'user_game_win_rate_bucket', 'event_match_wins', 'event_match_losses',
        )}
        offered = [(i, field.removeprefix('pack_card_')) for i, field in enumerate(header)
                   if field.startswith('pack_card_')]
        if not offered:
            raise ValueError('Draft archive has no offered-card columns.')
        did, pack, pick, games, rate, wins, losses = indices.values()
        for row in reader:
            try:
                position = int(row[pick])
            except (ValueError, IndexError):
                skipped['malformed_position'] += 1
                continue
            if row[pack] != '0' or not 0 <= position <= max_pick:
                continue
            min_pick = min(min_pick, position)
            if not row[did]:
                skipped['missing_draft'] += 1
                continue
            info = skills.get(row[did])
            if info is None:
                experience = parse_games_lower_bound(row[games])
                win_rate = parse_rate_bucket(row[rate])
                info = (experience, win_rate)
                skills[row[did]] = info
            experience, win_rate = info
            if experience is None or experience < MIN_GAMES or win_rate is None or win_rate < .60:
                continue
            if event == 'TradDraft':
                trophy = row[wins] == '3' and row[losses] == '0'
            else:
                trophy = row[wins] == '7' and row[losses] in ('0', '1', '2')
            names = {name for i, name in offered if row[i] not in ('', '0', '0.0')}
            if not names:
                skipped['empty_offer'] += 1
                continue
            key = (position, win_rate, trophy)
            packs[key] += 1
            values, missing = measure(names, strength)
            if missing:
                unrated[key] += 1
            for metric, value in zip(METRICS, values):
                if value is not None:
                    counts.setdefault((key, metric), Counter())[value] += 1
            cards.update((key, name) for name in names - BASICS)
    qualified = [rate for games, rate in skills.values()
                 if games is not None and games >= MIN_GAMES and rate is not None]
    calculated = max(.60, quantile_cutoff(qualified, STRONG_FRACTION))
    cutoff = calculated if cutoff is None else cutoff
    offset = 1 if min_pick == 0 else 0
    result = {}
    for position in range(1, max_pick + 1):
        result[position] = dict(packs=0, trophy_packs=0, unrated=0, trophy_unrated=0,
                                broad=defaultdict(Counter), trophy=defaultdict(Counter),
                                cards=Counter(), trophy_cards=Counter())
    for (raw_pick, rate, trophy), count in packs.items():
        position = raw_pick + offset
        if position not in result or rate < cutoff:
            continue
        cell = result[position]
        cell['packs'] += count
        cell['unrated'] += unrated[(raw_pick, rate, trophy)]
        if trophy:
            cell['trophy_packs'] += count
            cell['trophy_unrated'] += unrated[(raw_pick, rate, trophy)]
        for metric in METRICS:
            values = counts.get(((raw_pick, rate, trophy), metric), {})
            cell['broad'][metric].update(values)
            if trophy:
                cell['trophy'][metric].update(values)
    for ((raw_pick, rate, trophy), name), count in cards.items():
        position = raw_pick + offset
        if position in result and rate >= cutoff:
            result[position]['cards'][name] += count
            if trophy:
                result[position]['trophy_cards'][name] += count
    return result, dict(cutoff=cutoff, reconstructed_cutoff=calculated,
                        experienced_drafts=len(qualified),
                        strong_drafts=sum(rate >= cutoff for rate in qualified),
                        pick_offset=offset, skipped=dict(skipped))


class Percentiles:
    """Midranks for comparisons and fractional threshold ties for exact tail mass."""

    def __init__(self, counts):
        self.values = np.asarray(sorted(counts), dtype=float)
        self.ranks = np.r_[0, np.cumsum([counts[v] for v in self.values])]
        self.n = int(self.ranks[-1])

    def bounds(self, value):
        left = np.searchsorted(self.values, value, side='left')
        right = np.searchsorted(self.values, value, side='right')
        return self.ranks[left] / self.n, self.ranks[right] / self.n

    def describe(self, counts):
        n = sum(counts.values())
        if not n or not self.n:
            return {'n': n}
        ranks = [(value, count, *self.bounds(value)) for value, count in counts.items()]
        tails = {}
        for tail in TAILS:
            mass = sum(count * (1. if lo >= tail else 0. if hi <= tail else
                                (hi - tail) / (hi - lo))
                       for _, count, lo, hi in ranks)
            tails[str(round(100 * tail))] = {'share': mass / n, 'exposure_ratio': mass / (n * (1 - tail))}
        return {
            'n': n,
            'mean_strength_points': sum(v * c for v, c, _, _ in ranks) / n,
            'mean_percentile': sum(c * (lo + hi) / 2 for _, c, lo, hi in ranks) / n,
            'tails': tails,
        }


def report(cells, include_reference=False):
    output = {}
    for pick, cell in cells.items():
        metrics = {}
        for metric in METRICS:
            ref = Percentiles(cell['broad'][metric])
            metrics[metric] = dict(
                strong=ref.describe(cell['broad'][metric]),
                trophy=ref.describe(cell['trophy'][metric]),
            )
        availability = []
        if cell['trophy_packs']:
            for name, count in cell['cards'].items():
                trophy = cell['trophy_cards'][name]
                if min(count, trophy, cell['trophy_packs'] - trophy) >= AVAILABILITY_MIN:
                    rate = count / cell['packs']
                    trophy_rate = trophy / cell['trophy_packs']
                    availability.append(dict(card=name, strong_packs=count, trophy_packs=trophy,
                                             strong_share=rate, trophy_share=trophy_rate))
        availability.sort(key=lambda row: (-abs(row['trophy_share'] - row['strong_share']), row['card']))
        output[pick] = {key: cell[key] for key in ('packs', 'trophy_packs', 'unrated', 'trophy_unrated')}
        output[pick].update(metrics=metrics, availability_supported=len(availability),
                            availability_largest_changes=availability[:5])
        if include_reference:
            output[pick]['reference_counts'] = {metric: sorted(cell['broad'][metric].items())
                                                 for metric in METRICS}
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--set', required=True)
    parser.add_argument('--event', choices=('PremierDraft', 'TradDraft'), required=True)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--cutoff', type=float)
    parser.add_argument('--max-pick', type=int, default=10)
    parser.add_argument('--include-reference', action='store_true')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    started = perf_counter()
    table = json.loads((Path('corpus/card-strength') / f'{args.set}.json').read_text())
    strength = {name: values[0] for name, values in table['cards'].items()}
    cells, population = scan(args.archive, args.event, strength, args.cutoff, args.max_pick)
    result = dict(set=args.set, event=args.event, population=population, archive_bytes=args.archive.stat().st_size,
                  seconds=round(perf_counter() - started, 3), picks=report(cells, args.include_reference))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    main()
