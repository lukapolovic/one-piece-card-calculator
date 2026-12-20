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

Then ask, for example: *"Find the last five sold prices of OP05-119 Luffy PSA 10 on eBay.de and check whether 280 EUR is a good price to flip."*

Tools: `check_raw_card`, `check_slab_flip`, `check_slab_hold`, `check_grading`, `check_cards_batch` (up to 200 cards at once) and `get_settings`.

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
| `raw` | `trend`, `ask` | `ship` (postage you pay), `name` |
| `slab` | `sales` (sold prices, most recent first; first five used), `ask` | `ship`, `outsideEU`, `sales30` (sales in 30 days), `name`, `grade` |
| `hold` | same as `slab` | `rarity` (`manga`, `sp`, `sa`, `sr`, `other`), `popular`, `released` (`2026-08`), `psa9`, `years`, `saved`, `customRate` (% a year) |
| `grade` | `raw`, `psa10` | `psa9`, `chance10` (%), `cost`, `channel` (`auto`, `person`, `de`, `abroad`, `biz`), `sendDate`, `name` |

Every check also takes `settings`, which overrides settings for that call only, e.g. `{"account": "business"}`.

### Answers

Every answer has `verdict`, `label` and a one-line `summary`, then the figures and `warnings`.

| Check | Verdicts |
|---|---|
| `raw`, `slab` | `buy`, `haggle` (within 10% of the most to pay), `pass` |
| `hold` | `hold`, `check` (some rules could not be checked), `skip` |
| `grade` | `send`, `borderline` (above break-even, below 20% profit), `dont_send` |

Bad input gives status 400 and `{"error": "..."}` saying what to fix.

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
| `api.js` | Input checks and answers for the API and the AI tools |
| `server.js` | Local web server and REST API |
| `mcp.js` | MCP server for AI assistants |
| `setup-mcp.js` | Connects the MCP server to Claude Code, Claude Desktop or another MCP app |
| `Start calculator.command`, `Start calculator.bat` | Double-click start files for macOS and Windows |
| `test.js` | Checks the formulas against the plan's tables, the API and the MCP server: `npm test` |

## Good to know

- Fees and postage are counted the way eBay does: its fee is also taken on the postage the buyer pays,
  and each shipped slab costs 1 EUR in packing. So the app's grading break-even prices are about 2 EUR higher
  than in the plan's table. Set `shipCharged` and `packing` to 0 to match the table exactly.
- The return scenarios for held slabs are examples, not forecasts. This is not licensed financial advice.
- In Croatia, buying to resell must be registered as a business.
