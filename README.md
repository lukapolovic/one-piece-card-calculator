# One Piece card calculator

Is a One Piece card worth buying, grading or holding? This uses the rules of the plan
"Trade raw cards, hold graded ones" (20 December 2026). All money is in EUR, before tax.

It comes in three forms, all with the same formulas (`calc.js`) and settings:

- **Web app**: open it in your browser.
- **REST API**: JSON answers for scripts and AI tools, under `/api`.
- **MCP server**: lets AI assistants such as Claude call the checks as tools.

The checks need recent **sold** prices from eBay.de and the Cardmarket trend price. With a free
[SoldComps](https://www.soldcomps.io) key it looks up the eBay sold prices of graded cards itself; see
[Sold prices from eBay](#sold-prices-from-ebay). Claude can also go through a whole set and sum it up in a PDF; see
[Scan a whole set](#scan-a-whole-set).

## Requirements

[Node.js](https://nodejs.org) 18 or newer, on macOS, Windows or Linux. There is nothing else to install:
no `npm install` is needed.

## Get it

```bash
git clone https://github.com/lukapolovic/one-piece-card-calculator.git
```

```bash
cd one-piece-card-calculator
```

Or download the ZIP from GitHub and unpack it anywhere.

## Start it

Double-click the start file in the folder:

- macOS: **Start calculator.command**
- Windows: **Start calculator.bat**

Or run this in a terminal in the folder, on any system:

```bash
npm start
```

The app opens at http://127.0.0.1:8787. Press Ctrl+C in the terminal to stop it.
Use `npm run serve` to start without opening the browser. To use another port, set the `PORT`
environment variable, e.g. `PORT=8788 npm run serve` on macOS or Linux.

The server only answers on your own computer (127.0.0.1).

## Sold prices from eBay

eBay shows sold prices only after you sign in, and it does not allow automated reading.
[SoldComps.io](https://www.soldcomps.io) collects them and has a free plan, so the calculator can fill them in.

1. Make a free account on soldcomps.io and copy your API key.
2. Open the file `.env` in the calculator folder (make it from `.env.example` if it is not there) and paste the
   key after `SOLDCOMPS_API_KEY=`. On a Mac the file is hidden in Finder: press Cmd+Shift+. to show it, or run
   `open -e .env` in the folder. Git ignores `.env`, so the key never goes to GitHub.
3. Start the calculator. On **Buy a slab** and **Grade it?**, type the card code in Card (e.g. `OP06-118 Zoro`),
   choose the version, and press **Fill in from eBay sold**.

It fills in the last five sales in EUR and the sales in the last 30 days, and lists every listing it used or left
out, with the reason. Cards are matched by the listing title, so look over the list. The AI tools get the same
lookup as `find_sold_prices`.

**Promos.** One code can have several promo printings at very different prices: OP01-013 is a 1st Anniversary card, a
Gift Collection card and a 25th Anniversary card. The AI tools and the REST API take a `printing` for that:

| `version` | `printing` | Used |
|---|---|---|
| `promo` | `1st Anniversary`, `Gift Collection 2023`, `Event Pack Vol. 2`, `Championship 2023`, `Winner` | Only titles that say it. "1st Anniv." and "CS 2023" count too |
| `promo` | left out | Every promo of the code, with a warning that lists the printings it saw |
| `sp` | a later set, e.g. `OP17` for EB04-007 | SP cards from that set, and SP titles that name no set |

Keep it short, because a title must have every word of it, apart from words like "set", "promo" and "card". Asking again
with another printing within 12 hours is free. The app has no field for it yet, so there a promo lookup can be mixed.

| Good to know | |
|---|---|
| Cost | SoldComps gives 2,000 free credits a month. A lookup costs 20 plus 1 per sale it returns, at most 120 |
| Repeats | The same card again within 12 hours is answered from `cache/` and costs nothing |
| Site | eBay.de in EUR, which also lists many sellers from abroad. Sales on other eBay sites can be missing |
| Cut-off | SoldComps can stop at 20 to 25 sales on eBay.com, which is only a few days for a busy code. The answer then warns, gives the oldest sale it got (`oldestSale`) and marks the 30-day count as a minimum (`sales30IsMinimum`). Leaving out common printings with `exclude` brings up older sales, for a new lookup's credits |
| Key | Only sent to SoldComps. `GET /api/sold/status` says whether it works and how many credits are left |
| Phone copy | The copy on claude.ai cannot do lookups: type the prices there |

## Scan a whole set

Ask Claude, for example: *"Scan OP-06"*. It goes from every card in the set to one PDF with card pictures, sorted into
**Worth buying**, **Needs exploration** and **Not worth buying**.

| Step | What happens | Command | Credits |
|---|---|---|---|
| 1. Filter | Keeps every alternate art, SP, manga, Treasure Rare, gold and Golden DON, and normal Secret or Super Rares worth €15 or more raw. OP-06 goes from 151 cards to 32 | `node scan.js filter OP-06` | free |
| 2. Research | Claude looks up the release date, reprints and popular characters, once for the set | `node scan.js research OP-06 research.json` | free |
| 3. Free prices | Cardmarket prices and a PSA 10 index for every kept card | `node scan.js analyze OP-06` | free |
| 4. Your OK | Claude says how many cards need sold prices and what that costs, and waits for your answer | `node scan.js status OP-06` | free |
| 5. Sold prices | eBay sold prices for those cards | `node scan.js analyze OP-06 --lookups needed` | about 50 a card, at most 80 |
| 6. PDF | A full report page for the first two categories, and the PDF with every card | `node scan.js summary OP-06` | free |

Each card is checked against five strategies: raw flip, buy raw and grade, buy raw, grade, then hold, buy graded and hold, and
buy graded and flip. It is listed under the best one, with the most worth paying ("up to"). A card can be worth buying at that
price while today's cheapest copy costs more: the PDF shows both. A price without real sales behind it never
gives "Worth buying".

Everything is saved in `scans/OP-06/` after each card, so a scan can stop and go on later. Git ignores that folder. The links to the full reports
in the PDF work only on this computer.

Card lists and pictures come from the [OPTCG API](https://optcgapi.com) (English sets only), Cardmarket prices from
[TCGGraph](https://tcggraph.com). Both are free sites, so the calculator saves their answers and asks slowly.

## Use it with an AI

The setup script finds the paths on your computer itself. Run it from the folder:

| AI app | Command |
|---|---|
| Claude Code | `npm run setup:claude-code` |
| Claude Desktop | `npm run setup:claude-desktop`, then quit and reopen Claude Desktop |
| Any other MCP app | `npm run setup:mcp` shows the settings to paste in |

Claude Code gets the tools in all your projects. For Claude Desktop the script adds them to its
config file and keeps the old file as `.bak`. The AI app starts the MCP server itself, so you do not
need `npm start` for it.

Run the setup again if you move the folder or change your Node.js version, because it saves both paths.

### Claude skills

Four skills tell Claude how to work with the calculator. They also work without the MCP tools, because each one carries
its own copy of the formulas.

| Skill | What it is for |
|---|---|
| `one-piece-workflow` | The overview: the order of the steps, and which skill or tool to use when |
| `one-piece-set-filter` | Cleans up a set: drops the filler, keeps the rare versions |
| `one-piece-card-report` | Researches one card and writes its full report |
| `one-piece-set-summary` | Puts all analyses of a set into one PDF |

| Where | How |
|---|---|
| Claude Code | `npm run setup:skill`, then start a new session |
| Claude app (web, desktop, phone) | `npm run build:skill`, then upload each `.skill` file from `dist/` where you manage your skills |

Then ask, for example: *"Scan OP-06"* or *"Should I hold an OP05-119 Luffy alternate art PSA 10 for 115 EUR?"* For a single card
Claude looks up raw card prices, release dates, reprints and news itself. It gets the sold prices of graded cards with
`find_sold_prices`, or with the SoldComps connector in the Claude app (5 free lookups a day), and otherwise asks you to paste them.
Run the command again after changing the calculator, so the skills use the same rules. Set scans need internet access to the
sites above, so they work best in Claude Code on your computer.

### Example question for the tools

Ask, for example: *"Find the last five sold prices of OP05-119 Luffy PSA 10 on eBay.de and check whether 280 EUR is a good price to flip."*

Tools: `check_raw_card`, `check_slab_flip`, `check_slab_hold`, `check_grading`, `check_cards_batch` (up to 200 cards at once),
`make_card_report`, `find_sold_prices` (eBay sold prices through SoldComps) and `get_settings`. For a whole set:
`filter_set`, `save_set_research`, `analyze_set`, `set_scan_status` and `make_set_summary`.

### Other AIs and scripts

Start the server, then use the REST API below. `http://127.0.0.1:8787/openapi.json` describes it in the
OpenAPI format that many AI tools accept. The AI has to run on the same computer to reach it.

## REST API

| Method | Path | What it does |
|---|---|---|
| GET or POST | `/api/raw` | Buy a raw card to resell on Cardmarket? |
| GET or POST | `/api/slab` | Buy a slab to flip? |
| GET or POST | `/api/hold` | Buy a slab to hold, and what could it return? |
| GET or POST | `/api/grade` | Send a card to PSA? |
| POST | `/api/batch` | Up to 200 checks in one call |
| GET | `/api/sold` | eBay sold prices of one graded card: `?code=OP06-119&version=sa&grade=PSA 10`, for a promo with `&printing=1st Anniversary`. Uses SoldComps credits |
| GET | `/api/sold/status` | Whether a SoldComps key is set and how many credits are left. Free |
| POST | `/api/report` | Full report on one card: `{"check": "hold", "card": {...}}`. Add `"save": true` to keep it as a page |
| GET | `/api/reports` | The saved report pages |
| POST | `/api/sets/OP-06/filter`, `/research`, `/analyze`, `/summary` | The steps of a [set scan](#scan-a-whole-set). `analyze` with `{"lookups": "needed"}` uses SoldComps credits |
| GET | `/api/sets/OP-06/status` | Where a set scan stands, and what the lookups would cost. Free |
| GET, PATCH, PUT, DELETE | `/api/settings` | Read, change or reset the rules and fees |
| GET | `/api` | This list, as JSON |
| GET | `/openapi.json` | OpenAPI 3.1 description |

POST takes JSON. GET takes the same fields in the address. Separate several sales with `;`.

```bash
curl "http://127.0.0.1:8787/api/raw?trend=30&ask=22.50"
```

```bash
curl "http://127.0.0.1:8787/api/slab?sales=148;152;155;145;150&ask=115&ship=5&sales30=6"
```

```bash
curl -X POST http://127.0.0.1:8787/api/batch -H "Content-Type: application/json" -d '{"items":[{"type":"raw","name":"OP01-120 Shanks","trend":30,"ask":22.5},{"type":"grade","raw":30,"psa10":110}]}'
```

On Windows PowerShell, use `curl.exe` and put the JSON in a file: `curl.exe -X POST ... -d "@cards.json"`.

### Fields

| Check | Required | Optional |
|---|---|---|
| `raw` | `trend`, `ask` | `ship` (postage you pay), `fees` (payment and currency fees), `avg30` (Cardmarket 30-day average), `released`, `reprint`, `name` |
| `slab` | `sales` (sold prices, most recent first; first five used), `ask` | `ship`, `fees`, `outsideEU`, `sales30` (sales in 30 days), `listed` (for sale now), `released` (`2026-08`), `reprint` (`none`, `rumour`, `confirmed`), `name`, `grade` |
| `hold` | same as `slab` | `rarity` (see [Card versions](#card-versions)), `popular`, `psa9`, `years`, `saved`, `customRate` (% a year) |
| `grade` | `raw`, `psa10` | `psa9`, `chance10` (%), `cost`, `channel` (`auto`, `person`, `de`, `abroad`, `biz`), `sendDate`, `rawValue` (what it sells for raw today), `sales30`, `listed`, `reprint`, `name`; for Beckett `bgs95` and `bgs10` together, plus `bgsChance10`, `bgsBlack`, `bgsChanceBlack`, `bgsCost` |

Every check also takes `unconfirmed`. Set it to `true` when the price behind the check (`trend`, `sales` or `psa10`) is an
estimate, an index figure or has no dates. A good verdict then becomes `check_price`, and the answer says what the price
must really be.

Every check also takes `settings`, which overrides settings for that call only, e.g. `{"account": "business"}`.

### Answers

Every answer has `verdict`, `label` and a one-line `summary`, then the figures and `warnings`.

| Check | Verdicts |
|---|---|
| `raw`, `slab` | `buy`, `haggle` (within 10% of the most to pay), `pass` |
| `hold` | `hold`, `check` (some rules could not be checked), `skip` |
| `grade` | `send`, `borderline` (above break-even, below 20% profit), `dont_send` |

### Price and risk checks

These follow the [r/OnePieceTCGFinance beginner's guide](https://www.reddit.com/r/OnePieceTCGFinance/comments/1fpwzzw/a_beginners_guide_to_one_piece_tcg_finance/).
The guide gives no numbers, so the limits are starting points: change them in Settings.

| Check | What happens |
|---|---|
| A sale more than 30% above the middle sale | Left out of the average (needs 3 or more sales). Low sales stay in, with a warning |
| Price range and confidence | `high` needs five close sales and 5 or more sales in 30 days; `low` means few, slow or scattered sales |
| The newest two sales are 20% above or below the older ones | Warning: spike or falling price |
| Cardmarket trend 20% above the 30-day average | Warning, with the most to pay if the spike fades |
| More than 3 months of supply for sale | Warning |
| Set out for less than 2 months | Warning; for holding it fails a rule |
| Reprint | Confirmed: warning, and it fails a hold rule. Rumour: warning only |
| One card costs more than a month's trading pot | Warning |
| Grading | Downside, base and upside case (15% on prices, 15 points on the chance of a 10) |
| Selling raw today brings more than grading | Verdict becomes `dont_send` |

### Card versions

Used by the `hold` check. The pull rates are community estimates from the
[r/OnePieceTCGFinance rarity guide](https://www.reddit.com/r/OnePieceTCGFinance/comments/1fp510n/understanding_one_piece_tcg_rarity_system_pull/)
for English boxes (24 packs, 12 boxes to a case), not official odds.

| `rarity` | Version | Pull rate | Scarce enough to hold |
|---|---|---|---|
| `manga` | Manga rare | 1 in 2 to 4 cases | Yes |
| `gold` | Gold, silver or red special art | No reliable estimate | Yes |
| `tr` | Treasure Rare | 1 a case, sometimes rarer | Yes |
| `sp` | SP card | 1 to 2 a case | Yes |
| `don` | Golden DON!! | 2 a case, differs by product | Yes |
| `sa` | Alternate or special art | 2 a box | Yes, with a warning |
| `promo` | Promo | Depends on how it was given out | Look it up |
| `sec` | Secret Rare, normal art | 1 in 30 packs | No |
| `sr` | Super Rare or lower, normal art | 7 SR a box | No |
| `other` | Other | | No |

### PSA or Beckett

Give the sold prices of a BGS 9.5 and a BGS 10 Pristine, and the `grade` check compares PSA, Beckett and
selling raw. The verdict itself stays about PSA. Beckett's defaults are rough: a 22.95 EUR Base fee (the
level was paused for part of 2026, so check [Beckett Europe](https://beckett.com/eu)) and a 40% chance of a 10,
which is one collector's figure. Cards below a 9.5 are counted as a 9.5, so the result is on the kind side.

Bad input gives status 400 and `{"error": "..."}` saying what to fix.

## Reports

Every check has a **Make the full report** button. A report holds the conclusion, the evidence for and against
with its source, what is still open, when to sell, and a price chart for up to 3 years. Reports made in the web app
are saved in that browser, under **Reports**. Reports made by AI tools are saved as pages in the `reports` folder,
and the web app lists them when it runs on the same computer.

The chart shows what-ifs, not forecasts:

| Line | What happens |
|---|---|
| Optimistic | The index's +106% of the last 12 months happens once more, then the price stays flat |
| Positive | The price doubles in 3 years, about +26% a year. That is the plan's sell target |
| Flat | Nothing changes |
| Negative | The recent fall goes on: −7% per 90 days, about −25% a year |
| Break-even | The sale price that gives your money back after fees |

Raw and graded cards use the same lines, because the index does not show them apart.

## Settings

The web app's Settings tab, the API and the AI tools share the same settings when you run the app
from this folder. Changes are saved in `settings.json` next to the code; it holds only what differs
from the plan and is not committed to git. Delete it, or press "Reset to plan defaults", to go back.

```bash
curl -X PATCH http://127.0.0.1:8787/api/settings -H "Content-Type: application/json" -d '{"account":"business"}'
```

## Files

| File | What it is |
|---|---|
| `calc.js` | The formulas, used by everything else |
| `index.html` | The web app |
| `report.js` | Card reports: conclusion, evidence and chart |
| `api.js` | Input checks and answers for the API and the AI tools |
| `server.js` | Local web server and REST API |
| `mcp.js` | MCP server for AI assistants |
| `soldcomps.js` | Looks up eBay sold prices through SoldComps |
| `scan.js` | A whole set: filter, research, prices, verdicts and the summary PDF |
| `sets.js`, `tcggraph.js` | Card lists of a set, and Cardmarket prices of a card |
| `pdf.js`, `web.js` | Writes the PDF; shared web access with saved answers |
| `scans/` | Your set scans. Git ignores them |
| `.env.example` | Where the SoldComps key goes: copy it to `.env` |
| `.env`, `cache/` | Your SoldComps key and its saved answers. Both stay on your computer: git ignores them |
| `setup-mcp.js` | Connects the MCP server to Claude Code, Claude Desktop or another MCP app |
| `skill/` | The four Claude skills |
| `setup-skill.js` | Packs the skills for the Claude app and installs them for Claude Code |
| `Start calculator.command`, `Start calculator.bat` | Double-click start files for macOS and Windows |
| `test.js` | Checks the formulas against the plan's tables, the API and the MCP server: `npm test` |
| `test-scan.js`, `fixtures/` | Checks the set scan with fake sites, so without internet or credits. Part of `npm test` |

## Good to know

- Fees and postage are counted the way eBay does: its fee is also taken on the postage the buyer pays,
  and each shipped slab costs 1 EUR in packing. So the app's grading break-even prices are about 2 EUR higher
  than in the plan's table. Set `shipCharged` and `packing` to 0 to match the table exactly.
- The return scenarios for held slabs are examples, not forecasts. This is not licensed financial advice.
- In Croatia, buying to resell must be registered as a business.
