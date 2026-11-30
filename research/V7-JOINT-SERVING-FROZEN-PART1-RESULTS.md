# Frozen-recipe Part 1 results (development proxy, not served inventory)

All 31 corrected round-3 formats, 249,562 strong decisions (Strict 173,406, Legacy 63,364, Cube 4,120, selectable-only HBG/PIO/SIR 8,672). [Pinned inputs](V7-JOINT-SERVING-FROZEN-SNAPSHOT.json): main 46284666821, WOE 46310120996, MOM/full pooled 46316888773; all 32 ZIP digests verified and per-format raw and full scope tempered strong log-loss parity against official report. J2-s1 only, normalized probability^1.10 regular / ^1.00 Cube. Incumbent is raw production v6. No additional display sharpening after tempering.

**Map B:** official config was still recipe-frozen with tau fields null. Provisional independent severe-tail fit on *tempered* J2-s1: regular 1.725853438 (14,527/236,770 below 25, exactly equal to v6; matching interval [1.725839719, 1.725867157]), Cube 1.736917254 (287/4,120, interval [1.736807872, 1.737026635]). This is not the grading agent's freeze. Use its final handoff when available. Selectable-only uses regular tau only as sensitivity.

## Findability and difficulty
Development proxy, not served inventory. Among v6 floor-20 survivors, findability at 12% removes 9.22% regular (20,888/226,651), 11.76% Cube (460/3,912). Across *all* strong development rows, 12% plus structural size >=4 removes 12.48% regular / 15.15% Cube. Matched-removal threshold vs v6 implied floor 40: 11.543% regular / 11.142% Cube; only 10,150/19,898 regular removals overlap, i.e. 51%. Equivalent-v6-only removals have 25.09% J findability; J-only removals 7.39%. Conditional findability sweep 5/10/12/15/20: regular 2.70/7.29/9.22/12.16/16.93%, Cube 3.99/9.28/11.76/15.59/21.98%.

| Scope | J ratio median | Findability median (%) | Expected score median | Spearman J ratio / findability | J ratio / expected | Findability / expected |
|---|---:|---:|---:|---:|---:|---:|
| Strict | 29 | 55.32 | 84.48 | -.652 | -.506 | .507 |
| Legacy | 30 | 53.06 | 83.87 | -.632 | -.495 | .503 |
| Cube | 38 | 42.58 | 80.98 | -.510 | -.286 | .362 |

Incumbent v6 rating correlations vs J findability/expected: Strict -.395/-.344, Legacy -.393/-.352, Cube -.205/-.189. Expected-score 25/75th-percentile cutpoints among 12%-eligible active rows: regular 78.9193 / 90.6573; Cube 75.6513 / 85.9225. Bands are candidate scoring risk, not proof of player experience.

## Section 5 — interesting gate
Development proxy, not served inventory. Current gate is >=4 candidates, leader <=.75, second/leader >=.2. Regular v6 fails 5.01%; tempered J fails 42.02%, with 37.17% newly failing and 0.16% newly passing (all-row denominators). Cube 1.53% → 30.44%. After 12% findability:
| Scope | Findability + structural keep (all-row %) | + current gate | + cap .85 | + cap .90 |
|---|---:|---:|---:|---:|
| Regular | 87.52% | 50.76% | 53.17% | 53.17% |
| Cube | 84.85% | 59.10% | 60.63% | 60.63% |

Active-window J gate incremental removal among eligible regular E/M/H 85.33/37.19/9.09%; Cube 64.79/22.96/7.79%. Raising only leader cap does little because runner >= .2 implies leader <= 1/1.2. Exact 1/5/2 feasible all eligible scopes without shape gate; current shape gate alone fails some arrangements for selectable-only PIO (48/60 feasible). With Easy findability >=50%, current shape gate creates missing arrangements in 17/31 formats (14/28 eligible); >=60% creates no feasible exact current runs in any format. Without shape gate both Easy sensitivities retain all arrangements in all 31. KTK lowest Easy pool drops from 7 to 2 with current gate; Easy >=50% then zero in some windows. HOB/FRA/TMT also have zero Easy pools in some windows at >=50% with current gate. This supports removing/replacing the *model-shape* constraints while retaining structural >=4, as a candidate for Part 2—not a release decision. Do not confuse a high expected score with interestingness.

## Run mix and floor sensitivity
Development proxy, not served inventory. Four predeclared mix families/controls, 1,000 runs per format/mix/gate, uniform legal arrangements and distinct source drafts. 124,000/124,000 complete without shape gate; 122,966/124,000 with shape gate (all 1,034 shortfalls in selectable-only PIO). Among eligible 28 formats both variants complete all sampled runs without Easy findability qualifier; exact checks separately expose qualified Easy shortages. Simulated expected run means out of 800 (P5–P95):
| Scope/gate | Current exact 1/5/2 | 2/4/2 | 1/3/4 |
|---|---:|---:|---:|
| Regular structural | 667.8 (653.2–682.1) | 678.3 (664.0–692.5) | 649.0 (634.5–662.9) |
| Regular current gate | 661.3 (647.7–675.0) | 670.8 (657.7–683.8) | 644.0 (630.4–657.2) |
| Cube structural | 639.1 (625.5–653.1) | 649.3 (634.9–664.1) | 622.3 (608.2–635.6) |
| Cube current gate | 635.4 (623.5–648.3) | 644.6 (632.6–657.1) | see aggregate report |

Map B floor failures 20/25/30/35: Strict 4.08/5.97/8.06/10.19%; Legacy 4.57/6.59/8.71/10.97%; Cube 4.83/6.97/9.39/11.60%. All Map B floor-only exact patterns feasible at all four floors. Incremental floor-35 loss among floor-20 survivors regular 6.46%, Cube 7.12%. The preferred floor candidate remains findability, not Map B implied grade.

## Reproduce
Runner `scripts/pool_aware_v7_joint_serving_frozen_part1.py` executed locally; exact committed blob 4f28b9574f51682fff1c43484c2ebec603943e0f. Synthetic rounding and distinct-source matching checks passed. Create two-column digest file from pinned manifest:
```sh
python -c 'import json; d=json.load(open("research/V7-JOINT-SERVING-FROZEN-SNAPSHOT.json")); print("\n".join(f"{k} {v["sha256"]}" for k,v in {**d["formats"],"pooled-final":d["pooled"]}.items()))' > /tmp/serving-digests.txt
python scripts/pool_aware_v7_joint_serving_frozen_part1.py --root /path/to/private/downloads --digests /tmp/serving-digests.txt --output /path/to/private/part1.json
```
Download format ZIPs as joint-r3-<format>.zip and full pooled ZIP as joint-r3-pooled-final.zip. Optional --tau-json '{"regular":..., "powered-cube":...}' applies owner-supplied tau and checks exact severe-tail parity. Full local aggregate JSON/Markdown contain every format, pick, band, gate, floor, pattern and slot shortfall; not raw row identifiers. No release authorization, no production/validation/assessment access. Part 2 only from read-only production shadow of the authorized single final validation read. Live curation, actual clear-Easy gates, repeat windows and player behavior are not modeled here.
