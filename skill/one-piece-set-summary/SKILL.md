---
name: one-piece-set-summary
description: Gathers all card analyses of a One Piece set scan and turns them into one easy-to-read PDF with card pictures, sorted into Worth buying, Needs exploration and Not worth buying, and split by strategy (raw flip, buy raw and grade, grade then hold, buy graded and hold, buy graded and flip). Use this whenever the user wants the summary, overview, PDF, conclusion or result of a scanned One Piece set, asks "which cards of OP-06 should I buy" after an analysis, or wants the analysis files put together, sorted or categorised. Not for a report on a single card (one-piece-card-report).
---

# Summary PDF of a set scan

The last step of a set scan. The cards must be analysed first.

## 1. Check that the scan is complete

Call `set_scan_status` with the set. Look at:

- `notPricedYet`: these cards would be missing from the PDF. Run `analyze_set` for them first (free).
- `lookups.needed`: cards that still have no sold prices. If the user has not decided on the credits yet, ask
  now, with the cost from the status. If they said no, go on: these cards show up in Needs exploration.
- `pricedBeforeToday`: prices from an earlier day. Offer to refresh them if they are more than a few days old.
  Refreshing the sold prices costs credits again.

If the set was never scanned, follow `one-piece-workflow` from the start.

## 2. Make the PDF

Call `make_set_summary` with the set. If the tool is not loaded, run the command instead:

- inside the calculator's own folder (it has `calc.js` and `scan.js`): `node scan.js summary OP-06`
- elsewhere, from this skill's folder: `node scripts/scan.js summary OP-06`

It writes `scans/OP-06/OP-06 summary <date>.pdf`, and a full report page for each card in the first two
categories in `scans/OP-06/reports/`. The PDF links to those pages, so the links work only on this computer.

Do not build your own PDF and do not change categories. The calculator sorted the cards, and the PDF shows
its result with the reasons.

## 3. Hand it over

Give the user the PDF in whatever way this session shows files. Then a short summary in chat:

1. the three counts
2. the cards in Worth buying: strategy and "up to" price, and today's cheapest copy (`cheapestRawToday`) when it
   is higher. "Worth buying" holds only at the "up to" price or less, so say plainly when nothing can be bought at
   a fitting price today
3. two or three cards in Needs exploration that look most promising, and what has to be checked for each
4. how many cards have real sold prices, and how many credits were used

Then stop. The rest is in the PDF. Mention once that these are calculations on public prices, not financial advice.
