# Elite filtered Practice — initial inventory audit (#1992)

Partial audit, December 6, 2026 UTC. Read-only SELECT queries against an isolated current production copy, not production itself. Serving inventory snapshot 144 was current in the copy (active revision matches snapshot revision). Difficulty: `gameplay-risk-v1`. All figures are aggregate corpus counts; no player-response data or identifiers were queried. This does not establish readiness for filtered Practice.

## Serving inventory

904,361 eligible picks, 109,241 distinct source drafts across 28 environments. 892,654 regular-format picks and 11,707 Powered Cube picks. TRK has no eligible picks in this snapshot; this does not establish whether staging data exists. The current inventory has P1P1–P1P10 for regular sets and P1P1–P1P11 for Cube (subject to actual coverage). Define Early 1–3, Middle 4–6, Late 7–10 regular / 7–11 Cube; no Pack 2.

Counts below are picks / distinct source drafts. Distinct counts across bands or positions are not additive. Zero denotes no matching rows in this snapshot, not unknown metadata.

| Set | All picks / drafts | Easy | Medium | Hard |
|---|---:|---:|---:|---:|
| all | 904,361 / 109,241 | 135,594 / 77,050 | 587,828 / 109,127 | 180,939 / 91,067 |
| blb | 33,690 / 4,025 | 5,053 / 2,816 | 21,899 / 4,023 | 6,738 / 3,373 |
| bro | 17,897 / 2,190 | 2,684 / 1,585 | 11,634 / 2,190 | 3,579 / 1,823 |
| dft | 36,659 / 4,360 | 5,498 / 3,112 | 23,830 / 4,355 | 7,331 / 3,656 |
| dmu | 53,412 / 6,567 | 8,011 / 4,691 | 34,719 / 6,558 | 10,682 / 5,433 |
| dsk | 40,249 / 4,777 | 6,036 / 3,413 | 26,164 / 4,771 | 8,049 / 4,010 |
| ecl | 21,864 / 2,872 | 3,235 / 1,813 | 14,232 / 2,869 | 4,397 / 2,327 |
| eoe | 28,780 / 3,404 | 4,317 / 2,418 | 18,707 / 3,404 | 5,756 / 2,854 |
| fdn | 29,624 / 3,508 | 4,443 / 2,487 | 19,257 / 3,504 | 5,924 / 2,962 |
| fin | 46,649 / 5,616 | 6,997 / 3,945 | 30,323 / 5,607 | 9,329 / 4,649 |
| fra | 9,728 / 1,171 | 1,459 / 838 | 6,324 / 1,170 | 1,945 / 983 |
| hob | 13,257 / 1,603 | 1,988 / 1,114 | 8,618 / 1,602 | 2,651 / 1,316 |
| ktk | 6,172 / 751 | 944 / 521 | 3,978 / 751 | 1,250 / 629 |
| lci | 44,116 / 5,390 | 6,617 / 3,822 | 28,676 / 5,384 | 8,823 / 4,475 |
| ltr | 53,007 / 6,307 | 7,951 / 4,445 | 34,455 / 6,305 | 10,601 / 5,269 |
| mh3 | 37,257 / 4,487 | 5,531 / 3,077 | 24,231 / 4,483 | 7,495 / 3,760 |
| mkm | 45,465 / 5,530 | 6,819 / 3,878 | 29,553 / 5,523 | 9,093 / 4,594 |
| mom | 54,486 / 6,514 | 8,172 / 4,659 | 35,417 / 6,507 | 10,897 / 5,442 |
| msh | 20,592 / 2,428 | 3,088 / 1,744 | 13,386 / 2,427 | 4,118 / 2,036 |
| neo | 40,268 / 4,900 | 6,040 / 3,556 | 26,175 / 4,890 | 8,053 / 4,086 |
| one | 24,226 / 2,889 | 3,633 / 2,048 | 15,748 / 2,886 | 4,845 / 2,431 |
| otj | 46,152 / 5,575 | 6,922 / 3,932 | 30,000 / 5,571 | 9,230 / 4,632 |
| powered-cube | 11,707 / 1,463 | 1,756 / 947 | 7,610 / 1,461 | 2,341 / 1,199 |
| snc | 47,020 / 5,528 | 7,053 / 3,966 | 30,563 / 5,513 | 9,404 / 4,628 |
| sos | 32,227 / 3,782 | 4,834 / 2,705 | 20,948 / 3,782 | 6,445 / 3,209 |
| tdm | 25,149 / 2,998 | 3,772 / 2,143 | 16,348 / 2,995 | 5,029 / 2,525 |
| tla | 29,636 / 3,880 | 4,470 / 2,601 | 19,233 / 3,876 | 5,933 / 3,176 |
| tmt | 7,084 / 948 | 1,073 / 629 | 4,607 / 948 | 1,404 / 761 |
| woe | 47,988 / 5,778 | 7,198 / 4,145 | 31,193 / 5,772 | 9,597 / 4,829 |

## Pick-position coverage

| Set | P1P1 | P1P2 | P1P3 | P1P4 | P1P5 | P1P6 | P1P7 | P1P8 | P1P9 | P1P10 | P1P11 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| all | 88,805 / 88,805 | 93,660 / 93,660 | 92,966 / 92,966 | 93,649 / 93,649 | 93,816 / 93,816 | 94,162 / 94,162 | 95,106 / 95,106 | 95,654 / 95,654 | 77,171 / 77,171 | 78,252 / 78,252 | 1,120 / 1,120 |
| blb | 3,594 / 3,594 | 3,411 / 3,411 | 3,411 / 3,411 | 3,465 / 3,465 | 3,494 / 3,494 | 3,514 / 3,514 | 3,521 / 3,521 | 3,589 / 3,589 | 2,835 / 2,835 | 2,856 / 2,856 | 0 / 0 |
| bro | 1,954 / 1,954 | 1,854 / 1,854 | 1,819 / 1,819 | 1,857 / 1,857 | 1,839 / 1,839 | 1,823 / 1,823 | 1,853 / 1,853 | 1,896 / 1,896 | 1,501 / 1,501 | 1,501 / 1,501 | 0 / 0 |
| dft | 3,888 / 3,888 | 3,787 / 3,787 | 3,725 / 3,725 | 3,769 / 3,769 | 3,766 / 3,766 | 3,742 / 3,742 | 3,792 / 3,792 | 3,821 / 3,821 | 3,158 / 3,158 | 3,211 / 3,211 | 0 / 0 |
| dmu | 5,869 / 5,869 | 5,528 / 5,528 | 5,470 / 5,470 | 5,512 / 5,512 | 5,547 / 5,547 | 5,593 / 5,593 | 5,643 / 5,643 | 5,738 / 5,738 | 4,208 / 4,208 | 4,304 / 4,304 | 0 / 0 |
| dsk | 4,291 / 4,291 | 4,159 / 4,159 | 4,140 / 4,140 | 4,138 / 4,138 | 4,132 / 4,132 | 4,156 / 4,156 | 4,178 / 4,178 | 4,177 / 4,177 | 3,402 / 3,402 | 3,476 / 3,476 | 0 / 0 |
| ecl | 0 / 0 | 2,503 / 2,503 | 2,495 / 2,495 | 2,439 / 2,439 | 2,491 / 2,491 | 2,479 / 2,479 | 2,524 / 2,524 | 2,556 / 2,556 | 2,162 / 2,162 | 2,215 / 2,215 | 0 / 0 |
| eoe | 2,991 / 2,991 | 2,940 / 2,940 | 2,902 / 2,902 | 2,903 / 2,903 | 2,966 / 2,966 | 3,002 / 3,002 | 3,044 / 3,044 | 3,041 / 3,041 | 2,469 / 2,469 | 2,522 / 2,522 | 0 / 0 |
| fdn | 3,085 / 3,085 | 3,032 / 3,032 | 3,061 / 3,061 | 3,062 / 3,062 | 3,050 / 3,050 | 3,052 / 3,052 | 3,063 / 3,063 | 3,122 / 3,122 | 2,533 / 2,533 | 2,564 / 2,564 | 0 / 0 |
| fin | 4,921 / 4,921 | 4,815 / 4,815 | 4,780 / 4,780 | 4,783 / 4,783 | 4,803 / 4,803 | 4,871 / 4,871 | 4,905 / 4,905 | 4,962 / 4,962 | 3,873 / 3,873 | 3,936 / 3,936 | 0 / 0 |
| fra | 1,026 / 1,026 | 981 / 981 | 1,007 / 1,007 | 1,002 / 1,002 | 993 / 993 | 1,027 / 1,027 | 910 / 910 | 915 / 915 | 933 / 933 | 934 / 934 | 0 / 0 |
| hob | 1,436 / 1,436 | 1,378 / 1,378 | 1,379 / 1,379 | 1,398 / 1,398 | 1,416 / 1,416 | 1,420 / 1,420 | 1,407 / 1,407 | 1,421 / 1,421 | 997 / 997 | 1,005 / 1,005 | 0 / 0 |
| ktk | 657 / 657 | 649 / 649 | 645 / 645 | 657 / 657 | 645 / 645 | 677 / 677 | 671 / 671 | 680 / 680 | 442 / 442 | 449 / 449 | 0 / 0 |
| lci | 4,860 / 4,860 | 4,618 / 4,618 | 4,556 / 4,556 | 4,623 / 4,623 | 4,630 / 4,630 | 4,592 / 4,592 | 4,649 / 4,649 | 4,629 / 4,629 | 3,463 / 3,463 | 3,496 / 3,496 | 0 / 0 |
| ltr | 5,581 / 5,581 | 5,465 / 5,465 | 5,506 / 5,506 | 5,465 / 5,465 | 5,435 / 5,435 | 5,425 / 5,425 | 5,479 / 5,479 | 5,546 / 5,546 | 4,546 / 4,546 | 4,559 / 4,559 | 0 / 0 |
| mh3 | 3,804 / 3,804 | 3,759 / 3,759 | 3,724 / 3,724 | 3,798 / 3,798 | 3,823 / 3,823 | 3,895 / 3,895 | 3,933 / 3,933 | 3,987 / 3,987 | 3,231 / 3,231 | 3,303 / 3,303 | 0 / 0 |
| mkm | 4,936 / 4,936 | 4,720 / 4,720 | 4,687 / 4,687 | 4,742 / 4,742 | 4,767 / 4,767 | 4,774 / 4,774 | 4,808 / 4,808 | 4,864 / 4,864 | 3,613 / 3,613 | 3,554 / 3,554 | 0 / 0 |
| mom | 5,922 / 5,922 | 5,573 / 5,573 | 5,478 / 5,478 | 5,523 / 5,523 | 5,520 / 5,520 | 5,530 / 5,530 | 5,584 / 5,584 | 5,627 / 5,627 | 4,807 / 4,807 | 4,922 / 4,922 | 0 / 0 |
| msh | 2,156 / 2,156 | 2,137 / 2,137 | 2,058 / 2,058 | 2,084 / 2,084 | 2,091 / 2,091 | 2,094 / 2,094 | 2,118 / 2,118 | 2,129 / 2,129 | 1,835 / 1,835 | 1,890 / 1,890 | 0 / 0 |
| neo | 4,351 / 4,351 | 4,169 / 4,169 | 4,162 / 4,162 | 4,149 / 4,149 | 4,176 / 4,176 | 4,162 / 4,162 | 4,245 / 4,245 | 4,236 / 4,236 | 3,312 / 3,312 | 3,306 / 3,306 | 0 / 0 |
| one | 2,593 / 2,593 | 2,529 / 2,529 | 2,476 / 2,476 | 2,500 / 2,500 | 2,496 / 2,496 | 2,465 / 2,465 | 2,520 / 2,520 | 2,531 / 2,531 | 2,054 / 2,054 | 2,062 / 2,062 | 0 / 0 |
| otj | 4,883 / 4,883 | 4,748 / 4,748 | 4,751 / 4,751 | 4,786 / 4,786 | 4,800 / 4,800 | 4,828 / 4,828 | 4,894 / 4,894 | 4,885 / 4,885 | 3,734 / 3,734 | 3,843 / 3,843 | 0 / 0 |
| powered-cube | 0 / 0 | 1,193 / 1,193 | 1,210 / 1,210 | 1,233 / 1,233 | 1,225 / 1,225 | 1,227 / 1,227 | 1,236 / 1,236 | 1,061 / 1,061 | 1,090 / 1,090 | 1,112 / 1,112 | 1,120 / 1,120 |
| snc | 4,933 / 4,933 | 4,737 / 4,737 | 4,744 / 4,744 | 4,753 / 4,753 | 4,718 / 4,718 | 4,764 / 4,764 | 4,832 / 4,832 | 4,854 / 4,854 | 4,286 / 4,286 | 4,399 / 4,399 | 0 / 0 |
| sos | 3,338 / 3,338 | 3,250 / 3,250 | 3,188 / 3,188 | 3,276 / 3,276 | 3,258 / 3,258 | 3,320 / 3,320 | 3,370 / 3,370 | 3,375 / 3,375 | 2,932 / 2,932 | 2,920 / 2,920 | 0 / 0 |
| tdm | 2,628 / 2,628 | 2,556 / 2,556 | 2,522 / 2,522 | 2,593 / 2,593 | 2,587 / 2,587 | 2,586 / 2,586 | 2,664 / 2,664 | 2,662 / 2,662 | 2,150 / 2,150 | 2,201 / 2,201 | 0 / 0 |
| tla | 0 / 0 | 3,370 / 3,370 | 3,315 / 3,315 | 3,351 / 3,351 | 3,365 / 3,365 | 3,337 / 3,337 | 3,386 / 3,386 | 3,425 / 3,425 | 3,018 / 3,018 | 3,069 / 3,069 | 0 / 0 |
| tmt | 0 / 0 | 816 / 816 | 811 / 811 | 807 / 807 | 821 / 821 | 833 / 833 | 858 / 858 | 852 / 852 | 636 / 636 | 650 / 650 | 0 / 0 |
| woe | 5,108 / 5,108 | 4,983 / 4,983 | 4,944 / 4,944 | 4,981 / 4,981 | 4,962 / 4,962 | 4,974 / 4,974 | 5,019 / 5,019 | 5,073 / 5,073 | 3,951 / 3,951 | 3,993 / 3,993 | 0 / 0 |

## Record metadata finding

| Payload source event | Model source event | Wins | Losses | Picks | Distinct drafts |
|---|---|---:|---|---:|---:|
| TradDraft | PremierDraft | 3 | 0 | 153,183 | 22,207 |
| Unknown | Unknown | 7 | Unknown | 751,178 | 87,034 |

No seven-win serving rows had a valid loss count. Do not infer a 7–0 record from a missing loss count or use model source event as the source draft format. Investigate authoritative source archives and component manifests; defer Premier record options until validated and backfilled. The payload finding is not a claim that records are absent from upstream archives.

## Reproduction

On an owner-authorized isolated copy, first verify that the requested snapshot revision matches the singleton current serving revision. Substitute that snapshot ID below.

```sql
SELECT CASE WHEN GROUPING(i.set_id)=1 THEN 'all' ELSE i.set_id END AS set_id, CASE WHEN GROUPING(i.band)=1 THEN 'all' ELSE i.band END AS band, CASE WHEN GROUPING(i.pick_number)=1 THEN NULL ELSE i.pick_number END AS pick_number,count(*)::int AS picks,count(DISTINCT i.source_draft_hash)::int AS drafts FROM draft_run_serving_inventory i WHERE i.snapshot_id=144 GROUP BY GROUPING SETS ((),(i.set_id),(i.band),(i.pick_number),(i.set_id,i.band),(i.set_id,i.pick_number)) ORDER BY set_id,band,pick_number NULLS FIRST;
```

```sql
SELECT coalesce(p.payload->>'source_event_type','unknown') AS event_type,
       coalesce(p.payload->>'model_source_event','unknown') AS model_event,
       coalesce(p.payload->>'event_match_wins','unknown') AS wins,
       coalesce(p.payload->>'event_match_losses','unknown') AS losses,
       count(*)::int AS picks,count(DISTINCT i.source_draft_hash)::int AS drafts
FROM draft_run_serving_inventory i
JOIN draft_run_verified_puzzles p USING(puzzle_id)
WHERE i.snapshot_id=144
GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
```

## Remaining audit

Full metadata completeness and pack duplicate/basic coverage, rarity and combined-filter distinct-source counts, upstream event/record provenance, deck/strength-table coverage, TRK staging status, and final filter definitions remain pending. Production-sized isolated performance measurements and integration tests are not yet complete.
