/* Shared API layer for the One Piece card calculator.
   Checks input, runs the formulas in calc.js and shapes the answers.
   Used by server.js (REST API) and mcp.js (tools for AI assistants). */
'use strict';

const fs = require('fs');
const path = require('path');
const Calc = require('./calc.js');

const SETTINGS_FILE = process.env.CARD_CALC_SETTINGS || path.join(__dirname, 'settings.json');

class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/* ---------- small helpers ---------- */

const r2 = x => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const r1 = x => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const eur = x => (x < 0 ? '−' : '') + '€' + Math.abs(x).toFixed(2);
const signed = x => (x >= 0 ? '+' : '−') + '€' + Math.abs(x).toFixed(2);
const pct = x => Math.round(x * 100) + '%';
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
};

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') {
    return Number(v.trim().replace(/eur$/i, '').replace(/[€\s]/g, '').replace(',', '.'));
  }
  return NaN;
}

function num(input, key, { required = false, min = 0, max = Infinity, def } = {}) {
  const v = input[key];
  if (v == null || v === '') {
    if (required) throw new ApiError(`"${key}" is required`);
    return def;
  }
  const n = toNumber(v);
  if (!isFinite(n)) throw new ApiError(`"${key}" must be a number, got ${JSON.stringify(v)}`);
  if (n < min || n > max) throw new ApiError(`"${key}" must be between ${min} and ${max}`);
  return n;
}

function bool(input, key, def = false) {
  const v = input[key];
  if (v == null || v === '') return def;
  if (typeof v === 'boolean') return v;
  if (/^(true|1|yes)$/i.test(String(v))) return true;
  if (/^(false|0|no)$/i.test(String(v))) return false;
  throw new ApiError(`"${key}" must be true or false`);
}

const text = (input, key) => (input[key] == null ? '' : String(input[key]).trim().slice(0, 120));

function oneOf(input, key, list, def) {
  const v = input[key];
  if (v == null || v === '') return def;
  const s = String(v).toLowerCase();
  if (!list.includes(s)) throw new ApiError(`"${key}" must be one of: ${list.join(', ')}`);
  return s;
}

// "YYYY-MM" or "YYYY-MM-DD" as a local date
function date(input, key) {
  const v = input[key];
  if (v == null || v === '') return null;
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(String(v).trim());
  if (!m) throw new ApiError(`"${key}" must look like "2026-08" or "2026-08-15"`);
  const d = new Date(+m[1], +m[2] - 1, m[3] ? +m[3] : 1);
  if (d.getMonth() !== +m[2] - 1) throw new ApiError(`"${key}" is not a real date`);
  return d;
}

// Sales come as a JSON array, repeated query keys, or one string like "148;152;155".
function salesList(input) {
  let v = input.sales;
  if (v == null || v === '') throw new ApiError('"sales" is required: recent sold prices, most recent first');
  if (!Array.isArray(v)) v = String(v).split(/[;,|\s]+/);
  const list = v.filter(x => x != null && x !== '').map(x => {
    const n = toNumber(x);
    if (!isFinite(n) || n <= 0) throw new ApiError(`Every sale must be a price above 0, got ${JSON.stringify(x)}`);
    return n;
  });
  if (!list.length) throw new ApiError('"sales" needs at least one price');
  return list;
}

/* ---------- settings ---------- */

const SETTING_INFO = {
  budget: ['Monthly budget', 'EUR'],
  packs: ['Part of the budget for packs, for fun', 'EUR'],
  account: ['eBay.de account: "private" or "business"', ''],
  cmFee: ['Cardmarket fee', '% of sale'],
  rawMaxPct: ['Raw card: pay at most', '% of Cardmarket trend'],
  rawLow: ['Fast-selling raw cards from', 'EUR'],
  rawHigh: ['Fast-selling raw cards up to', 'EUR'],
  slabPctPrivate: ['Slab, private eBay account: pay at most', '% of last-5 average'],
  slabPctBusiness: ['Slab, business eBay account: pay at most', '% of last-5 average'],
  feeAbroad: ['eBay.de private account, buyer outside Germany', '%'],
  feeBiz: ['eBay.de business account fee', '%'],
  feeBizFixed: ['eBay.de business account fee per order', 'EUR'],
  shipCharged: ['Postage the buyer pays (eBay takes its fee on it too)', 'EUR'],
  packing: ['Your packing cost per shipped slab', 'EUR'],
  importPct: ['Extra on arrival for parcels from outside the EU', '%'],
  psaFee: ['PSA fee per card', 'EUR'],
  postTo: ['Postage to PSA per parcel', 'EUR'],
  postBack: ['Return postage from PSA per parcel', 'EUR'],
  batch: ['Cards per parcel to PSA', 'cards'],
  p10: ['Chance of a PSA 10', '%'],
  psa9Pct: ['A PSA 9 sells for', '% of raw price'],
  target: ['Profit wanted before you grade', '% of total cost'],
  drop: ['Stress test: price fall before you sell', '%'],
  minutes: ['Work per traded slab', 'minutes'],
  minHourly: ['Stop trading below', 'EUR an hour'],
  holdSales: ['Hold only with at least this many sales in 30 days', 'sales'],
  sellSales: ['Hard to sell below this many sales a month', 'sales'],
  waitMonths: ['Wait after a set comes out', 'months'],
  holdYears: ['Sell holding cards after', 'years']
};

function checkSettings(o, where = 'settings') {
  if (o == null) return {};
  if (typeof o !== 'object' || Array.isArray(o)) throw new ApiError(`${where} must be a JSON object`);
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (!(k in Calc.DEFAULTS)) throw new ApiError(`Unknown setting "${k}" in ${where}. Known: ${Object.keys(Calc.DEFAULTS).join(', ')}`);
    if (k === 'account') {
      if (v !== 'private' && v !== 'business') throw new ApiError('Setting "account" must be "private" or "business"');
      out[k] = v;
      continue;
    }
    const n = toNumber(v);
    if (!isFinite(n) || n < 0) throw new ApiError(`Setting "${k}" must be a number of 0 or more`);
    if ((k === 'batch' || k === 'p10') && n < 1) throw new ApiError(`Setting "${k}" must be at least 1`);
    if (['cmFee', 'feeAbroad', 'feeBiz'].includes(k) && n >= 100) throw new ApiError(`Setting "${k}" must be below 100`);
    if (k === 'p10' && n > 100) throw new ApiError('Setting "p10" must be 100 or less');
    out[k] = n;
  }
  return out;
}

function readSettingsFile() {
  let raw;
  try {
    raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try {
    return checkSettings(JSON.parse(raw), 'settings.json');
  } catch (e) {
    throw new ApiError(`settings.json has a problem: ${e.message}. Fix it or delete it to go back to the plan defaults.`, 500);
  }
}

// Plan defaults, then settings.json, then this request's overrides.
const settings = overrides => Object.assign({}, Calc.DEFAULTS, readSettingsFile(), checkSettings(overrides));

function settingsInfo() {
  const s = settings();
  const pot = (s.budget - s.packs) / 2;
  return {
    settings: s,
    changedFromPlan: Object.keys(readSettingsFile()),
    derived: { gradingCostPerCard: r2(Calc.gradeCost(s)), tradingPotPerMonth: r2(pot), holdingPotPerMonth: r2(pot) },
    descriptions: Object.fromEntries(Object.entries(SETTING_INFO).map(([k, [d, u]]) => [k, { description: d, unit: u, planDefault: Calc.DEFAULTS[k] }]))
  };
}

// replace = true: the body becomes the whole saved file. Otherwise it is merged in.
function saveSettings(body, replace) {
  const next = Object.assign(replace ? {} : readSettingsFile(), checkSettings(body));
  for (const k of Object.keys(next)) if (next[k] === Calc.DEFAULTS[k]) delete next[k];
  if (Object.keys(next).length) fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2) + '\n');
  else resetSettings();
  return settingsInfo();
}

function resetSettings() {
  try {
    fs.unlinkSync(SETTINGS_FILE);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return settingsInfo();
}

/* ---------- the four checks ---------- */

const VERDICTS = {
  raw: { yes: ['buy', 'Buy'], maybe: ['haggle', 'Haggle'], no: ['pass', 'Pass'] },
  slab: { yes: ['buy', 'Buy'], maybe: ['haggle', 'Haggle'], no: ['pass', 'Pass'] },
  hold: { yes: ['hold', 'Hold it'], maybe: ['check', 'Check'], no: ['skip', 'Skip'] },
  grade: { yes: ['send', 'Send it'], maybe: ['borderline', 'Borderline'], no: ['dont_send', "Don't send"] }
};

function raw(input, s) {
  const i = {
    name: text(input, 'name'),
    trend: num(input, 'trend', { required: true, min: 0.01 }),
    ask: num(input, 'ask', { required: true, min: 0.01 }),
    ship: num(input, 'ship', { def: 0 })
  };
  const r = Calc.raw(i, s);
  const [verdict, label] = VERDICTS.raw[r.verdict];
  const warnings = [];
  if (!r.inBand) warnings.push(`Trend price is outside the ${s.rawLow}–${s.rawHigh} EUR band that sells fastest.`);
  if (r.margin < 0.1) warnings.push('You would keep less than 10% of the sale price, the goal in your plan.');
  const summary = verdict === 'buy'
    ? `${label}: you pay ${eur(r.cost)}, ${pct(r.share)} of trend, inside the ${s.rawMaxPct}% rule. Profit ${signed(r.profit)} if it sells at trend.`
    : `${label}: pay at most ${eur(r.maxPay)} (${s.rawMaxPct}% of trend), so offer ${eur(r.maxAsk)}${i.ship ? ' plus postage' : ''}. At the asking price the profit would be ${signed(r.profit)}.`;
  return {
    type: 'raw', name: i.name || null, verdict, label, summary,
    maxPay: r2(r.maxPay), maxAsk: r2(r.maxAsk), youPay: r2(r.cost), shareOfTrendPct: r1(r.share * 100),
    profit: r2(r.profit), keepPct: r1(r.margin * 100), breakEvenSale: r2(r.breakEven), inFastBand: r.inBand,
    warnings
  };
}

function slabInput(input) {
  const all = salesList(input);
  const n30 = num(input, 'sales30', { def: null, max: 100000 });
  return {
    name: text(input, 'name'),
    grade: text(input, 'grade'),
    all,
    sales: all.slice(0, 5),
    ask: num(input, 'ask', { required: true, min: 0.01 }),
    ship: num(input, 'ship', { def: 0 }),
    outside: bool(input, 'outsideEU'),
    sales30: n30 == null ? null : n30
  };
}
const fullName = i => [i.name, i.grade].filter(Boolean).join(' ') || null;

function slab(input, s) {
  const i = slabInput(input);
  const r = Calc.slab(i, s);
  const usual = Calc.channel(Calc.mainChannel(s), s);
  const [verdict, label] = VERDICTS.slab[r.verdict];
  const warnings = [];
  if (r.n < 5) warnings.push(`Only ${r.n} sale${r.n === 1 ? '' : 's'} given. The rule uses the last five.`);
  if (i.all.length > 5) warnings.push('Only the first five sales were used (most recent first).');
  if (r.slow) warnings.push(`Fewer than ${s.sellSales} sales a month: hard to sell.`);
  if (i.sales30 == null) warnings.push('sales30 not given, so how fast it sells was not checked.');
  if (i.outside) warnings.push(`Import adds ${s.importPct}%. Buy from EU sellers where you can.`);
  if (r.hourly < s.minHourly) warnings.push(`Under ${eur(s.minHourly)} an hour of work.`);
  warnings.push('Check the cert number on psacard.com, compare the photos, and pay only with buyer protection.');
  const summary = verdict === 'buy'
    ? `${label}: you pay ${eur(r.cost)}, at most ${eur(r.maxPay)} allowed (${r.pct}% of the ${eur(r.value)} average). Profit ${signed(r.profit)} via ${usual.short}.`
    : `${label}: pay at most ${eur(r.maxPay)} (${r.pct}% of the ${eur(r.value)} average), so the asking price must come down to ${eur(r.maxAsk)}${i.ship ? ' plus postage' : ''}. At this price the profit would be ${signed(r.profit)} via ${usual.short}.`;
  return {
    type: 'slab', name: fullName(i), verdict, label, summary,
    average: r2(r.value), salesUsed: r.n, youPay: r2(r.cost), maxPay: r2(r.maxPay), maxPct: r.pct, maxAsk: r2(r.maxAsk),
    usualChannel: usual.name, profit: r2(r.profit), keepPct: r1(r.margin * 100),
    priceFallPct: s.drop, profitIfPriceFalls: r2(r.dropProfit), perHour: r2(r.hourly),
    byChannel: r.rows.map(x => ({ channel: x.id, name: x.name, usual: x.main, youKeep: r2(x.keep), profit: r2(x.profit) })),
    warnings
  };
}

function hold(input, s) {
  const i = slabInput(input);
  Object.assign(i, {
    rarity: oneOf(input, 'rarity', ['manga', 'sp', 'sa', 'sr', 'other'], ''),
    popular: bool(input, 'popular'),
    release: date(input, 'released'),
    psa9: num(input, 'psa9', { def: 0 }),
    years: Math.round(num(input, 'years', { def: s.holdYears, min: 1, max: 10 })),
    saved: num(input, 'saved', { def: 0 }),
    custom: num(input, 'customRate', { def: null, min: -100, max: 1000 })
  });
  const r = Calc.hold(i, s, today());
  const [verdict, label] = VERDICTS.hold[r.verdict];
  const sellBy = today();
  sellBy.setFullYear(sellBy.getFullYear() + r.years);
  const failed = r.checks.filter(c => c.ok === false).map(c => c.label);
  const open = r.checks.filter(c => c.ok == null).map(c => c.label);
  const summary = verdict === 'hold'
    ? `${label}: passes all ${r.checks.length} hold rules. Sell when the average reaches ${eur(r.target)}, when sales drop below ${s.sellSales} a month, or by ${ymd(sellBy)}.`
    : verdict === 'check'
      ? `${label}: no rule fails, but these could not be checked: ${open.join('; ')}.`
      : `${label}: fails ${failed.length} hold rule${failed.length > 1 ? 's' : ''}: ${failed.join('; ')}.`;
  const warnings = [];
  if (r.nine != null && r.nine <= 0.6) warnings.push(`A PSA 9 costs ${pct(r.nine)} of this slab: consider the 9 to save money.`);
  if (r.n < 5) warnings.push(`Only ${r.n} sale${r.n === 1 ? '' : 's'} given. The rules use the last five.`);
  return {
    type: 'hold', name: fullName(i), verdict, label, summary,
    average: r2(r.value), youPay: r2(r.cost),
    rules: r.checks.map(c => ({ rule: c.label, pass: c.ok })),
    sellWhenAverageReaches: r2(r.target), sellIfSalesPerMonthBelow: s.sellSales, sellBy: ymd(sellBy),
    holdingPotPerMonth: r2(r.pot), monthsToSave: r.months,
    psa9SharePct: r.nine == null ? null : r1(r.nine * 100),
    years: r.years,
    scenarios: r.scen.map(x => ({ name: x.name, yearlyChangePct: x.rate, valueThen: r2(x.future), profit: r2(x.profit), returnPct: r1(x.roi * 100) })),
    note: 'Scenarios, not forecasts. Each one sells via your usual eBay channel. In the index the best card rose 607% and the worst fell 62% in the same 12 months.',
    warnings
  };
}

function grade(input, s) {
  const i = {
    name: text(input, 'name'),
    raw: num(input, 'raw', { required: true, min: 0.01 }),
    psa10: num(input, 'psa10', { required: true, min: 0.01 }),
    psa9: num(input, 'psa9', { def: 0 }),
    p10: num(input, 'chance10', { def: s.p10, min: 1, max: 100 }),
    cost: num(input, 'cost', { def: 0 }),
    channel: oneOf(input, 'channel', ['auto', 'person', 'de', 'abroad', 'biz'], 'auto')
  };
  const send = date(input, 'sendDate') || today();
  const r = Calc.grade(i, s);
  const [from, to] = Calc.readyWindow(send);
  const [verdict, label] = VERDICTS.grade[r.verdict];
  const summary = verdict === 'send'
    ? `${label}: expected profit ${signed(r.profit)} (${pct(r.margin)} on all costs). A PSA 10 must sell above ${eur(r.sendAbove)} for ${s.target}% profit; yours sells for ${eur(i.psa10)}.`
    : verdict === 'borderline'
      ? `${label}: expected profit ${signed(r.profit)}. A PSA 10 at ${eur(i.psa10)} is above the ${eur(r.breakEven)} break-even but below ${eur(r.sendAbove)}, where you would make ${s.target}%.`
      : `${label}: a PSA 10 at ${eur(i.psa10)} is below the ${eur(r.breakEven)} break-even. Expected profit ${signed(r.profit)}.`;
  const warnings = ['Your money is locked for about five months while the card is at PSA.'];
  if (!(i.psa9 > 0)) warnings.push(`PSA 9 price not given: assumed ${s.psa9Pct}% of the raw price (${eur(r.s9)}).`);
  return {
    type: 'grade', name: i.name || null, verdict, label, summary,
    expectedProfit: r2(r.profit), expectedProfitPct: r1(r.margin * 100),
    breakEvenPsa10: r2(r.breakEven), sendOnlyIfPsa10Above: r2(r.sendAbove),
    ifPsa10: { chancePct: r1(r.p * 100), salePrice: r2(i.psa10), profit: r2(r.if10) },
    ifPsa9: { chancePct: r1((1 - r.p) * 100), salePrice: r2(r.s9), profit: r2(r.if9) },
    gradingCost: r2(r.cost), totalCost: r2(r.total), vsSellingRawNow: r2(r.vsRaw),
    sellVia: r.channel.name, backFromPsa: { from: ymd(from), to: ymd(to) },
    warnings
  };
}

const CHECKS = { raw, slab, hold, grade };

// `base` is a full settings object; `input.settings` can override it for this item.
function run(type, input, base) {
  if (!CHECKS[type]) throw new ApiError(`Unknown type ${JSON.stringify(type)}. Use one of: raw, slab, hold, grade`);
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw new ApiError('Input must be a JSON object');
  const s = input.settings ? Object.assign({}, base, checkSettings(input.settings)) : base;
  return CHECKS[type](input, s);
}

const evaluate = (type, input) => run(type, input, settings());

function batch(body) {
  if (body == null || typeof body !== 'object' || !Array.isArray(body.items)) {
    throw new ApiError('Send {"items": [ {"type": "raw" | "slab" | "hold" | "grade", ...fields}, ... ]}');
  }
  if (!body.items.length || body.items.length > 200) throw new ApiError('"items" must hold 1 to 200 cards');
  const base = settings(body.settings);
  const results = body.items.map((item, index) => {
    try {
      return Object.assign({ index, ok: true }, run(item && item.type, item, base));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      return { index, ok: false, type: (item && item.type) || null, name: (item && item.name) || null, error: e.message };
    }
  });
  const verdicts = {};
  for (const r of results) if (r.ok) verdicts[r.verdict] = (verdicts[r.verdict] || 0) + 1;
  return { count: results.length, failed: results.filter(r => !r.ok).length, verdicts, results };
}

/* ---------- descriptions for AI tools and OpenAPI ---------- */

const P = {
  name: { type: 'string', description: 'Card name or code, e.g. "OP05-119 Luffy". Optional, echoed back.' },
  settings: { type: 'object', description: 'Optional. Overrides settings for this call only, e.g. {"account": "business"}. Keys: see GET /api/settings.' }
};
const money = d => ({ type: 'number', minimum: 0, description: `${d} In EUR.` });
const slabProps = {
  name: P.name,
  grade: { type: 'string', description: 'Grade, e.g. "PSA 10". Optional, echoed back.' },
  sales: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, description: 'Recent SOLD prices (not asking prices) of this card in this grade, in EUR, most recent first. Only the first five are used.' },
  ask: money('Asking price of the slab.'),
  ship: money('Postage you pay to get it. Default 0.'),
  outsideEU: { type: 'boolean', description: 'True if the seller is outside the EU (Japan, USA...): adds import costs, 25% by default.' },
  sales30: { type: 'integer', minimum: 0, description: 'How many of this card in this grade sold in the last 30 days. Used to check how fast it sells.' },
  settings: P.settings
};

const SCHEMAS = {
  raw: {
    tool: 'check_raw_card',
    description: 'Should I buy this raw (ungraded) One Piece card to resell on Cardmarket? Pays at most 75% of the Cardmarket trend price and returns buy, haggle or pass with the profit.',
    properties: { name: P.name, trend: money('Cardmarket trend price.'), ask: money('Asking price.'), ship: money('Postage you pay to get it. Default 0.'), settings: P.settings },
    required: ['trend', 'ask']
  },
  slab: {
    tool: 'check_slab_flip',
    description: 'Should I buy this graded One Piece slab to resell soon? Pays at most 80% (73% with an eBay business account) of the average of the last five sales and returns buy, haggle or pass with the profit for each way to sell.',
    properties: slabProps,
    required: ['sales', 'ask']
  },
  hold: {
    tool: 'check_slab_hold',
    description: 'Should I buy this graded One Piece slab to hold for 1 to 3 years, and what could it return? Checks the hold rules (scarce version, popular character, enough sales, set out 2+ months, fair price) and gives price scenarios, not forecasts. Returns hold, check or skip.',
    properties: Object.assign({}, slabProps, {
      rarity: { type: 'string', enum: ['manga', 'sp', 'sa', 'sr', 'other'], description: 'manga = manga rare, sp = SP card, sa = special art or parallel, sr = super rare or lower, other.' },
      popular: { type: 'boolean', description: 'True if the character is popular.' },
      released: { type: 'string', description: 'When the card\'s set came out: "YYYY-MM" or "YYYY-MM-DD".' },
      psa9: money('What a PSA 9 of the same card sells for. Optional.'),
      years: { type: 'integer', minimum: 1, maximum: 10, description: 'Years to hold. Default 3.' },
      saved: money('Already saved in the holding pot. Default 0.'),
      customRate: { type: 'number', description: 'Optional extra scenario: your own guess of the yearly price change in %, e.g. 10 or -15.' }
    }),
    required: ['sales', 'ask']
  },
  grade: {
    tool: 'check_grading',
    description: 'Is it worth sending this raw One Piece card to PSA for grading? Weighs the chance of a PSA 10 or 9 against the card price plus grading cost. Returns send, borderline or dont_send with the break-even PSA 10 price.',
    properties: {
      name: P.name,
      raw: money('Raw card price: what you paid or its trend price.'),
      psa10: money('What a PSA 10 of this card sells for (recent sold average).'),
      psa9: money('What a PSA 9 sells for. Default: 90% of the raw price.'),
      chance10: { type: 'number', minimum: 1, maximum: 100, description: 'Chance of a PSA 10 in %. Default 87. Lower it for worn or off-centre cards.' },
      cost: money('Grading cost per card. Default: PSA fee plus postage both ways for 5 cards, about 42 EUR.'),
      channel: { type: 'string', enum: ['auto', 'person', 'de', 'abroad', 'biz'], description: 'Where the slab would be sold. auto = usual eBay channel; person = in person; de = eBay.de private, buyer in Germany; abroad = eBay.de private, buyer elsewhere; biz = eBay.de business account.' },
      sendDate: { type: 'string', description: 'Date you send it, "YYYY-MM-DD". Default today.' },
      settings: P.settings
    },
    required: ['raw', 'psa10']
  }
};

const BATCH_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array', minItems: 1, maxItems: 200,
      description: 'Cards to check. Each item has "type" (raw, slab, hold or grade) plus the fields of that check.',
      items: { type: 'object', properties: { type: { type: 'string', enum: ['raw', 'slab', 'hold', 'grade'] } }, required: ['type'] }
    },
    settings: P.settings
  },
  required: ['items']
};

const objectSchema = sch => ({ type: 'object', properties: sch.properties, required: sch.required });

function mcpTools() {
  const tools = Object.values(SCHEMAS).map(sch => ({ name: sch.tool, description: sch.description, inputSchema: objectSchema(sch) }));
  tools.push({
    name: 'check_cards_batch',
    description: 'Check up to 200 One Piece cards in one call. Each item has "type": raw, slab (flip), hold or grade, plus the fields of that check. Faster than one call per card.',
    inputSchema: BATCH_SCHEMA
  });
  tools.push({
    name: 'get_settings',
    description: 'Show the rules and fees the calculator uses (eBay account type, fees, grading cost, budget) and what each one means.',
    inputSchema: { type: 'object', properties: {} }
  });
  return tools;
}

const TOOL_TYPES = Object.fromEntries(Object.entries(SCHEMAS).map(([type, sch]) => [sch.tool, type]));
const isTool = name => name in TOOL_TYPES || name === 'check_cards_batch' || name === 'get_settings';

function callTool(name, args) {
  if (name === 'get_settings') return settingsInfo();
  if (name === 'check_cards_batch') return batch(args);
  if (TOOL_TYPES[name]) return evaluate(TOOL_TYPES[name], args || {});
  throw new ApiError(`Unknown tool ${JSON.stringify(name)}`);
}

const ABOUT = 'Checks whether a One Piece TCG card is worth buying, grading or holding, using the owner\'s trading plan (20 Dec 2026). All money is in EUR, before tax. It does no price lookups: send recent SOLD prices from eBay.de and the Cardmarket trend price. Answers are calculations, not financial advice.';

function index() {
  return {
    name: 'One Piece card calculator API',
    about: ABOUT,
    endpoints: [
      ...Object.entries(SCHEMAS).map(([type, sch]) => ({ method: 'GET or POST', path: `/api/${type}`, does: sch.description, required: sch.required })),
      { method: 'POST', path: '/api/batch', does: 'Check up to 200 cards at once: {"items": [{"type": "raw", "trend": 30, "ask": 22.5}, ...]}' },
      { method: 'GET', path: '/api/settings', does: 'Rules and fees in use, with descriptions.' },
      { method: 'PATCH', path: '/api/settings', does: 'Change some settings, e.g. {"account": "business"}. Saved in settings.json.' },
      { method: 'DELETE', path: '/api/settings', does: 'Go back to the plan defaults.' },
      { method: 'GET', path: '/openapi.json', does: 'OpenAPI 3.1 description of this API, for AI tools.' }
    ],
    examples: [
      'GET /api/raw?trend=30&ask=22.50',
      'GET /api/slab?sales=148;152;155;145;150&ask=115&ship=5&sales30=6',
      'POST /api/grade  {"raw": 30, "psa10": 110}'
    ]
  };
}

function openapi(serverUrl) {
  const error = { description: 'Bad input. The message says what to fix.', content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } } } } } };
  const ok = { description: 'Verdict, summary and figures', content: { 'application/json': { schema: { type: 'object' } } } };
  const paths = {};
  for (const [type, sch] of Object.entries(SCHEMAS)) {
    paths[`/api/${type}`] = {
      post: {
        operationId: sch.tool, summary: sch.description,
        requestBody: { required: true, content: { 'application/json': { schema: objectSchema(sch) } } },
        responses: { 200: ok, 400: error }
      }
    };
  }
  paths['/api/batch'] = {
    post: {
      operationId: 'check_cards_batch', summary: 'Check up to 200 cards in one call.',
      requestBody: { required: true, content: { 'application/json': { schema: BATCH_SCHEMA } } },
      responses: { 200: ok, 400: error }
    }
  };
  paths['/api/settings'] = {
    get: { operationId: 'get_settings', summary: 'Rules and fees in use, with descriptions.', responses: { 200: ok } },
    patch: {
      operationId: 'update_settings', summary: 'Change some settings; saved in settings.json.',
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', description: 'Any keys from GET /api/settings' } } } },
      responses: { 200: ok, 400: error }
    },
    delete: { operationId: 'reset_settings', summary: 'Go back to the plan defaults.', responses: { 200: ok } }
  };
  return {
    openapi: '3.1.0',
    info: { title: 'One Piece card calculator', version: require('./package.json').version, description: ABOUT },
    servers: [{ url: serverUrl }],
    paths
  };
}

module.exports = { ApiError, evaluate, batch, settings, settingsInfo, saveSettings, resetSettings, mcpTools, callTool, isTool, index, openapi, ABOUT, SETTINGS_FILE };
