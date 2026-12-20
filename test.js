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
      for (const p of ['/api/raw', '/api/slab', '/api/hold', '/api/grade', '/api/batch', '/api/settings']) assert.ok(body.paths[p], p);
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
      assert.deepEqual(names, ['check_raw_card', 'check_slab_flip', 'check_slab_hold', 'check_grading', 'check_cards_batch', 'get_settings']);
    });
    await test('call check_raw_card', async () => {
      const r = (await mcp.call('tools/call', { name: 'check_raw_card', arguments: { trend: 30, ask: 22.5 } })).result;
      assert.equal(r.isError, false);
      assert.equal(r.structuredContent.verdict, 'buy');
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

  console.log('\nSetup');
  await test('setup-mcp finds the paths on this computer', () => {
    const out = require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'setup-mcp.js')], { encoding: 'utf8' });
    assert.ok(out.includes(path.join(__dirname, 'mcp.js')), 'path to mcp.js');
    assert.ok(out.includes(process.execPath), 'path to node');
  });

  console.log(`\nAll ${passed} checks passed.`);
})()
  .catch(e => {
    console.error(`\nFAIL ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
