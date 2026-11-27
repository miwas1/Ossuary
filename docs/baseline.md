# Exhume: human baseline (template)

Time yourself building one landed-cost comparison by hand, then compare Exhume's result for the same quotes. The release bar for the held-out set is "at or above this baseline" (EVAL-05), so measure honestly and do it before you look at Exhume's answer.

## How to run it

1. Pick 5 comparisons from `apps/exhume/fixtures/held-out/` (3 or 4 quotes each). Do not open the `gold.json` files.
2. For each, open the quotes and build the comparison in a spreadsheet: goods per line in naira, freight, insurance, duty (use the workspace duty table in Settings), local charges, total, and a ranking. Convert units and currencies yourself.
3. Start a timer when you open the first quote and stop it when you have a final ranking.
4. Afterwards, check your work against `gold.json` and count the errors.

## Record

| Comparison | Quotes | Minutes taken | Ranking correct? | Totals within ₦1 (of n) | Charges you missed or guessed | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| held-out-001 | | | | | | |
| held-out-002 | | | | | | |
| held-out-003 | | | | | | |
| held-out-004 | | | | | | |
| held-out-005 | | | | | | |

## Summary

- Mean minutes per comparison (by hand):
- Share of comparisons with the right ranking (by hand):
- Share of supplier totals within ₦1 (by hand):
- Critical errors (a wrong ranking, or a missed charge treated as zero):

Exhume's held-out run (same comparisons) goes beside it: pass rate, mean seconds, cost per comparison. Put both in the Kiro write-up.
