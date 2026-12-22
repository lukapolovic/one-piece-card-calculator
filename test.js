#!/usr/bin/env node
/* Checks the calculator against the plan's own tables, then the REST API and the MCP server.
   Run: npm test   (uses a temporary settings file, never your settings.json) */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-calc-'));
process.env.CARD_CALC_SETTINGS = path.join(tmp, 'settings.json');
process.env.CARD_CALC_REPORTS = path.join(tmp, 'reports');
// A made-up key in a file of its own: the tests never read your .env or ask SoldComps.
process.env.CARD_CALC_ENV = path.join(tmp, 'test.env');
process.env.CARD_CALC_CACHE = path.join(tmp, 'cache');
process.env.CARD_CALC_SCANS = path.join(tmp, 'scans');
delete process.env.SOLDCOMPS_API_KEY;
const api = require('./api.js');
const { createServer } = require('./server.js');

let passed = 0;
const near = (got, want, what, tol = 0.01) => assert.ok(Math.abs(got - want) <= tol, `${what}: got ${got}, expected ${want}`);
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok   ${name}`);
}

function mcpSession() {
  const child = spawn(process.execPath, [path.join(__dirname, 'mcp.js')], { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '';
  let next = 1;
  child.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const done = waiting.get(msg.id);
      if (done) {
        waiting.delete(msg.id);
        done(msg);
      }
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    const t = setTimeout(() => reject(new Error(`MCP gave no answer to ${method}`)), 5000);
    waiting.set(id, m => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const notify = method => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return { call, notify, close: () => child.kill() };
}

function rawGet(port, p, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { Host: host } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

(async () => {
  console.log('Formulas against the plan');
  await test('raw card: 30 EUR card bought for 22.50 leaves 6 EUR', () => {
    const r = api.evaluate('raw', { trend: 30, ask: 22.5 });
    assert.equal(r.verdict, 'buy');
    near(r.profit, 6, 'profit');
    near(r.maxPay, 22.5, 'maxPay');
  });
  await test('slab worth 150 bought for 120: 30 / 29 / 21 / 11 EUR by channel', () => {
    const r = api.evaluate('slab', { sales: [150, 150, 150, 150, 150], ask: 120 });
    const p = Object.fromEntries(r.byChannel.map(x => [x.channel, x.profit]));
    near(p.person, 30, 'in person');
    near(p.de, 29, 'eBay private, Germany');
    near(p.abroad, 21, 'eBay private, abroad', 0.5);
    near(p.biz, 11, 'eBay business', 0.5);
  });
  await test('business account pays at most 73% and still keeps about 21 EUR', () => {
    const r = api.evaluate('slab', { sales: [150], ask: 109.5, settings: { account: 'business' } });
    assert.equal(r.maxPct, 73);
    near(r.profit, 21, 'profit', 1);
  });
  await test('grading table: break-even 83 / 105 / 158 / 266, send above 100 / 130 / 195 / 325', () => {
    const plain = { shipCharged: 0, packing: 0 };
    const table = [[30, 83, 100], [50, 105, 130], [100, 158, 195], [200, 266, 325]];
    for (const [raw, even, above] of table) {
      const r = api.evaluate('grade', { raw, psa10: 100, channel: 'abroad', settings: plain });
      near(r.breakEvenPsa10, even, `break-even for ${raw}`, 0.5);
      near(r.sendOnlyIfPsa10Above, above, `send above for ${raw}`, 5);
    }
  });
  await test('typical card: PSA 10 at 4x raw loses about 4 EUR', () => {
    const r = api.evaluate('grade', { raw: 15.5, psa10: 62, channel: 'abroad', settings: { shipCharged: 0, packing: 0 } });
    assert.equal(r.verdict, 'dont_send');
    near(r.expectedProfit, -4.5, 'expected profit', 0.5);
  });
  await test('grading cost per card is about 42 EUR', () => near(api.settingsInfo().derived.gradingCostPerCard, 42, 'cost', 0.05));
  await test('hold: a slab that passes every rule', () => {
    const r = api.evaluate('hold', { sales: [150, 152, 148], ask: 115, ship: 5, sales30: 6, rarity: 'sp', popular: true, released: '2026-01' });
    assert.equal(r.verdict, 'hold');
    assert.ok(r.rules.every(x => x.pass === true));
    assert.equal(r.scenarios.length, 4);
    near(r.sellWhenAverageReaches, 300, 'sell target');
  });
  await test('hold: missing information gives "check", a failed rule gives "skip"', () => {
    assert.equal(api.evaluate('hold', { sales: [150], ask: 120, popular: true, rarity: 'sp' }).verdict, 'check');
    assert.equal(api.evaluate('hold', { sales: [150], ask: 120, popular: false, rarity: 'sr', sales30: 1, released: '2020-01' }).verdict, 'skip');
  });

  console.log('\nPrice and risk checks');
  const has = (r, re) => r.warnings.some(w => re.test(w));
  await test('one very high sale is left out, a very low one is kept', () => {
    const high = api.evaluate('slab', { sales: [300, 150, 150, 150, 150], ask: 120 });
    near(high.average, 150, 'average');
    assert.deepEqual(high.salesLeftOut, [300]);
    assert.ok(has(high, /Left out €300/));
    const low = api.evaluate('slab', { sales: [150, 50, 150, 150, 150], ask: 120 });
    near(low.average, 130, 'average with low sale');
    assert.ok(has(low, /far below/));
    near(api.evaluate('slab', { sales: [300, 150, 150, 150, 150], ask: 120, settings: { outlierPct: 0 } }).average, 180, 'average with the check off');
  });
  await test('spikes and falls need two sales, and are warned about', () => {
    assert.ok(has(api.evaluate('slab', { sales: [125, 125, 100, 100, 100], ask: 80 }), /after a spike/));
    assert.ok(has(api.evaluate('slab', { sales: [75, 75, 100, 100, 100], ask: 60 }), /price is falling/));
    assert.ok(!has(api.evaluate('slab', { sales: [125, 100, 100, 100, 100], ask: 80 }), /spike|falling/));
    assert.ok(has(api.evaluate('raw', { trend: 30, ask: 22.5, avg30: 20 }), /50% above the 30-day average.*€15\.00/));
  });
  await test('price confidence: high, medium and low', () => {
    const conf = x => api.evaluate('slab', { ask: 100, ...x }).priceConfidence;
    assert.equal(conf({ sales: [148, 152, 155, 145, 150], sales30: 6 }), 'high');
    assert.equal(conf({ sales: [148, 152, 155, 145, 150] }), 'medium');
    assert.equal(conf({ sales: [148, 152, 155, 145, 150], sales30: 1 }), 'low');
    assert.equal(conf({ sales: [150, 150], sales30: 9 }), 'low');
  });
  await test('fees lower what you can offer, import costs do not apply to them', () => {
    const r = api.evaluate('slab', { sales: [100], ask: 60, ship: 4, fees: 5, outsideEU: true });
    near(r.youPay, 85, 'youPay');
    near(r.maxAsk, 56, 'maxAsk');
    near(api.evaluate('slab', { sales: [100], ask: r.maxAsk, ship: 4, fees: 5, outsideEU: true }).youPay, r.maxPay, 'paying maxAsk');
    near(api.evaluate('raw', { trend: 30, ask: 20, ship: 1, fees: 0.5 }).maxAsk, 21, 'raw maxAsk');
  });
  await test('supply, new sets and cards above the trading pot are warned about', () => {
    const r = api.evaluate('slab', { sales: [400], ask: 200, sales30: 4, listed: 40, released: '2099-01' });
    near(r.monthsOfSupply, 10, 'months of supply');
    assert.ok(has(r, /10 months of supply/));
    assert.ok(has(r, /less than 2 months/));
    assert.ok(has(r, /trading pot/));
    assert.ok(has(api.evaluate('slab', { sales: [100], ask: 70, sales30: 0, listed: 5 }), /5 for sale now but 0 sold/));
  });
  await test('a confirmed reprint fails the hold rules, a rumour only warns', () => {
    const card = { sales: [150, 152, 148], ask: 115, ship: 5, sales30: 6, rarity: 'sp', popular: true, released: '2026-01' };
    assert.equal(api.evaluate('hold', { ...card, reprint: 'confirmed' }).verdict, 'skip');
    const rumour = api.evaluate('hold', { ...card, reprint: 'rumour' });
    assert.equal(rumour.verdict, 'hold');
    assert.ok(has(rumour, /rumour/));
    assert.ok(has(api.evaluate('hold', card), /not checked/));
    assert.throws(() => api.evaluate('hold', { ...card, reprint: 'maybe' }), /"reprint" must be one of/);
  });
  await test('grading: downside, base and upside cases', () => {
    const r = api.evaluate('grade', { raw: 30, psa10: 110 });
    assert.deepEqual(r.cases.map(c => c.case), ['down', 'base', 'up']);
    near(r.cases[1].expectedProfit, r.expectedProfit, 'base case');
    assert.ok(r.cases[0].expectedProfit < 0 && r.cases[2].expectedProfit > r.expectedProfit);
    assert.ok(has(r, /Small safety margin/));
    assert.ok(has(r, /only pays off with a 10/));
  });
  await test('grading must beat selling the card raw', () => {
    const r = api.evaluate('grade', { raw: 30, psa10: 110, rawValue: 90 });
    assert.ok(r.expectedProfit > 0 && r.vsSellingRawNow < 0);
    assert.equal(r.verdict, 'dont_send');
    assert.match(r.summary, /selling it raw now/);
  });
  await test('versions: scarce ones pass, promos need a look, normal art fails', () => {
    const card = { sales: [150, 152, 148], ask: 115, ship: 5, sales30: 6, popular: true, released: '2026-01' };
    const v = rarity => api.evaluate('hold', { ...card, rarity }).verdict;
    for (const id of ['manga', 'gold', 'tr', 'sp', 'don', 'sa']) assert.equal(v(id), 'hold', id);
    assert.equal(v('promo'), 'check');
    for (const id of ['sec', 'sr', 'other']) assert.equal(v(id), 'skip', id);
    assert.match(api.evaluate('hold', { ...card, rarity: 'sp' }).version.pullRate, /1 to 2 a case/);
    assert.ok(has(api.evaluate('hold', { ...card, rarity: 'sa' }), /easiest scarce version/));
  });
  await test('cert check and warnings follow the grading company', () => {
    const slab = grade => api.evaluate('slab', { sales: [150], ask: 100, grade });
    assert.ok(has(slab('PSA 10'), /psacard\.com/));
    assert.ok(has(slab('BGS 10 Black Label'), /beckett\.com/) && has(slab('BGS 10 Black Label'), /Never mix/));
    assert.ok(!has(slab('PSA 10'), /fewer buyers/));
    assert.ok(has(slab(''), /grading company's website/));
  });
  await test('PSA against Beckett: expected profit worked out by hand', () => {
    const base = { raw: 30, psa10: 110, channel: 'person' };
    const r = api.evaluate('grade', { ...base, bgs95: 80, bgs10: 200 });
    near(r.beckett.gradingCost, 29.95, 'Beckett cost');
    near(r.beckett.expectedProfit, 0.4 * 200 + 0.6 * 80 - 59.95, 'Beckett profit');
    assert.equal(r.beckett.best, 'bgs');
    assert.equal(r.verdict, api.evaluate('grade', base).verdict);
    const black = { ...base, bgs95: 80, bgs10: 200, bgsBlack: 1000 };
    near(api.evaluate('grade', black).beckett.expectedProfit, r.beckett.expectedProfit, 'Black Label without a chance');
    near(api.evaluate('grade', { ...black, bgsChanceBlack: 5 }).beckett.expectedProfit, 0.05 * 1000 + 0.35 * 200 + 0.6 * 80 - 59.95, 'Black Label with a chance');
    assert.equal(api.evaluate('grade', { ...base, bgs95: 40, bgs10: 60 }).beckett.best, 'psa');
    assert.equal(api.evaluate('grade', { raw: 30, psa10: 60, bgs95: 35, bgs10: 50 }).beckett.best, 'raw');
    assert.equal(api.evaluate('grade', base).beckett, null);
    assert.throws(() => api.evaluate('grade', { ...base, bgs95: 80 }), /give both/);
  });
  await test('bad input says what to fix', () => {
    assert.throws(() => api.evaluate('raw', { ask: 10 }), /"trend" is required/);
    assert.throws(() => api.evaluate('slab', { sales: 'abc', ask: 10 }), /sale must be a price/);
    assert.throws(() => api.evaluate('grade', { raw: 10, psa10: 50, settings: { nope: 1 } }), /Unknown setting/);
  });
  await test('batch: checks many cards and reports bad ones without stopping', () => {
    const r = api.batch({ items: [{ type: 'raw', trend: 30, ask: 22.5 }, { type: 'grade', raw: 30, psa10: 110 }, { type: 'raw', ask: 5 }] });
    assert.equal(r.count, 3);
    assert.equal(r.failed, 1);
    assert.equal(r.results[1].verdict, 'send');
  });

  console.log('\nReports');
  const HOLD = { name: 'OP05-119 Luffy', grade: 'PSA 10', sales: [148, 152, 155, 145, 150], ask: 115, ship: 5, sales30: 6, rarity: 'sp', popular: true, released: '2026-01' };
  await test('report: same verdict as the check, with evidence and sources', () => {
    const r = api.report({ check: 'hold', card: HOLD });
    assert.equal(r.word, 'Hold it');
    assert.ok(r.for.length >= 5 && r.for.every(x => x.text && x.source));
    assert.ok(r.open.some(x => /Reprint risk was not checked/.test(x.text)));
    assert.equal(r.file, null);
  });
  await test('report names the hold rules that fail or are open', () => {
    assert.match(api.report({ check: 'hold', card: { ...HOLD, sales30: 4 } }).headline, /fails 1 of your 5 hold rules: at least 5 sales/);
    assert.match(api.report({ check: 'hold', card: { ...HOLD, released: '' } }).headline, /could not be checked: set has been out/);
  });
  await test('price lines: +106% once, double in 3 years, flat, −25% a year', () => {
    const line = Object.fromEntries(api.report({ check: 'hold', card: HOLD }).chart.lines.map(l => [l.name, l.byYear.map(y => y.value)]));
    near(line.Optimistic[0], 309, 'optimistic'); near(line.Optimistic[2], 309, 'optimistic stays flat');
    near(line.Positive[2], 300, 'positive'); near(line.Flat[2], 150, 'flat'); near(line.Negative[2], 63.28, 'negative');
  });
  await test('break-even sale leaves exactly zero after fees', () => {
    const s = api.settings();
    for (const [check, card] of [['hold', HOLD], ['grade', { raw: 30, psa10: 110 }]]) {
      const c = api.report({ check, card }).chart;
      near(require('./calc.js').net(c.breakEvenSale, require('./calc.js').channel('auto', s), s), c.youPay, check, 0.02);
    }
    const c = api.report({ check: 'raw', card: { trend: 30, ask: 22.5 } }).chart;
    near(c.breakEvenSale * 0.95, 22.5, 'raw', 0.02);
  });
  await test('chart is never longer than 3 years', () => {
    assert.equal(api.report({ check: 'hold', card: { ...HOLD, years: 8 } }).chart.lines[0].byYear.length, 3);
    assert.equal(api.report({ check: 'hold', card: { ...HOLD, years: 1 } }).chart.lines[0].byYear.length, 1);
  });
  await test('thin margins count against a card', () => {
    const r = api.report({ check: 'slab', card: { sales: [150, 150, 150, 150, 150], ask: 140 } });
    assert.ok(r.against.some(x => /no room for error/.test(x.text)));
    assert.ok(r.against.some(x => /an hour of work/.test(x.text)));
  });
  await test('research is added with its source, bad research is refused', () => {
    const r = api.report({ check: 'hold', card: HOLD, research: [{ side: 'against', text: 'Reprint announced.', source: 'Bandai', url: 'https://example.com/x' }], comment: 'Fine.' });
    assert.ok(r.against.some(x => x.research && x.url === 'https://example.com/x'));
    assert.throws(() => api.report({ check: 'hold', card: HOLD, research: [{ side: 'for', text: 'x', url: 'javascript:alert(1)' }] }), /must start with http/);
    assert.throws(() => api.report({ check: 'hold', card: HOLD, research: [{ side: 'maybe', text: 'x' }] }), /side must be/);
    assert.throws(() => api.report({ check: 'nope', card: {} }), /"check" must be/);
  });
  await test('saved page stands alone, escapes text and keeps older reports', () => {
    const evil = { ...HOLD, name: '</script><img src=x onerror=alert(1)>' };
    const a = api.report({ check: 'hold', card: evil }, true).file;
    const b = api.report({ check: 'hold', card: evil }, true).file;
    assert.notEqual(a, b);
    assert.ok(a.startsWith(path.join(tmp, 'reports')));
    const page = fs.readFileSync(a, 'utf8');
    assert.ok(page.includes('Report.mount(') && !page.includes('<img src=x'));
    assert.equal(api.listReports().length, 2);
    assert.equal(api.readReport('../settings.json'), null);
  });

  console.log('\nREST API');
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const json = async (p, opts) => {
    const res = await fetch(base + p, opts && opts.body ? { ...opts, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : opts);
    return { status: res.status, body: await res.json() };
  };
  try {
    await test('serves the app and calc.js', async () => {
      const html = await (await fetch(base + '/')).text();
      assert.ok(html.includes('<title>One Piece card calculator</title>'));
      assert.equal((await fetch(base + '/calc.js')).status, 200);
      assert.equal((await fetch(base + '/report.js')).status, 200);
    });
    await test('GET /api/raw with a comma decimal', async () => {
      const { status, body } = await json('/api/raw?trend=30&ask=22,50');
      assert.equal(status, 200);
      assert.equal(body.verdict, 'buy');
    });
    await test('GET /api/slab with sales separated by semicolons', async () => {
      const { body } = await json('/api/slab?sales=148;152;155;145;150&ask=115&ship=5&sales30=6');
      assert.equal(body.verdict, 'buy');
      near(body.average, 150, 'average');
    });
    await test('POST /api/grade', async () => {
      const { body } = await json('/api/grade', { method: 'POST', body: { raw: 30, psa10: 110, sendDate: '2027-04-01' } });
      assert.equal(body.verdict, 'send');
      assert.ok(body.backFromPsa.from.startsWith('2027-08'));
    });
    await test('POST /api/batch', async () => {
      const { body } = await json('/api/batch', { method: 'POST', body: { items: [{ type: 'slab', sales: [150], ask: 200 }, { type: 'hold', sales: [150], ask: 120 }] } });
      assert.equal(body.results[0].verdict, 'pass');
      assert.equal(body.results[1].type, 'hold');
    });
    await test('bad input gives 400 with a message', async () => {
      const { status, body } = await json('/api/raw?trend=abc&ask=1');
      assert.equal(status, 400);
      assert.match(body.error, /trend/);
    });
    await test('PATCH settings is saved and used, DELETE resets', async () => {
      await json('/api/settings', { method: 'PATCH', body: { account: 'business' } });
      assert.ok(fs.existsSync(process.env.CARD_CALC_SETTINGS));
      assert.equal((await json('/api/slab?sales=150&ask=100')).body.maxPct, 73);
      const reset = await json('/api/settings', { method: 'DELETE' });
      assert.equal(reset.body.settings.account, 'private');
      assert.ok(!fs.existsSync(process.env.CARD_CALC_SETTINGS));
    });
    await test('OpenAPI spec lists every endpoint', async () => {
      const { body } = await json('/openapi.json');
      for (const p of ['/api/raw', '/api/slab', '/api/hold', '/api/grade', '/api/batch', '/api/settings', '/api/sets/{set}/filter', '/api/sets/{set}/status']) assert.ok(body.paths[p], p);
    });
    await test('POST /api/report saves a page that can be opened', async () => {
      const { body } = await json('/api/report', { method: 'POST', body: { check: 'raw', card: { name: 'Test card', trend: 30, ask: 20 }, save: true } });
      const name = path.basename(body.file);
      assert.ok((await json('/api/reports')).body.reports.some(x => x.file === name));
      assert.equal((await fetch(`${base}/reports/${name}`)).status, 200);
      assert.equal((await fetch(`${base}/reports/..%2Fpackage.json`)).status, 404);
    });
    await test('refuses changes sent by other websites', async () => {
      const res = await fetch(base + '/api/settings', { method: 'PATCH', headers: { Origin: 'https://evil.example' }, body: '{}' });
      assert.equal(res.status, 403);
      const own = await fetch(base + '/api/settings', { method: 'PATCH', headers: { Origin: base }, body: '{}' });
      assert.equal(own.status, 200);
    });
    await test('refuses requests for other host names', async () => {
      assert.equal(await rawGet(port, '/api', 'evil.example'), 403);
      assert.equal(await rawGet(port, '/api', `localhost:${port}`), 200);
    });
  } finally {
    server.close();
  }

  console.log('\nMCP server');
  const mcp = mcpSession();
  try {
    await test('initialize and list tools', async () => {
      const init = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      assert.equal(init.result.protocolVersion, '2025-06-18');
      mcp.notify('notifications/initialized');
      const names = (await mcp.call('tools/list', {})).result.tools.map(t => t.name);
      assert.deepEqual(names, ['check_raw_card', 'check_slab_flip', 'check_slab_hold', 'check_grading', 'check_cards_batch', 'make_card_report', 'find_sold_prices', 'filter_set', 'save_set_research', 'analyze_set', 'set_scan_status', 'make_set_summary', 'get_settings']);
    });
    await test('call check_raw_card', async () => {
      const r = (await mcp.call('tools/call', { name: 'check_raw_card', arguments: { trend: 30, ask: 22.5 } })).result;
      assert.equal(r.isError, false);
      assert.equal(r.structuredContent.verdict, 'buy');
    });
    await test('find_sold_prices without a key says where the key goes', async () => {
      const r = (await mcp.call('tools/call', { name: 'find_sold_prices', arguments: { code: 'OP06-118', version: 'sa' } })).result;
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /\.env/);
    });
    await test('bad arguments come back as a tool error, unknown tools as a protocol error', async () => {
      const bad = (await mcp.call('tools/call', { name: 'check_grading', arguments: { raw: 30 } })).result;
      assert.equal(bad.isError, true);
      assert.match(bad.content[0].text, /psa10/);
      const unknown = await mcp.call('tools/call', { name: 'nope', arguments: {} });
      assert.equal(unknown.error.code, -32602);
    });
  } finally {
    mcp.close();
  }

  await test('an unconfirmed price never gets a good verdict', () => {
    const cards = [['raw', { trend: 30, ask: 20 }], ['slab', { sales: [150, 150, 150, 150, 150], ask: 100 }], ['hold', HOLD], ['grade', { raw: 73, psa10: 180 }]];
    for (const [check, card] of cards) {
      const sure = api.evaluate(check, card);
      const unsure = api.evaluate(check, { ...card, unconfirmed: true });
      assert.ok(['buy', 'hold', 'send'].includes(sure.verdict) && sure.priceConfirmed, check);
      assert.equal(unsure.verdict, 'check_price', check);
      assert.match(unsure.summary, /not confirmed/);
      assert.match(unsure.warnings.join(' '), /not confirmed\. .*€\d/);
      const r = api.report({ check, card: { ...card, unconfirmed: true } });
      assert.equal(r.word, 'Check price');
      assert.match(r.conclusion.find(x => /^Biggest concern/.test(x)), /not confirmed/);
      assert.ok(r.numbers.some(([k]) => /not confirmed/.test(k)));
    }
    assert.equal(api.evaluate('raw', { trend: 30, ask: 29, unconfirmed: true }).verdict, 'pass');
    assert.equal(api.evaluate('slab', { sales: [75, 75, 100, 100, 100], ask: 60, unconfirmed: true }).priceConfidence, 'low');
  });
  await test('the price an unconfirmed check asks for is exactly where the verdict turns', () => {
    const need = r => Number(/really (?:below )?€([\d.]+)/.exec(r.warnings.find(x => /not confirmed\./.test(x)))[1]);
    const raw = need(api.evaluate('raw', { trend: 30, ask: 20, unconfirmed: true }));
    assert.equal(api.evaluate('raw', { trend: raw + 0.01, ask: 20 }).verdict, 'buy');
    assert.equal(api.evaluate('raw', { trend: raw - 0.01, ask: 20 }).verdict, 'haggle');
    const slab = need(api.evaluate('slab', { sales: [150], ask: 100, unconfirmed: true }));
    assert.equal(api.evaluate('slab', { sales: [slab + 0.01], ask: 100 }).verdict, 'buy');
    assert.equal(api.evaluate('slab', { sales: [slab - 0.01], ask: 100 }).verdict, 'haggle');
    const ten = need(api.evaluate('grade', { raw: 73, psa10: 180, unconfirmed: true }));
    assert.equal(api.evaluate('grade', { raw: 73, psa10: ten + 0.01 }).verdict, 'borderline');
    assert.equal(api.evaluate('grade', { raw: 73, psa10: ten - 0.01 }).verdict, 'dont_send');
  });
  await test('biggest concern is the point that matters most, not the first one', () => {
    const concern = (check, card, research) => api.report({ check, card, research }).conclusion.find(x => /^Biggest concern/.test(x));
    const sanji = { sales: [119, 112, 85], ask: 95, ship: 5, rarity: 'sa', popular: true, released: '2024-03' };
    assert.match(concern('hold', sanji), /sold in the last 30 days was not filled in/);
    assert.match(concern('hold', { ...sanji, unconfirmed: true }), /not confirmed/);
    assert.match(concern('hold', { ...sanji, reprint: 'confirmed', unconfirmed: true }), /reprint or restock is confirmed/);
    assert.match(concern('hold', { ...HOLD, popular: false }), /Not marked as a popular character/);
  });
  console.log('\nSold prices (a fake SoldComps, no credits used)');
  {
    const Sold = require('./soldcomps.js');
    const KEY = 'sh_test_not_a_real_key_123';
    const item = (title, value, date, extra = {}) => Object.assign({ item_id: String(Math.random()).slice(2), title, sold_price: { value, currency: 'EUR' }, sold_at: date, buying_format: 'auction', best_offer_accepted: false, best_offer_price_known: true, url: 'https://www.ebay.de/itm/1', flags: [] }, extra);
    const ZORO = [
      item('One Piece Roronoa Zoro SEC OP06-118 PSA 10 Gem Mint Japanese #758e', 75.49, '2026-12-17'),
      item('2023 One Piece JPN Roronoa Zoro Secret Rare Alternative Art #OP06-118 PSA 10', 96.09, '2026-12-16'),
      item('2024 One Piece Roronoa Zoro #OP06-118 Alternate Art Wings of the Captain PSA 10', 196.4, '2026-12-16'),
      item('RORONOA ZORO ONE PIECE OP06-118 2024 OP06 HOLO ENGL PSA 10', 55.41, '2026-12-13'),
      item('One Piece 2025 Roronoa Zoro OP06-118 Japanese 2nd Anniversary Set GEM MT PSA 10', 215.15, '2026-12-12'),
      item('Roronoa Zoro OP06-118 Alt Art PSA 10 lot of 2', 380, '2026-12-11', { flags: ['lot'] }),
      item('Roronoa Zoro OP06-118 Alternate Art PSA 10', 250, '2026-12-10', { best_offer_accepted: true, best_offer_price_known: false }),
      item('Roronoa Zoro OP06-118 Alternate Art PSA 9', 120, '2026-12-09'),
      item('Roronoa Zoro OP11 reprint OP06-118 Alt Art PSA 10', 90, '2026-12-08'),
      item('PSA 10 GEM MINT Roronoa Zoro OP06-118 Wings Of The Captain Alt Art One Piece', 334.68, '2026-11-22'),
      item('One Piece Roronoa Zoro Op06 118 Alternate Art PSA 10 Gem Mint', 225.46, '2026-11-22'),
      item('Bandai PSA 10 Roronoa Zoro OP06-118 Wings of the Captain Alt Art SEC EN', 66.94, '2026-11-19'),
      item('Roronoa Zoro Alternate Art OP06-118 Wings of the Captain PSA 10', 278.9, '2026-11-17')
    ];
    const calls = [];
    let answer = () => ({ status: 200, body: { query: 'x', site: 'EBAY_DE', count: ZORO.length, returned: ZORO.length, credits: { charged: 33, remaining: 1967 }, items: ZORO } });
    Sold.setFetch(async (url, opt) => {
      calls.push({ url: String(url), auth: opt.headers.Authorization });
      if (String(url).startsWith('https://api.frankfurter.dev/')) return { ok: true, status: 200, json: async () => ({ date: '2026-12-18', rates: { EUR: 0.9 } }) };
      const { status, body } = answer(String(url));
      return { ok: status < 300, status, json: async () => body };
    });
    const want = { code: 'op06-118', name: 'Zoro', version: 'sa', grade: 'PSA 10', today: new Date(2026, 11, 20) };
    try {
      await test('without a key nothing is sent and the answer says where the key goes', async () => {
        assert.equal((await Sold.status()).keySet, false);
        await assert.rejects(Sold.lookup(want), /\.env/);
        assert.equal(calls.length, 0);
      });
      fs.writeFileSync(process.env.CARD_CALC_ENV, `# comment\nOTHER=1\nSOLDCOMPS_API_KEY="${KEY}"\n`);
      let r;
      await test('keeps only English PSA 10 alternate arts of OP06, newest first, in EUR', async () => {
        r = await Sold.lookup(want);
        assert.deepEqual(r.sales, [196.4, 334.68, 225.46, 66.94, 278.9]);
        assert.equal(r.sales30, 3);
        assert.equal(r.salesFound, 5);
        const reasons = r.skipped.map(x => x.reason).join(' | ');
        for (const why of ['Japanese card', 'does not say alternate art', 'several cards sold together', 'real price hidden', 'not a PSA 10', 'another set (OP11)']) assert.ok(reasons.includes(why), why);
        assert.equal(r.skipped.length, 8);
      });
      await test('the key goes only into the header, never into the address or the answer', async () => {
        const c = calls.find(x => x.url.includes('/v1/sold'));
        assert.equal(c.auth, `Bearer ${KEY}`);
        assert.ok(!c.url.includes(KEY));
        const q = new URL(c.url).searchParams;
        assert.equal(q.get('q'), 'OP06-118 "psa 10" -japanese -jp -manga');
        assert.equal(q.get('site'), 'EBAY_DE');
        assert.ok(!JSON.stringify(r).includes(KEY));
      });
      await test('the same card again within 12 hours costs nothing', async () => {
        const before = calls.length;
        const again = await Sold.lookup(want);
        assert.equal(calls.length, before);
        assert.equal(again.fromCache, true);
        assert.deepEqual(again.sales, r.sales);
      });
      await test('eBay.com prices are converted at the ECB rate', async () => {
        answer = () => ({ status: 200, body: { count: 1, returned: 1, items: [Object.assign(item('Roronoa Zoro OP06-118 Alternate Art PSA 10', 200, '2026-12-15'), { sold_price: { value: 200, currency: 'USD' } })] } });
        const us = await Sold.lookup(Object.assign({}, want, { site: 'us' }));
        assert.deepEqual(us.sales, [180]);
        assert.equal(us.dollarRate.eurPerUsd, 0.9);
      });
      // Promos: mostly real titles from eBay.com, December 2026, with simple prices.
      const sell = items => { answer = () => ({ status: 200, body: { count: items.length, returned: items.length, items } }); };
      const promo = extra => Sold.lookup(Object.assign({ version: 'promo', grade: 'PSA 10', today: new Date(2026, 11, 21) }, extra));
      const reasonOf = (res, words) => (res.skipped.find(x => x.title.includes(words)) || {}).reason;
      const SANJI = [
        item('Bandai One Piece Sanji OP01-013 English 1st Anniversary Foil PSA 10', 300, '2026-12-19'),
        item('Bandai One Piece Card Game Sanji OP01-013 2024 English Ist Anniv Foil PSA 10', 250, '2026-12-18'),
        item('SANJI PSA 10 2024 ONE PIECE 1ST PROSPECT ANNIVERSARY #OP01-013 PROMO 9894', 275, '2026-12-17'),
        item('One Piece 2022 Sanji OP01-013 Alternate Art Romance Dawn GEM MINT PSA 10', 292, '2026-12-16'),
        item('PSA 10 - Sanji OP01-013 - One Piece Premium Card Collection 25th Anniversary', 208, '2026-12-15'),
        item('SANJI ONE PIECE PREMIUM CARD COLLECTION 25TH EDITION OP01-013 EN 2023 PSA 10', 60, '2026-12-14'),
        item('2023 One Piece Gift Collection Sanji Promo #OP01-013 PSA 10 GEM MINT', 93, '2026-12-13'),
        item('2024 One Piece OP08 CS Sanji Treasure Rare #OP01-013 PSA 10', 710, '2026-12-12'),
        item('Sanji OP01-013 1st Anniversary One Piece Chinese PSA 10 Gem Mint', 551, '2026-12-11'),
        item('Sanji OP01-013 1st Anniversary Event Winner PSA 10', 900, '2026-12-10'),
        item('Sanji OP01-013 PRB01 The Best PSA 10', 20, '2026-12-09')
      ];
      await test('a promo lookup keeps only the printing that was named', async () => {
        sell(SANJI);
        const a = await promo({ code: 'OP01-013', printing: '1st Anniversary' });
        assert.deepEqual(a.sales, [300, 250, 275]);
        assert.equal(a.printing, '1st Anniversary');
        assert.equal(reasonOf(a, 'Romance Dawn'), 'does not say 1st Anniversary');
        assert.equal(reasonOf(a, '- Sanji OP01-013 -'), 'another printing (25th Anniversary)');
        assert.equal(reasonOf(a, '25TH EDITION'), 'another printing (25th Anniversary)');
        assert.equal(reasonOf(a, 'Gift'), 'does not say 1st Anniversary (says Gift Collection)');
        assert.equal(reasonOf(a, 'Treasure Rare'), 'Chinese card');
        assert.equal(reasonOf(a, 'Winner'), 'another printing (Winner)');
        assert.equal(reasonOf(a, 'PRB01'), 'another printing (Premium Booster)');
        assert.ok(!has(a, /may be mixed|different printings/));
        const before = calls.length;
        assert.deepEqual((await promo({ code: 'OP01-013', printing: '25th Anniversary' })).sales, [208, 60]);
        assert.deepEqual((await promo({ code: 'OP01-013', printing: 'Gift Collection 2023' })).sales, [93]);
        assert.equal(calls.length, before); // another printing of the same card is free
        sell([
          item('PSA 10 Monkey D. Luffy 2nd Anniversary Set One Piece Card [ST13-015]', 243, '2026-12-19'),
          item('Monkey.D.Luffy — Black & White Alternate Art — ST13-015 — PSA 10', 110, '2026-12-18'),
          item('MONKEY D. LUFFY ONE PIECE ST13-015 2024 2ND ANNIVERSARY SET JAP GEM MT PSA 10', 260, '2026-12-17')
        ]);
        assert.deepEqual((await promo({ code: 'ST13-015', printing: '2nd Anniversary Set' })).sales, [243]);
      });
      await test('a promo lookup without a printing keeps the promos and warns that they may be mixed', async () => {
        const a = await promo({ code: 'OP01-013' });
        assert.deepEqual(a.used.map(x => x.priceEur), [300, 250, 275, 208, 60, 93, 900]);
        assert.equal(a.version, 'promo');
        assert.equal(reasonOf(a, 'Romance Dawn'), 'does not name a promo');
        assert.equal(reasonOf(a, 'PRB01'), 'another printing (Premium Booster)');
        assert.ok(has(a, /No printing given.*mixed.*1st Anniversary \(3\).*25th Anniversary Premium Card Collection \(2\).*Gift Collection \(1\)/));
        for (const printing of ['promo', 'Promo Card', '#']) await assert.rejects(promo({ code: 'OP01-013', printing }), /must say what sets it apart/);
      });
      await test('CS next to a year is Championship, any other CS is Chinese', async () => {
        sell([
          item('One Piece - Monkey D. Luffy P-033 - CS 2023 Event Pack - Championship PSA 10 ENG', 3093, '2026-12-19'),
          item('Bandai One Piece Card Game 2023 CS Event Pack Monkey D. Luffy P-033 PSA 10', 2750, '2026-12-18'),
          item('One Piece Luffy CS 23-24 Event Pack P-033 PSA 10', 2800, '2026-12-17'),
          item('Bandai 2023 One Piece Event Pack Vol.2 Monkey D. Luffy P-033 Holo PSA 10 EN', 450, '2026-12-16'),
          item('2023 One Piece Event Volume 2 Monkey D Luffy #P-033 PSA 10 GEM MINT', 152, '2026-12-15'),
          item('One Piece Card Monkey D.Luffy P-033 Promo Weekly Shonen Jump - PSA 10 GEM MT', 240, '2026-12-14'),
          item('2024 One Piece CS Monkey D. Luffy Event Pack Vol.2 P-033 PSA 10', 90, '2026-12-13'),
          item('2017 Dragon Ball S Promos Judge Pack #P-033 Super Saiyan 3 Son Goku PSA 10', 224, '2026-12-12')
        ]);
        assert.deepEqual((await promo({ code: 'P-033', printing: 'Championship 2023' })).sales, [3093, 2750, 2800]);
        assert.deepEqual((await promo({ code: 'P-033', printing: 'CS 2023' })).sales, [3093, 2750, 2800]);
        const vol2 = await promo({ code: 'P-033', printing: 'Event Pack Vol. 2' });
        assert.deepEqual(vol2.sales, [450, 152]);
        assert.equal(reasonOf(vol2, 'CS 2023'), 'another printing (Championship)');
        assert.equal(reasonOf(vol2, 'CS Monkey'), 'Chinese card');
        const all = await promo({ code: 'P-033' });
        assert.equal(all.salesFound, 6);
        assert.equal(reasonOf(all, 'Dragon Ball'), 'does not say One Piece');
      });
      await test('a dear promo is not an outlier among its own printing', async () => {
        const flags = ['outlier'];
        sell([
          item('2026 One Piece EN Monkey.D.Luffy 4th Anniversary Event Winner #P-110 PSA 10', 256, '2026-12-19', { flags }),
          item('MONKEY D. LUFFY 2026 ONE PIECE RELEASE EVENT WINNER P-110 PROMO PSA 10', 250, '2026-12-18', { flags }),
          item("MONKEY D. LUFFY 2025 ONE PIECE DAY '25 P-110 PROMO PSA 10", 66, '2026-12-17'),
          item("MONKEY D. LUFFY 2025 ONE PIECE DAY '25 PROMO P-110 PSA 10", 64, '2026-12-16'),
          item('2025 One Piece Monkey D. Luffy #P-110 One Piece Day Promo PSA 10', 68, '2026-12-15'),
          item('Monkey D Luffy P-110 One Piece Day Promo PSA 10 RARE', 400, '2026-12-14', { flags })
        ]);
        assert.deepEqual((await promo({ code: 'P-110', printing: 'Winner' })).sales, [256, 250]);
        const day = await promo({ code: 'P-110', printing: 'One Piece Day' });
        assert.deepEqual(day.sales, [66, 64, 68]);
        assert.equal(reasonOf(day, 'RARE'), 'price far from the rest');
        const all = await promo({ code: 'P-110' });
        assert.deepEqual(all.sales, [66, 64, 68]);
        assert.ok(has(all, /One Piece Day \(4\), 4th Anniversary Winner \(1\), Winner \(1\)/));
      });
      await test('SP cards are found under every spelling, and French cards are left out', async () => {
        sell([
          item('2026 One Piece Roronoa Zoro Special Color of Supreme King Haki #EB04-007 PSA 10', 818, '2026-12-19'),
          item('2026 One Piece Roronoa Zoro Alt Art Color of Supreme King Haki #EB04-007 PSA 10', 820, '2026-12-18'),
          item('RORONOA ZORO ONE PIECE EB04-007 2026 ENGLISH SR HAKI SPCIAL ALTERNATE ART PSA 10', 592, '2026-12-17'),
          item('2026 One Piece OP17 Roronoa Zoro Haki Special Alt Art EB04-007 PSA 10 GEM MINT', 649, '2026-12-16'),
          item('CARTE ONE PIECE - RORONOA ZORO HAKI EB04-007 - OP17 - SP FR - PSA 10', 480, '2026-12-15'),
          item("One Piece Roronoa Zoro EB04-007 SR Alt Art Adventure on Kami's Island PSA 10 GEM", 84, '2026-12-14')
        ]);
        const zoro = extra => promo(Object.assign({ code: 'EB04-007', version: 'sp' }, extra));
        const plain = await zoro();
        assert.deepEqual(plain.sales, [818, 820, 592]);
        assert.equal(reasonOf(plain, 'CARTE'), 'French card');
        assert.equal(reasonOf(plain, 'OP17 Roronoa'), 'another set (OP17)');
        const op17 = await zoro({ printing: 'OP17' });
        assert.deepEqual(op17.sales, [818, 820, 592, 649]);
        assert.equal(reasonOf(op17, 'CARTE'), 'French card');
        assert.ok(has(op17, /3 of the sales used do not say OP17/));
        assert.deepEqual((await zoro({ version: 'sa' })).sales, [84]); // the alternate art of the same code is another card
      });
      await test('a double set code such as OP14-EB04 is one set', async () => {
        sell([
          item("Sengoku - OP07-046 (SP) Op07-046 Op14-Eb04: the Azure Sea's Seven Foil PSA 10", 113.62, '2026-12-15'),
          item('SENGOKU PSA 10 2026 ONE PIECE OP14-EB04 ENGLISH #OP07-046 SPECIAL ALT ART 7550', 67.29, '2026-12-12'),
          item('Sengoku OP07-046 SP OP15-EB04 PSA 10', 50, '2026-12-11'),
          item('Sengoku OP07-046 SP EB04 PSA 10', 51, '2026-12-10')
        ]);
        const sengoku = extra => promo(Object.assign({ code: 'OP07-046', version: 'sp' }, extra));
        const op14 = await sengoku({ printing: 'OP14' });
        assert.deepEqual(op14.sales, [113.62, 67.29]);
        assert.equal(reasonOf(op14, 'OP15-EB04'), 'another set (OP15-EB04)');
        assert.equal(reasonOf(op14, 'SP EB04'), 'another set (EB04)');
        assert.ok(!has(op14, /do(es)? not say OP14/));
        assert.deepEqual((await sengoku({ printing: 'OP14-EB04' })).sales, [113.62, 67.29]);
        assert.deepEqual((await sengoku({ printSet: 'OP-14' })).sales, [113.62, 67.29]); // how a set scan asks
        assert.equal(reasonOf(await sengoku(), 'Op14-Eb04'), 'another set (OP14-EB04)');
        sell([
          item('Roronoa Zoro EB04-007 SP OP17 PSA 10', 649, '2026-12-16'),
          item('Roronoa Zoro SP OP17 EB04-007 PSA 10', 650, '2026-12-15'), // a set and a card code, not a double code
          item('Roronoa Zoro EB04-007 SP OP15-EB04 PSA 10', 84, '2026-12-14')
        ]);
        const zoro = await promo({ code: 'EB04-007', version: 'sp', printing: 'OP17', refresh: true });
        assert.deepEqual(zoro.sales, [649, 650]);
        assert.equal(reasonOf(zoro, 'OP15-EB04'), 'another set (OP15-EB04)');
        assert.deepEqual((await promo({ code: 'EB04-007', version: 'sp' })).sales, [84]);
      });
      await test('a list that SoldComps cut off without saying so gets a warning', async () => {
        const list = (n, day) => Array.from({ length: n }, (x, k) => item(`One Piece Luffy OP13-001 ${k < 2 ? '3rd Anniversary Set' : 'Ichiban Kuji Promo'} PSA 10 no. ${k}`, 100, day(k)));
        const luffy = () => promo({ code: 'OP13-001', printing: '3rd Anniversary', refresh: true });
        sell(list(25, k => `2026-12-${21 - (k % 6)}`)); // 25 sales, all from the last five days
        const short = await luffy();
        assert.deepEqual([short.sales30, short.sales30IsMinimum, short.listCut, short.oldestSale], [2, true, true, '2026-12-16']);
        assert.ok(has(short, /sent 25 sales.*oldest from 2026-12-16.*cut off.*30-day count can be higher than 2/));
        assert.ok(has(short, /Only 2 sales of exactly this card since 2026-12-16/));
        assert.ok(!has(short, /in 90 days/));
        sell(list(22, k => (k < 20 ? '2026-12-10' : '2026-11-01'))); // cut, but the last 30 days are all there
        const month = await luffy();
        assert.deepEqual([month.sales30IsMinimum, month.listCut], [false, true]);
        assert.ok(has(month, /cut off/) && !has(month, /30-day count can be higher/));
        for (const whole of [list(21, k => (k < 20 ? '2026-12-10' : '2026-09-25')), list(19, () => '2026-12-20')]) {
          sell(whole); // reaches back far enough, or is too short to be a cut list
          const r90 = await luffy();
          assert.deepEqual([r90.sales30IsMinimum, r90.listCut], [false, false]);
          assert.ok(!has(r90, /cut off/) && has(r90, /Only 2 sales of exactly this card in 90 days/));
        }
        answer = () => ({ status: 200, body: { count: 140, returned: 3, items: list(3, () => '2026-12-20') } });
        assert.ok(has(await luffy(), /found 140 sales but sent the newest 3.*30-day count can be higher than 2/));
      });
      await test('the AI tool and the API take the printing', async () => {
        const tool = api.mcpTools().find(t => t.name === 'find_sold_prices');
        assert.equal(tool.inputSchema.properties.printing.type, 'string');
        assert.ok(api.openapi('http://x').paths['/api/sold'].get.parameters.some(p => p.name === 'printing'));
        const before = calls.length;
        assert.deepEqual((await api.callTool('find_sold_prices', { code: 'OP01-013', version: 'promo', printing: '1st Anniversary' })).sales, [300, 250, 275]);
        await assert.rejects(api.callTool('find_sold_prices', { code: 'OP01-013', version: 'promo', printing: 'promo' }), e => e.status === 400);
        assert.equal(calls.length, before);
      });
      await test('a refused key gives a plain message without the key', async () => {
        answer = () => ({ status: 401, body: { error: { code: 'unauthorized' } } });
        const e = await Sold.lookup(Object.assign({}, want, { refresh: true })).catch(x => x);
        assert.match(e.message, /refused the key/);
        assert.ok(!e.message.includes(KEY));
        const st = await Sold.status();
        assert.equal(st.keySet, true);
        assert.equal(st.keyWorks, false);
      });
      await test('the sales go straight into the hold check', async () => {
        const h = api.evaluate('hold', { sales: r.sales, sales30: r.sales30, ask: 180, rarity: 'sa', popular: true, released: '2024-03' });
        assert.ok(h.average > 0 && h.salesUsed === 4);
        assert.deepEqual(h.salesLeftOut, [334.68]); // far above the middle sale, as the outlier rule says
      });
      await test('the local server refuses lookups started by other websites', async () => {
        const srv = createServer();
        await new Promise(res => srv.listen(0, '127.0.0.1', res));
        try {
          const base = `http://127.0.0.1:${srv.address().port}`;
          const before = calls.length;
          const cross = await fetch(`${base}/api/sold?code=OP06-118`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
          assert.equal(cross.status, 403);
          assert.equal(calls.length, before);
          const promoCard = await (await fetch(`${base}/api/sold?code=OP01-013&version=promo&printing=1st%20Anniversary`)).json();
          assert.deepEqual(promoCard.sales, [300, 250, 275]);
          const bad = await fetch(`${base}/api/sold?code=Zoro`);
          assert.equal(bad.status, 400);
          assert.equal((await (await fetch(`${base}/api/sold/status`)).json()).keySet, true);
        } finally {
          srv.close();
        }
      });
    } finally {
      fs.rmSync(process.env.CARD_CALC_ENV, { force: true });
    }
  }

  console.log('\nSetup');
  await test('setup-mcp finds the paths on this computer', () => {
    const out = require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'setup-mcp.js')], { encoding: 'utf8' });
    assert.ok(out.includes(path.join(__dirname, 'mcp.js')), 'path to mcp.js');
    assert.ok(out.includes(process.execPath), 'path to node');
  });
  await test('the packed skill makes a report on its own', () => {
    const run = (file, args, cwd) => require('child_process').execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', cwd, env: { PATH: process.env.PATH } });
    run(path.join(__dirname, 'setup-skill.js'), [], __dirname);
    const away = path.join(tmp, 'skill');
    fs.cpSync(path.join(__dirname, 'dist', 'one-piece-card-report'), away, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'in.json'), JSON.stringify({ check: 'hold', card: HOLD, research: [{ side: 'for', text: 'Found.', source: 'Site' }] }));
    const r = JSON.parse(run(path.join(away, 'scripts', 'make_report.js'), [path.join(tmp, 'in.json'), path.join(tmp, 'out.html')], tmp));
    assert.equal(r.word, 'Hold it');
    assert.ok(fs.readFileSync(path.join(tmp, 'out.html'), 'utf8').includes('Found.'));
    assert.ok(fs.existsSync(path.join(away, 'references', 'fields.md')));
    const folder = path.join(tmp, 'own');
    const own = () => JSON.parse(run(path.join(away, 'scripts', 'make_report.js'), [path.join(tmp, 'in.json'), folder], tmp)).file;
    const [a, b] = [own(), own()];
    assert.ok(a !== b && [a, b].every(f => path.dirname(f) === folder && /^[a-z0-9-]+\.html$/.test(path.basename(f)) && fs.existsSync(f)));
  });

  console.log(`\nAll ${passed} checks passed.`);
})()
  .catch(e => {
    console.error(`\nFAIL ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
