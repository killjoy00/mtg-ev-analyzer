# Part 1 — official Map B and upper findability caps (development proxy)

Owner instruction 2026-11-29: use official tau, keep the 12% provisional lower findability floor, compare four-card-only structural gate and upper findability caps 85/90/95%, retain arm parameter. Part 2 waits for the read-only shadow from the final validation read.

**Development proxy, not served inventory or player outcomes.** All 31 round-3 format artifacts plus the complete pooled artifact from [pinned snapshot](V7-JOINT-SERVING-FROZEN-SNAPSHOT.json) verified by SHA256, development provenance, strong counts and raw/pooled tempered loss parity. J2-s1; official exponents read from pooled artifact by evidence class. 249,562 strong rows. Map B official regular tau 1.7165154447535367 (includes selectable-only), Cube 1.7369172537280302; exact v6 tail parity 15,306/245,442 and 287/4,120. No refit. Prior provisional report superseded. Cutpoints recomputed on active windows and 12%+four-card survivors in the standard 27 regular formats and separately Cube; fixed across cap scenarios. Regular 78.859979/90.637741; Cube 75.651267/85.922467. HBG/PIO/SIR separately reported.

## Active-window gate comparison
Development proxy, not served inventory. Total removal denominator all active rows; additional removal denominator 12%+four-card survivors; E/M/H mix among survivors. Cap is inclusive (findability <= threshold).
| Scope | Gate | Removed overall | Extra removed | E/M/H mix |
|---|---|---:|---:|---|
| Regular | Existing shape | 49.76% | 42.20% | 6.35/54.31/39.34 |
| Regular | Four-card only | 13.08% | 0% | 25/50/25 |
| Regular | Upper 85 | 35.13% | 25.36% | 6.03/60.47/33.50 |
| Regular | Upper 90 | 29.35% | 18.71% | 7.73/61.51/30.76 |
| Regular | Upper 95 | 22.52% | 10.86% | 15.87/56.09/28.04 |
| Cube | Existing shape | 40.84% | 29.63% | 12.51/54.72/32.77 |
| Cube | Four-card only | 15.93% | 0% | 25.01/49.98/25.01 |
| Cube | Upper 85 | 26.03% | 12.02% | 14.77/56.81/28.42 |
| Cube | Upper 90 | 22.30% | 7.58% | 18.86/54.08/27.06 |
| Cube | Upper 95 | 18.48% | 3.03% | 22.66/51.54/25.79 |

Regular Easy retained relative to structural only: 18.01%/25.15%/56.57% at 85/90/95, respectively. Cube 51.95%/69.70%/87.88%. Upper caps remove no-brainers as defined by modeled findability, not validated human interest. Cap 85 reproduces the existing shape gate's severe Easy scarcity. All 31 formats have all score-band-only patterns feasible at all tested caps; 496,000/496,000 runs complete across four alternatives to shape gate, 123,031/124,000 under existing gate (PIO). Simulated expected regular exact 1/5/2 means (structural/85/90/95) 667.40/662.80/664.81/665.41; Cube 639.00/636.80/636.90/637.90. With Easy >=50% findability, 85 loses exact patterns in 17/31 formats, 90 in HBG and KTK, 95 none. At Easy >=60%, 85 loses all exact patterns in 30/31 formats, 90 loses patterns in HBG/KTK, 95 none. KTK minimum early Easy rows with Easy >=50%: 2/0/0/1 under structural/85/90/95. Exact feasibility is not variety or repeat-window readiness. Recommend structural-only as primary candidate and 95 as upper-cap sensitivity in Part 2; don't freeze thresholds.

## Floor and difficulty
Development proxy, not served inventory. Map B implied floors 20/25/30/35 failures over all rows: Strict 4.14/6.06/8.15/10.28%; Legacy 4.63/6.67/8.79/11.06%; Cube 4.83/6.97/9.39/11.60%. 12% findability removes 9.22% standard regular / 11.76% Cube among v6 floor-20 survivors. No change to provisional floor. Findability vs expected score Spearman Strict .506, Legacy .502, Cube .362. Run scores are modeled expectations, not players' actual results. Full aggregate report provided privately to owner with all format/pick/band counts, rates, exact source-draft supply, simulated run distributions and slot failures; no raw identifiers.

## Reproduce
[Runner](../scripts/pool_aware_v7_joint_serving_official_part1.py) exact local executed blob 6be27898121ede55c2647713e54ae4c31c39cc8c. Requires complete 31-format development artifacts and matching official pooled artifact; no validation access. The arm and tau are mandatory parameters; temperatures read from that arm in official aggregate. Fails on mismatched tail counts. For a future development round, provide that round's new verified digests, full pooled artifact, source run IDs, recipe arm and official tau, with same file naming convention. No hardcoded recipe.
```sh
python -c 'import json; d=json.load(open("research/V7-JOINT-SERVING-FROZEN-SNAPSHOT.json")); [print(k,v["sha256"]) for k,v in {**d["formats"],"pooled-final":d["pooled"]}.items()]' > /tmp/serving-digests.txt
python scripts/pool_aware_v7_joint_serving_official_part1.py --root /path/to/private/downloads --digests /tmp/serving-digests.txt --arm J2-s1 --tau-regular 1.7165154447535367 --tau-cube 1.7369172537280302 --source-runs 46284666821 46310120996 46316888773 --output /path/to/private/part1.json
```
No production, validation or assessment reads, policy edits, threshold freeze or PR. Part 2 waits for the final authorized shadow.
