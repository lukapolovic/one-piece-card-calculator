#!/usr/bin/env node
/* Checks the set scan: filter, prices, strategies, categories, PDF and the skills.
   Run: npm test   (fake sites and a made-up key: no network, no credits, nothing in your scans folder)
   fixtures/op06.json is the real OP-06 card list of 20 Dec 2026, with only the fields the filter needs. */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'card-scan-'));
for (const [k, v] of Object.entries({ SETTINGS: 'settings.json', REPORTS: 'reports', ENV: 'test.env', CACHE: 'cache', SCANS: 'scans' })) process.env[`CARD_CALC_${k}`] = path.join(tmp, v);
delete process.env.SOLDCOMPS_API_KEY;

const api = require('./api.js');
const Calc = require('./calc.js');
const Sets = require('./sets.js');
const Graph = require('./tcggraph.js');
const Scan = require('./scan.js');
const web = require('./web.js');
const { decodePng } = require('./pdf.js');
const { createServer } = require('./server.js');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`ok   ${name}`);
}

const KEY = 'sh_test_not_a_real_key_456';
const RATE = 0.93;
const TODAY = new Date(2026, 11, 21);
const ENTRIES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'op06.json'), 'utf8')).map(([id, name, rarity, price, set]) => ({
  card_image_id: id, card_set_id: id.replace(/_p\d+$/, ''), card_name: name, rarity, market_price: price, set_id: set, set_name: 'Wings of the Captain',
  card_image: `https://optcgapi.com/media/static/Card_Images/${id}.jpg`
}));

/* ---------- a small PNG, and the fake sites ---------- */

function png(w, h, type, pixel) {
  const chunk = (kind, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    return Buffer.concat([len, body, Buffer.alloc(4)]); // the reader does not check the CRC
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = type;
  const rows = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.from([0]), ...Array.from({ length: w }, () => Buffer.from(pixel)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const page = p => `<html><head><meta name="description" content="Card price: Cardmarket from €${p.from}, trend €${p.trend}, TCGplayer $${p.usd}, cheapest per language: English €${p.english}, Japanese €1.00, PSA 10 $${p.psa10}."></head>
  <body><p>7-day average €${p.trend}, 30-day €${p.avg30}</p><p>1,501 sold in the last year, all grades</p><script>var x = "30-day €999";</script></body></html>`;
// Zoro alt art is dear, most cards are cheap, a few sit in the raw flip band.
const PRICES = {
  'OP06-118_p1': { from: '64.99', trend: '67.54', usd: '70.00', english: '64.99', psa10: '252.56', avg30: '66.00' },
  'OP06-118_p2': { from: '1,850.00', trend: '2,185.00', usd: '2,300.00', english: '1,850.00', psa10: '3,760.00', avg30: '2,200.00' },
  'OP06-119_p1': { from: '17.00', trend: '21.47', usd: '22.00', english: '17.00', psa10: '60.00', avg30: '21.00' },
  'ST01-007_p3': { from: '10.00', trend: '15.02', usd: '165.82', english: '14.00', psa10: '312.00', avg30: '15.00' }
};
const CHEAP = { from: '1.00', trend: '2.00', usd: '2.20', english: '1.50', psa10: '25.00', avg30: '2.00' };

const seen = { sets: 0, graph: 0, sold: [], pictures: 0, other: [] };
let soldStatus = 200;
const reply = (status, body) => ({
  ok: status < 300, status, json: async () => body, text: async () => String(body),
  arrayBuffer: async () => { const b = Buffer.from(body); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); }
});
web.setFetch(async url => {
  const u = String(url);
  if (u.startsWith('https://api.frankfurter.dev/')) return reply(200, { date: '2026-12-18', rates: { EUR: RATE } });
  if (u.startsWith('https://optcgapi.com/api/')) {
    seen.sets++;
    return u.includes('/OP-06/') ? reply(200, ENTRIES) : reply(404, { error: 'not found' });
  }
  if (u.startsWith('https://optcgapi.com/media/')) {
    seen.pictures++;
    return reply(200, png(20, 28, 2, [200, 40, 40]));
  }
  if (u.startsWith('https://tcggraph.com/cards/op_')) {
    seen.graph++;
    const id = Object.keys(PRICES).find(k => u.endsWith('/' + Graph.pageId(k)));
    return reply(200, page(id ? PRICES[id] : CHEAP));
  }
  if (u.includes('soldcomps') && u.includes('/usage')) return reply(200, { plan: 'free', total_remaining: 1896, used: 104, limit: 2000 });
  if (u.includes('soldcomps') && u.includes('/sold')) {
    const code = new URL(u).searchParams.get('q').split(' ')[0];
    seen.sold.push(code);
    if (soldStatus !== 200) return reply(soldStatus, { error: { code: 'x' } });
    const items = [210, 205, 200, 215, 208].map((value, k) => ({ item_id: `${code}-${k}`, title: `One Piece ${code} Alternate Art PSA 10 Gem Mint`, sold_price: { value, currency: 'EUR' }, sold_at: `2026-12-${15 - k}`, flags: [], url: `https://www.ebay.de/itm/${k}` }));
    return reply(200, { count: 5, returned: 5, credits: { charged: 25, remaining: 1896 - 25 * seen.sold.length }, items });
  }
  seen.other.push(u);
  return reply(500, {});
});

const cardFile = id => JSON.parse(fs.readFileSync(path.join(tmp, 'scans', 'OP-06', 'cards', `${id}.json`), 'utf8'));
const s = () => api.settings();
const strategy = (list, id) => list.find(o => o.id === id);

(async () => {
  console.log('Filter');
  await test('set names are read in any spelling', () => {
    for (const v of ['OP-06', 'op06', 'OP 6', ' Op-6 ']) assert.equal(Sets.setId(v), 'OP-06');
    assert.equal(Sets.setId('prb1'), 'PRB-01');
    for (const v of ['', 'OP06-118', 'Wings', '../../etc', null]) assert.throws(() => Sets.setId(v), /must look like/);
  });
  await test('the version comes from the name and the code', () => {
    const v = (card_name, rarity = 'R', card_image_id = 'OP06-001') => Sets.versionOf({ card_name, rarity, card_image_id });
    assert.equal(v('Roronoa Zoro (Alternate Art)', 'SEC'), 'sa');
    assert.equal(v('Roronoa Zoro (Alternate Art) (Manga)', 'SEC'), 'manga');
    assert.equal(v('Rebecca (SP)'), 'sp');
    assert.equal(v('Nami (TR)'), 'tr');
    assert.equal(v('Monkey.D.Luffy (Gold)'), 'gold');
    assert.equal(v('Nami', 'C', 'OP06-001_p2'), 'sa'); // another artwork without a tag
    assert.equal(v('Hody Jones (035)', 'SR'), 'sr'); // a number only tells two cards apart
    assert.equal(v('Sanji', 'SEC'), 'sec');
    assert.equal(v('Eldorado'), 'other');
  });
  await test('OP-06 goes from 151 cards to 32', async () => {
    const r = await api.callTool('filter_set', { set: 'op06' });
    assert.deepEqual([r.set, r.total, r.kept, r.dropped], ['OP-06', 151, 32, 119]);
    assert.deepEqual(r.droppedByRarity, { L: 6, C: 45, UC: 30, SR: 10, R: 26, SEC: 2 });
    const c = JSON.parse(fs.readFileSync(path.join(tmp, 'scans', 'OP-06', 'candidates.json'), 'utf8'));
    assert.ok(c.kept.every(k => k.scarce) && c.dropped.every(d => d.why));
    assert.equal(c.kept.find(k => k.id === 'OP05-091_p2').reprintFrom, 'OP05');
  });
  await test('normal Secret and Super Rares stay only from the price floor up', () => {
    const cards = ENTRIES.map(e => Sets.card(e, { id: 'OP-06', name: 'x' }));
    const ids = floor => Sets.filter(cards, RATE, s(), floor).kept.filter(c => !c.scarce).map(c => c.id).sort();
    assert.deepEqual(ids(15), []);
    assert.deepEqual(ids(3), ['OP06-118', 'OP06-119']);
    const noPrice = Sets.filter([Object.assign({}, cards.find(c => c.id === 'OP06-119'), { tcgplayerUsd: null })], RATE, s());
    assert.equal(noPrice.kept.length, 1); // no price: kept to check, not silently dropped
  });
  await test('an unknown set gives a plain message', async () => {
    await assert.rejects(async () => api.callTool('filter_set', { set: 'OP-99' }), e => e instanceof api.ApiError && e.status === 404 && /no cards for OP-99/.test(e.message));
  });

  console.log('\nPrices');
  await test('reads the figures of a TCGGraph page', () => {
    const p = Graph.parse(page(PRICES['OP06-118_p2']));
    assert.deepEqual([p.trend, p.from, p.english, p.tcgplayerUsd, p.psa10IndexUsd, p.avg30, p.gradedSoldYear], [2185, 1850, 1850, 2300, 3760, 2200, 1501]);
    assert.equal(Graph.parse('<html></html>').trend, null);
    assert.equal(Graph.pageId('OP06-118_p1'), 'op_op06_118_p1');
    assert.equal(Graph.pageId('../x'), null);
  });

  console.log('\nStrategies and categories');
  const GOOD = { trend: 60, avg30: 60, raw: 60, sales: [210, 205, 200, 215, 208], sales30: 6, rarity: 'sa', popular: true, release: new Date(2024, 2, 15), reprint: 'none' };
  const judge = (c, today = TODAY) => { const o = Calc.options(c, s(), today); return Object.assign({ options: o }, Calc.category(o)); };
  await test('a strong card is worth buying, best strategy first', () => {
    const j = judge(GOOD);
    assert.equal(j.category, 'worth');
    assert.equal(j.best, 'gradehold');
    assert.deepEqual(j.also, ['hold', 'grade', 'slabflip']);
  });
  await test('without real sales no graded strategy is ever a yes', () => {
    for (const trend of [2, 20, 60, 400]) for (const index of [30, 120, 600, 5000]) for (const popular of [true, false, null]) for (const rarity of ['sa', 'sp', 'manga', 'sec']) {
      const j = judge(Object.assign({}, GOOD, { trend, avg30: trend, raw: trend, popular, rarity, sales: null, sales30: null, psa10Index: index }));
      for (const o of j.options) if (o.id !== 'rawflip') assert.notEqual(o.fit, 'yes', `${o.id} ${trend} ${index}`);
    }
    for (const n of [1, 2]) for (const o of judge(Object.assign({}, GOOD, { sales: GOOD.sales.slice(0, n) })).options) if (o.id !== 'rawflip') assert.notEqual(o.fit, 'yes', `${o.id} with ${n} sales`);
  });
  await test('"up to" is exactly where the single card check turns', () => {
    const j = judge(Object.assign({}, GOOD, { trend: 30, avg30: 30, raw: 30 }));
    const at = id => strategy(j.options, id).buyUpTo;
    assert.equal(api.evaluate('raw', { trend: 30, ask: at('rawflip') }).verdict, 'buy');
    assert.notEqual(api.evaluate('raw', { trend: 30, ask: at('rawflip') + 0.02 }).verdict, 'buy');
    assert.equal(api.evaluate('slab', { sales: GOOD.sales, sales30: 6, ask: at('slabflip') - 0.01 }).verdict, 'buy');
    assert.notEqual(api.evaluate('slab', { sales: GOOD.sales, sales30: 6, ask: at('slabflip') + 0.02 }).verdict, 'buy');
    const average = Calc.priceFrom(GOOD.sales, 6, s()).value;
    const grade = raw => api.evaluate('grade', { raw, rawValue: 30, psa10: average, sales30: 6 }).verdict;
    assert.equal(grade(at('grade') - 0.02), 'send');
    assert.notEqual(grade(at('grade') + 0.02), 'send');
  });
  await test('a new set waits, with the date to check again', () => {
    const j = judge(Object.assign({}, GOOD, { release: new Date(2026, 10, 25) }));
    const h = strategy(j.options, 'hold');
    assert.equal(h.fit, 'maybe');
    assert.equal(h.recheck, '2027-01-25');
  });
  await test('confirmed reprint, unpopular and cheap cards', () => {
    const reprint = judge(Object.assign({}, GOOD, { reprint: 'confirmed' }));
    assert.deepEqual([reprint.category, reprint.reason], ['skip', 'reprint']);
    assert.equal(strategy(judge(Object.assign({}, GOOD, { popular: false })).options, 'hold').fit, 'no');
    const unknown = strategy(judge(Object.assign({}, GOOD, { popular: null })).options, 'hold');
    assert.equal(unknown.fit, 'maybe'); // not checked is not the same as unpopular
    const cheap = { trend: 2, raw: 1.5, psa10Index: 25, rarity: 'sa', popular: false, release: GOOD.release };
    assert.deepEqual([judge(cheap).category, judge(cheap).reason], ['skip', 'cheap']);
    assert.equal(Calc.needsLookup(cheap, s()), false);
    assert.equal(Calc.needsLookup(Object.assign({}, cheap, { popular: true }), s()), true);
  });
  await test('when two markets disagree the higher raw price counts, and nothing is a sure yes', () => {
    const c = Scan.calcInput({ id: 'X', version: 'tr', name: 'Nami' }, { eurPerUsd: 1, cardmarket: { trend: 15, english: 14, avg30: 15, tcgplayerUsd: 165 } }, {});
    assert.deepEqual([c.rawUnsure, c.trend, c.raw, c.avg30], [true, 165, 165, null]);
    const j = judge(Object.assign({}, GOOD, { rawUnsure: true, trend: 30, raw: 30, avg30: null }));
    assert.equal(strategy(j.options, 'rawflip').fit, 'maybe');
    assert.equal(strategy(j.options, 'grade').fit, 'maybe');
  });

  console.log('\nA whole scan (fake sites, no credits used)');
  await test('steps in the wrong order say what to do first', async () => {
    await assert.rejects(async () => api.callTool('analyze_set', { set: 'OP-07' }), /not been filtered yet/);
    await assert.rejects(async () => api.callTool('make_set_summary', { set: 'OP-06' }), /Run analyze_set first/);
    assert.match((await api.callTool('set_scan_status', { set: 'OP-06' })).next, /Research the set/);
  });
  await test('research is matched to characters by name', async () => {
    assert.ok(Scan.sameCharacter('Monkey.D.Luffy', 'Luffy') && Scan.sameCharacter('Roronoa Zoro', 'zoro'));
    assert.ok(!Scan.sameCharacter('Nami', 'Kanami') && !Scan.sameCharacter('Nami', ''));
    const r = await api.callTool('save_set_research', { set: 'OP-06', released: '2024-03-15', popular: ['Zoro', 'Sanji', 'Nami'], notPopular: ['Hody Jones'], cards: { 'OP06-118_p1': { comment: 'My note.' } } });
    assert.ok(r.popularityStillUnknown.includes('Shanks') && !r.popularityStillUnknown.includes('Roronoa Zoro'));
    await assert.rejects(async () => api.callTool('save_set_research', { set: 'OP-06', released: 'soon' }), /released/);
    await assert.rejects(async () => api.callTool('save_set_research', { set: 'OP-06', reprint: 'maybe' }), /reprint/);
    const chars = JSON.parse(fs.readFileSync(path.join(tmp, 'scans', 'OP-06', 'candidates.json'), 'utf8')).kept.map(k => k.name);
    const popular = ['Roronoa Zoro', 'Sanji', 'Nami'];
    await api.callTool('save_set_research', { set: 'OP-06', popular, notPopular: [...new Set(chars)].filter(n => !popular.includes(n)) });
  });
  await test('the free pass prices every card, 12 a call, without SoldComps', async () => {
    const left = [];
    let r;
    do { r = await api.callTool('analyze_set', { set: 'OP-06' }); left.push(r.left); } while (r.left);
    assert.deepEqual(left, [20, 8, 0]);
    assert.equal(r.cards.length, 32);
    assert.equal(seen.graph, 32);
    assert.equal(seen.sold.length, 0);
    await api.callTool('analyze_set', { set: 'OP-06' });
    assert.equal(seen.graph, 32); // the same day again costs no page
  });
  await test('without a key, asking for sold prices says so', async () => {
    await assert.rejects(async () => api.callTool('analyze_set', { set: 'OP-06', lookups: 'needed' }), /No SoldComps key/);
  });
  fs.writeFileSync(process.env.CARD_CALC_ENV, `SOLDCOMPS_API_KEY=${KEY}\n`);
  let needed;
  await test('the status names the lookups, their cost, and tells the agent to ask first', async () => {
    const st = await api.callTool('set_scan_status', { set: 'OP-06' });
    needed = st.lookups.needed.map(x => x.id);
    assert.ok(needed.includes('OP06-118_p1') && needed.length < 32);
    assert.equal(st.lookups.creditsTypical, needed.length * 50);
    assert.equal(st.lookups.creditsLeft, 1896);
    assert.match(st.next, /^Ask the user before spending credits/);
    assert.equal(seen.sold.length, 0);
  });
  await test('out of credits stops at once and keeps what is done', async () => {
    soldStatus = 402;
    const r = await api.callTool('analyze_set', { set: 'OP-06', lookups: 'needed' });
    assert.equal(seen.sold.length, 1);
    assert.deepEqual([r.done, r.left], [0, needed.length]);
    assert.match(r.next, /^Stopped/);
    soldStatus = 200;
    seen.sold.length = 0;
  });
  await test('a failing lookup does not block the cards behind it', async () => {
    soldStatus = 500;
    const one = await api.callTool('analyze_set', { set: 'OP-06', lookups: [needed[0]] });
    assert.equal(one.failedLookups, 1);
    assert.match(one.next, /once more/);
    soldStatus = 200;
    seen.sold.length = 0;
    await Scan.analyzeSet({ set: 'OP-06', lookups: 'needed', max: 1, today: TODAY });
    assert.ok(!cardFile(needed[0]).prices.sold || cardFile(needed[0]).prices.sold.error); // it goes last
  });
  await test('when SoldComps is down it stops after three failures', async () => {
    soldStatus = 502;
    const before = seen.sold.splice(0);
    const r = await api.callTool('analyze_set', { set: 'OP-06', lookups: 'needed' });
    assert.equal(seen.sold.length, 3);
    assert.deepEqual([r.failedLookups, r.creditsUsed], [3, 0]);
    assert.match(r.next, /looks down/);
    soldStatus = 200;
    seen.sold.splice(0, Infinity, ...before); // keep the count of the real lookups
  });
  await test('a failed refresh keeps the sales it had', async () => {
    const id = 'OP06-009_p1'; // not one of the cards the screen picks
    const counted = seen.sold.slice();
    await api.callTool('analyze_set', { set: 'OP-06', lookups: [id] });
    const before = cardFile(id).prices.sold.sales;
    soldStatus = 502;
    await api.callTool('analyze_set', { set: 'OP-06', lookups: [id], ids: [id], refresh: true });
    assert.deepEqual(cardFile(id).prices.sold.sales, before);
    soldStatus = 200;
    seen.sold.splice(0, Infinity, ...counted);
  });
  await test('the paid pass looks up only those cards, each once', async () => {
    let r;
    do { r = await api.callTool('analyze_set', { set: 'OP-06', lookups: 'needed' }); } while (r.left);
    const codes = needed.map(id => id.replace(/_p\d+$/, ''));
    assert.deepEqual(seen.sold.slice().sort(), codes.slice().sort());
    await api.callTool('analyze_set', { set: 'OP-06', lookups: 'needed' });
    assert.equal(seen.sold.length, needed.length);
    assert.equal(cardFile('OP06-118_p1').category, 'worth');
    assert.equal(cardFile('OP06-118_p1').prices.sold.sales.length, 5);
    assert.match((await api.callTool('set_scan_status', { set: 'OP-06' })).next, /make_set_summary/);
  });
  let sum;
  await test('the summary sorts all 32 cards and writes reports for the first two categories', async () => {
    sum = await api.callTool('make_set_summary', { set: 'OP-06' });
    assert.equal(sum.worth.length + sum.explore.length + sum.skip.length, 32);
    assert.ok(sum.worth.some(x => x.id === 'OP06-118_p1' && x.buyUpTo > 0 && x.cheapestRawToday === 64.99));
    const files = fs.readdirSync(sum.reportFolder).map(f => f.replace('.html', ''));
    assert.deepEqual(files.sort(), [...sum.worth, ...sum.explore].map(x => x.id).filter(id => files.includes(id)).sort());
    assert.ok(sum.worth.every(x => files.includes(x.id)));
    assert.ok(fs.readFileSync(path.join(sum.reportFolder, 'OP06-118_p1.html'), 'utf8').includes('My note.'));
    assert.equal(sum.withoutPicture, 0);
  });
  await test('the PDF is whole: every object where the index says, and the pictures are in it', () => {
    const buf = fs.readFileSync(sum.file);
    const t = buf.toString('latin1');
    assert.ok(t.startsWith('%PDF-1.') && t.trimEnd().endsWith('%%EOF'));
    const at = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(t)[1]);
    assert.equal(t.slice(at, at + 4), 'xref');
    const n = Number(/^xref\s+0 (\d+)/.exec(t.slice(at))[1]);
    const rows = t.slice(at).match(/\d{10} \d{5} n/g);
    assert.equal(rows.length, n - 1);
    rows.forEach((r, k) => assert.ok(t.slice(Number(r.slice(0, 10))).startsWith(`${k + 1} 0 obj`), `object ${k + 1}`));
    assert.equal((t.match(/\/Subtype\s*\/Image/g) || []).length, 32);
    assert.equal((t.match(/\/Type\s*\/Page\b(?!s)/g) || []).length, sum.pages);
    assert.equal(seen.pictures, 32);
  });
  await test('a second summary uses the saved pictures', async () => {
    await api.callTool('make_set_summary', { set: 'OP-06' });
    assert.equal(seen.pictures, 32);
  });
  await test('the key is in none of the saved files, and only the known sites were asked', () => {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(tmp)) if (f !== process.env.CARD_CALC_ENV) assert.ok(!fs.readFileSync(f).includes(KEY), f);
    assert.deepEqual(seen.other, []);
  });
  await test('pictures: colours, grey, palette rules and see-through pixels on white', () => {
    assert.deepEqual([...decodePng(png(2, 2, 2, [10, 20, 30])).rgb.subarray(0, 3)], [10, 20, 30]);
    assert.deepEqual([...decodePng(png(2, 2, 0, [77])).rgb.subarray(0, 3)], [77, 77, 77]);
    assert.deepEqual([...decodePng(png(2, 2, 6, [10, 20, 30, 0])).rgb.subarray(0, 3)], [255, 255, 255]);
    assert.equal(decodePng(Buffer.from('not a picture, but long enough to look at')), null);
  });

  console.log('\nServer');
  const server = createServer();
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await test('set scans work over the API, but not when another website starts them', async () => {
      assert.equal((await (await fetch(`${base}/api/sets/OP-06/status`)).json()).kept, 32);
      const before = seen.sold.length;
      for (const step of ['filter', 'research', 'analyze', 'summary']) {
        const cross = await fetch(`${base}/api/sets/OP-06/${step}`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' }, body: '{"lookups":"needed","refresh":true}' });
        assert.equal(cross.status, 403, step);
        assert.equal((await fetch(`${base}/api/sets/OP-06/${step}`)).status, 405, step);
      }
      assert.equal(seen.sold.length, before);
      const own = await fetch(`${base}/api/sets/OP-06/analyze`, { method: 'POST', body: '{"lookups":"none"}' });
      assert.equal((await own.json()).left, 0);
      assert.equal((await fetch(`${base}/api/sets/OP-77/analyze`, { method: 'POST', body: '{}' })).status, 404);
    });
  } finally {
    server.close();
  }

  console.log('\nSkills');
  await test('four skills, each with a name, a description that fits, and tools that exist', () => {
    const tools = new Set(api.mcpTools().map(t => t.name));
    for (const name of ['one-piece-workflow', 'one-piece-set-filter', 'one-piece-card-report', 'one-piece-set-summary']) {
      const t = fs.readFileSync(path.join(__dirname, 'skill', name, 'SKILL.md'), 'utf8');
      const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(t);
      assert.equal(/^name: (.*)$/m.exec(head)[1], name);
      const d = /^description: (.*)$/m.exec(head)[1];
      assert.ok(d.length <= 1024 && !/[<>]/.test(d) && !/: /.test(d), `${name}: description`);
      for (const [, tool] of t.matchAll(/`((?:filter|save|analyze|set|make|check|find)_[a-z_]+)`/g)) assert.ok(tools.has(tool), `${name} names ${tool}`);
    }
  });
  await test('a packed skill scans on its own', () => {
    execFileSync(process.execPath, [path.join(__dirname, 'setup-skill.js')], { encoding: 'utf8', cwd: __dirname });
    const away = path.join(tmp, 'away');
    fs.mkdirSync(away);
    fs.cpSync(path.join(__dirname, 'dist', 'one-piece-set-summary'), path.join(away, 'skill'), { recursive: true });
    fs.cpSync(path.join(tmp, 'scans'), path.join(away, 'scans'), { recursive: true });
    fs.cpSync(path.join(tmp, 'cache'), path.join(away, 'cache'), { recursive: true }); // pictures are saved here, so nothing is fetched
    const r = JSON.parse(execFileSync(process.execPath, [path.join(away, 'skill', 'scripts', 'scan.js'), 'summary', 'OP-06'], { encoding: 'utf8', cwd: away, env: { PATH: process.env.PATH } }));
    assert.equal(fs.realpathSync(path.dirname(r.file)), fs.realpathSync(path.join(away, 'scans', 'OP-06')));
    assert.equal(r.worth.length, sum.worth.length);
  });

  console.log(`\nAll ${passed} checks passed.`);
})()
  .catch(e => {
    console.error(`\nFAIL ${e.message}\n${e.stack}`);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
