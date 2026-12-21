---
name: one-piece-set-filter
description: Cleans up a One Piece TCG set - gets every card of a set such as OP-06, EB-01 or PRB-01, drops the common and filler cards, and keeps only the rarer versions that can make sense to buy (alternate art, SP, manga, Treasure Rare, gold, and pricey Secret or Super Rares). Use this whenever the user names a One Piece set and wants it filtered, cleaned up, narrowed down or "only the good cards", asks which cards of a set matter or are rare, or when a set scan starts. Not for judging one card (one-piece-card-report), sealed boxes, or deck building.
---

# Clean up a One Piece set

Step 1 of a set scan: from about 150 cards to about 30. It is free and uses no SoldComps credits.

## Run it

Call the tool `filter_set` with `set`, e.g. `"OP-06"`. If the tool is not loaded, run the command instead:

- inside the calculator's own folder (it has `calc.js` and `scan.js`): `node scan.js filter OP-06`
- elsewhere, from this skill's folder: `node scripts/scan.js filter OP-06`

It saves `scans/OP-06/candidates.json` with every kept card, and every dropped card with the reason.

## The rule

| Card | Kept? |
|---|---|
| Alternate or special art, SP, manga rare, Treasure Rare (TR), gold or silver, Golden DON | always |
| Secret Rare (SEC) and Super Rare (SR), normal art | only if the raw card is worth €15 or more |
| Common, Uncommon, Rare, Leader, normal art | dropped |

Why: what is scarce is the version, not the letter on the card. An alternate art of a Rare can be worth more
than a normal Secret Rare. €15 is where the plan's raw flips start: below that, fees and postage eat the profit.

The user can change the floor for one run with `minRaw`. Do not add or remove single cards yourself: if the
user wants a dropped card judged anyway, use `one-piece-card-report` for it.

A set also contains cards with codes of older sets, for example an SP of `OP03-008` inside OP-06. That is
right: these are reprints in a new version, and they are often the most valuable ones.

## Tell the user

Keep it short:

1. how many of how many cards are left, and what was dropped by rarity
2. the kept cards by version, dearest first. The prices here are rough (TCGplayer in USD at the day's rate) and
   only serve to filter, so call them rough
3. what comes next: research and prices for these cards

If the user asked only for the clean list, stop there and offer to go on. If they asked for a scan, continue with
the steps in `one-piece-workflow`.

If the card list cannot be loaded, say so. Do not write a list from memory: a wrong or missing version
would go through the whole scan unnoticed.
