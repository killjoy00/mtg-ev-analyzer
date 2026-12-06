# What the trophy requirement changes

Pack One serves real picks from trophy drafts. This comparison for [#1975](https://github.com/killjoy00/mtg-ev-analyzer/issues/1975) asks which situations those drafts contain more or less often than drafts by similarly experienced strong players who finished without a trophy. The outcome groups are compared before puzzle eligibility and Daily scheduling apply.

## Results

Across 54 archives for 27 sets, the comparison used 2,989,589 decisions from 377,458 drafts, including 108,717 trophies. Trophy drafts received better opening offers more often. The strongest-card top tenth rose by 2.76 percentage points in Premier and 1.92 points in Traditional. The direction held in 23 of the 24 Premier sets with opening data. Weak offers and color pressure were slightly less common later in Pack 1 and still appeared often.

| Situation | Premier non-trophy → trophy | Traditional non-trophy → trophy |
| --- | ---: | ---: |
| P1P1, best card in the top tenth | 9.24% → 12.01% | 9.23% → 11.15% |
| P1P1, top-three average in the top tenth | 9.39% → 11.69% | 9.36% → 10.95% |
| P1P1, top-three average in the bottom fifth | 20.67% → 18.17% | 20.71% → 18.95% |
| P1P5–P1P8, top-three average in the bottom fifth | 20.43% → 18.81% | 20.41% → 19.37% |
| P1P5–P1P8, weak offer after a weak opener | 4.22% → 3.40% | 4.14% → 3.62% |
| P1P5–P1P8, a clear leading color in the pool | 38.71% → 40.67% | 38.04% → 39.22% |
| P1P5–P1P8, color pressure when a color leads | 63.58% → 61.26% | 63.37% → 61.91% |

The public ECL, TLA and TMT archives omit P1P1 for both events. Their first available row is P1P2, with one card already in the pool. They contribute only to later-pick measures. The earlier offer experiment inferred pick numbering from the first available row. Use the direct comparison here for position-specific source results. The repeat-weak measure also requires an observed opener.

Under comparable offer and pool summaries at P1P5–P1P8, Premier trophy drafters picked a highest-rated card 38.66% of the time versus 36.68% in non-trophy drafts. The Traditional rates were 36.90% and 34.97%. This matched comparison covered 48–53% of measurable Premier rows and 20–22% of Traditional rows. In the defined color-pressure spots, matched Premier drafters selected a card in the leading color at almost the same rate in each group, 14.48% for trophies and 14.35% for non-trophies, with 33–36% coverage. The corresponding Traditional comparison had about 3% coverage. Actual pivots, reading signals and learning transfer remain unmeasured.

## Recommendation

**Keep the trophy requirement and neutral selection. Adopt neither experimental weight.** The clearest source effect is about three extra premium openings per hundred in Premier, with smaller differences later. Weak packs and color trade-offs are still common in trophy drafts. The prior Daily offer-weight experiment showed that a mild weight can reduce premium-card exposure, while the skill weight mainly reduced ordinary drafters’ expected scores. Neither gives evidence of a gameplay or learning benefit from correcting the measured source differences. Pack One already explains that the 100-point pick is what the trophy drafter chose and that other choices can earn credit. [Pack One scoring explanation](../scoring/index.html)

If a specific, materially underrepresented situation is identified in future sets, first check that enough eligible trophy puzzles cover it. A bounded adjustment within that existing pool could improve coverage while keeping the trophy pick, V7 grades, eligibility, difficulty mix and scheduling rules. The current results support an automated source audit ahead of that step. The audit can reuse the draft archive and strength-table refresh and has no role in opening a set for play.

## How the comparison works

Use the public 17Lands Premier and Traditional draft archives for the regular sets with frozen V7 results. Keep Pack 1 picks through P1P8, and compare P1P1, P1P2–P1P4, and P1P5–P1P8 separately. Require at least 100 prior games and the event-specific top-15% prior win-rate cutoff, with Pack One’s 60% floor. Compare terminal results in the recorded data. Premier trophies have seven wins and at most two losses. Premier non-trophies have three losses. Traditional drafts have three completed matches, with a 3–0 trophy. Incomplete or ambiguous results are excluded.

Rank the strongest rated card and the mean of the three strongest distinct rated cards against the combined trophy and non-trophy population at each set, event and pick. Each measure defines a bottom fifth and a top tenth. Fractional membership at tied thresholds preserves those reference shares. The repeat-weak diagnostic uses the product of bottom-fifth memberships for the opening pack and the current pack.

Use the prior pool recorded by 17Lands to check color context. A clear leading color has at least three monocolor cards in the pool and leads the next color by at least two. When a clear color is established, flag offers where the best rated monocolor card in a different color beats the best rated card in the leading color by at least one strength point, or where there is no monocolor option in the leading color. Require all offered nonbasic cards to have a strength rating and color label for that diagnostic. A colorless or multicolor card may still be a good choice. This frequency measures a specific trade-off available in the pack. A single pick outside the leading color does not establish a pivot.

For the observed choice cross-check, compare how often drafters took a highest-rated card after matching in coarse offer-strength, top-two separation and prior leading-color categories. For meaningful color-pressure spots, also compare how often drafters chose a monocolor card in their leading color at comparable offer strengths and off-color advantages. These are descriptive measures of actual choices. The strength table estimates card-level game-in-hand performance, and the outcomes of unchosen cards remain unobserved.

Match the two outcome groups within each set, event, exact pick, prior-win-rate bucket and prior-games bucket. The two choice comparisons additionally match the offer and pool categories above. Require at least 20 observations per outcome in each cell. Weight shared cells by `trophies × non-trophies / total`, and use the same weights for both outcome groups. The CSV gives raw and matched rates, the share of each cohort on common support, and approximate 95% intervals clustered by draft. Joining on coarse pack and pool summaries allows behavior to be compared where there is sample size. It leaves room for differences in the exact cards, signals, and archetypes.

## Reproduction

The [aggregate CSV](selection-study-1975-trophy-source.csv) gives event and per-set results. The [input coverage](selection-study-1975-trophy-source-coverage.json) gives the cohort cutoff, counts, and timing for each archive. The run read 5.61 GB of compressed drafts. The median archive scan took 14.1 seconds, with 22.1 minutes summed across the parallel tasks. The analysis needs no model fit, player telemetry or Daily-generation work.

Download the draft archives from the official [17Lands dataset list](https://www.17lands.com/public_datasets). For colors, request `https://www.17lands.com/card_ratings/data?expansion=SET&format=PremierDraft&end_date=YYYY-MM-DD` using the set’s Premier dataset date. The script reads only the `name` and `color` fields from those files. Strength values come from the checked-in `corpus/card-strength/` tables.

Run the script from the repository root with Python, NumPy and pandas available. Name archives `draft_data_public.SET.EVENT.csv.gz` and colors `SET.json`. The cache stores per-draft data locally. Publish only the aggregate CSV and coverage summary.

```sh
python scripts/pool_aware_v7_trophy_source_study.py \
  --archives ARCHIVE_DIRECTORY --colors COLOR_DIRECTORY \
  --cache LOCAL_CACHE_DIRECTORY \
  --output research/selection-study-1975-trophy-source.csv \
  --summary research/selection-study-1975-trophy-source-coverage.json
```

[17Lands public datasets](https://www.17lands.com/public_datasets)
