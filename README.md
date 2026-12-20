# One Piece card calculator

Is a One Piece card worth buying, grading or holding? This uses the rules of the plan
"Trade raw cards, hold graded ones" (20 December 2026). All money is in EUR, before tax.

It comes in three forms, all with the same formulas (`calc.js`) and settings:

- **Web app**: open it in your browser.
- **REST API**: JSON answers for scripts and AI tools, under `/api`.
- **MCP server**: lets AI assistants such as Claude call the checks as tools.

It does no price lookups. You (or an AI) supply the prices: recent **sold** prices from
eBay.de and the Cardmarket trend price.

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

### Claude skill for card reports

The skill `one-piece-card-report` researches a card and writes the full report. It works with or without the
MCP tools, because it carries its own copy of the formulas.

| Where | How |
|---|---|
| Claude Code | `npm run setup:skill`, then start a new session |
| Claude app (web, desktop, phone) | `npm run build:skill`, then upload `dist/one-piece-card-report.skill` where you manage your skills |

Then ask, for example: *"Should I hold an OP05-119 Luffy alternate art PSA 10 for 115 EUR?"* Claude looks up raw card
prices, release dates, reprints and news itself. The sites with sold prices of graded cards block automated reading, so it
asks you to paste those.
Run the command again after changing the calculator, so the skill uses the same rules.

### Example question for the tools

Ask, for example: *"Find the last five sold prices of OP05-119 Luffy PSA 10 on eBay.de and check whether 280 EUR is a good price to flip."*

Tools: `check_raw_card`, `check_slab_flip`, `check_slab_hold`, `check_grading`, `check_cards_batch` (up to 200 cards at once), `make_card_report` and `get_settings`.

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
| POST | `/api/report` | Full report on one card: `{"check": "hold", "card": {...}}`. Add `"save": true` to keep it as a page |
| GET | `/api/reports` | The saved report pages |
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
| `setup-mcp.js` | Connects the MCP server to Claude Code, Claude Desktop or another MCP app |
| `skill/` | The Claude skill for card reports |
| `setup-skill.js` | Packs the skill for the Claude app and installs it for Claude Code |
| `Start calculator.command`, `Start calculator.bat` | Double-click start files for macOS and Windows |
| `test.js` | Checks the formulas against the plan's tables, the API and the MCP server: `npm test` |

## Good to know

- Fees and postage are counted the way eBay does: its fee is also taken on the postage the buyer pays,
  and each shipped slab costs 1 EUR in packing. So the app's grading break-even prices are about 2 EUR higher
  than in the plan's table. Set `shipCharged` and `packing` to 0 to match the table exactly.
- The return scenarios for held slabs are examples, not forecasts. This is not licensed financial advice.
- In Croatia, buying to resell must be registered as a business.
