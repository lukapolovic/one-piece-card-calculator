/* Shared API layer for the One Piece card calculator.
   Checks input, runs the formulas in calc.js and shapes the answers.
   Used by server.js (REST API) and mcp.js (tools for AI assistants). */
'use strict';

const fs = require('fs');
const path = require('path');
const Calc = require('./calc.js');
const Report = require('./report.js');
const Sold = require('./soldcomps.js');

const SETTINGS_FILE = process.env.CARD_CALC_SETTINGS || path.join(__dirname, 'settings.json');

const REPORTS_DIR = process.env.CARD_CALC_REPORTS || path.join(__dirname, 'reports');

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
  holdYears: ['Sell holding cards after', 'years'],
  outlierPct: ['Leave out a sale this far above the middle sale (0 = keep all)', '%'],
  spikePct: ['Warn when prices just moved by more than', '%'],
  supplyMonths: ['Warn when the cards for sale would take longer to sell than', 'months'],
  swingPrice: ['Grading cases: slab prices lower or higher by', '%'],
  swingChance: ['Grading cases: chance of a 10 lower or higher by', 'points'],
  bgsFee: ['Beckett fee per card', 'EUR'],
  bgs10: ['Chance of a Beckett 10 (Pristine or Black Label)', '%']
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
    if (['p10', 'bgs10', 'swingPrice', 'swingChance'].includes(k) && n > 100) throw new ApiError(`Setting "${k}" must be 100 or less`);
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
  const pot = Calc.monthlyPot(s);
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

const count = (input, key) => num(input, key, { def: null, max: 1000000 });
const reprint = input => oneOf(input, 'reprint', ['none', 'rumour', 'confirmed'], '');
const unconfirmed = input => bool(input, 'unconfirmed');
const VERSION_IDS = Calc.VERSIONS.map(v => v.id);
// How far to trust the average, for the answer.
const priceInfo = r => ({
  priceRange: { low: r2(r.price.low), high: r2(r.price.high) },
  priceConfidence: r.price.confidence,
  salesLeftOut: r.price.dropped.map(r2),
  monthsOfSupply: r1(r.supply)
});

const VERDICTS = {
  raw: { yes: ['buy', 'Buy'], maybe: ['haggle', 'Haggle'], no: ['pass', 'Pass'] },
  slab: { yes: ['buy', 'Buy'], maybe: ['haggle', 'Haggle'], no: ['pass', 'Pass'] },
  hold: { yes: ['hold', 'Hold it'], maybe: ['check', 'Check'], no: ['skip', 'Skip'] },
  grade: { yes: ['send', 'Send it'], maybe: ['borderline', 'Borderline'], no: ['dont_send', "Don't send"] }
};

// [verdict, label, is it good news?]. A good verdict on an unconfirmed price has to wait.
const judge = (type, r) => (r.unsure ? ['check_price', Calc.CHECK_PRICE, true] : [...VERDICTS[type][r.verdict], r.verdict === 'yes']);
const waits = r => (r.unsure ? ' The price is not confirmed, so check it before you pay.' : '');

function rawInput(input) {
  return {
    name: text(input, 'name'),
    trend: num(input, 'trend', { required: true, min: 0.01 }),
    ask: num(input, 'ask', { required: true, min: 0.01 }),
    ship: num(input, 'ship', { def: 0 }),
    fees: num(input, 'fees', { def: 0 }),
    avg30: num(input, 'avg30', { def: 0 }),
    release: date(input, 'released'),
    reprint: reprint(input),
    unconfirmed: unconfirmed(input)
  };
}

function raw(input, s) {
  const i = rawInput(input);
  const r = Calc.raw(i, s, today());
  const [verdict, label, good] = judge('raw', r);
  const warnings = [];
  if (!r.inBand) warnings.push(`Trend price is outside the ${s.rawLow}–${s.rawHigh} EUR band that sells fastest.`);
  if (r.margin < 0.1) warnings.push('You would keep less than 10% of the sale price, the goal in your plan.');
  warnings.push(...r.flags, Calc.SAME);
  const summary = good
    ? `${label}: you pay ${eur(r.cost)}, ${pct(r.share)} of trend, inside the ${s.rawMaxPct}% rule. Profit ${signed(r.profit)} if it sells at trend.`
    : `${label}: pay at most ${eur(r.maxPay)} (${s.rawMaxPct}% of trend), ${offer(r.maxAsk, i, 'so offer')}. At the asking price the profit would be ${signed(r.profit)}.`;
  return {
    type: 'raw', name: i.name || null, verdict, label, summary: summary + waits(r), priceConfirmed: !i.unconfirmed,
    maxPay: r2(r.maxPay), maxAsk: r2(r.maxAsk), youPay: r2(r.cost), shareOfTrendPct: r1(r.share * 100),
    profit: r2(r.profit), keepPct: r1(r.margin * 100), breakEvenSale: r2(r.breakEven), inFastBand: r.inBand,
    warnings
  };
}

function slabInput(input) {
  const all = salesList(input);
  return {
    name: text(input, 'name'),
    grade: text(input, 'grade'),
    all,
    sales: all.slice(0, 5),
    ask: num(input, 'ask', { required: true, min: 0.01 }),
    ship: num(input, 'ship', { def: 0 }),
    fees: num(input, 'fees', { def: 0 }),
    outside: bool(input, 'outsideEU'),
    sales30: count(input, 'sales30'),
    listed: count(input, 'listed'),
    release: date(input, 'released'),
    reprint: reprint(input),
    unconfirmed: unconfirmed(input)
  };
}
// The highest asking price that still fits the rule. Postage and fees alone can already be too much.
function offer(maxAsk, i, lead) {
  if (maxAsk <= 0) return 'but postage and fees alone already use that up';
  return `${lead} ${eur(maxAsk)}${i.ship || i.fees ? ` plus ${[i.ship && 'postage', i.fees && 'fees'].filter(Boolean).join(' and ')}` : ''}`;
}
const fullName = i => [i.name, i.grade].filter(Boolean).join(' ') || null;

function slab(input, s) {
  const i = slabInput(input);
  const r = Calc.slab(i, s, today());
  const usual = Calc.channel(Calc.mainChannel(s), s);
  const [verdict, label, good] = judge('slab', r);
  const warnings = [];
  if (i.sales.length < 5) warnings.push(`Only ${i.sales.length} sale${i.sales.length === 1 ? '' : 's'} given. The rule uses the last five.`);
  if (i.all.length > 5) warnings.push('Only the first five sales were used (most recent first).');
  if (r.slow) warnings.push(`Fewer than ${s.sellSales} sales a month: hard to sell.`);
  if (i.sales30 == null) warnings.push('sales30 not given, so how fast it sells was not checked.');
  if (i.outside) warnings.push(`Import adds ${s.importPct}%. Buy from EU sellers where you can.`);
  if (r.hourly < s.minHourly) warnings.push(`Under ${eur(s.minHourly)} an hour of work.`);
  warnings.push(...r.flags, Calc.SAME);
  warnings.push(Calc.certCheck(i.grade));
  const summary = good
    ? `${label}: you pay ${eur(r.cost)}, at most ${eur(r.maxPay)} allowed (${r.pct}% of the ${eur(r.value)} average). Profit ${signed(r.profit)} via ${usual.short}.`
    : `${label}: pay at most ${eur(r.maxPay)} (${r.pct}% of the ${eur(r.value)} average), ${offer(r.maxAsk, i, 'so the asking price must come down to')}. At this price the profit would be ${signed(r.profit)} via ${usual.short}.`;
  return {
    type: 'slab', name: fullName(i), verdict, label, summary: summary + waits(r), priceConfirmed: !i.unconfirmed,
    average: r2(r.value), salesUsed: r.n, ...priceInfo(r), youPay: r2(r.cost), maxPay: r2(r.maxPay), maxPct: r.pct, maxAsk: r2(r.maxAsk),
    usualChannel: usual.name, profit: r2(r.profit), keepPct: r1(r.margin * 100),
    priceFallPct: s.drop, profitIfPriceFalls: r2(r.dropProfit), perHour: r2(r.hourly),
    byChannel: r.rows.map(x => ({ channel: x.id, name: x.name, usual: x.main, youKeep: r2(x.keep), profit: r2(x.profit) })),
    warnings
  };
}

function holdInput(input, s) {
  return Object.assign(slabInput(input), {
    rarity: oneOf(input, 'rarity', VERSION_IDS, ''),
    popular: bool(input, 'popular'),
    psa9: num(input, 'psa9', { def: 0 }),
    years: Math.round(num(input, 'years', { def: s.holdYears, min: 1, max: 10 })),
    saved: num(input, 'saved', { def: 0 }),
    custom: num(input, 'customRate', { def: null, min: -100, max: 1000 })
  });
}

function hold(input, s) {
  const i = holdInput(input, s);
  const r = Calc.hold(i, s, today());
  const [verdict, label, good] = judge('hold', r);
  const sellBy = today();
  sellBy.setFullYear(sellBy.getFullYear() + r.years);
  const failed = r.checks.filter(c => c.ok === false).map(c => c.label);
  const open = r.checks.filter(c => c.ok == null).map(c => c.label);
  const summary = good
    ? `${label}: passes all ${r.checks.length} hold rules. Sell when the average reaches ${eur(r.target)}, when sales drop below ${s.sellSales} a month, or by ${ymd(sellBy)}.`
    : verdict === 'check'
      ? `${label}: no rule fails, but these could not be checked: ${open.join('; ')}.`
      : `${label}: fails ${failed.length} hold rule${failed.length > 1 ? 's' : ''}: ${failed.join('; ')}.`;
  const warnings = [];
  if (r.nine != null && r.nine <= 0.6) warnings.push(`A PSA 9 costs ${pct(r.nine)} of this slab: consider the 9 to save money.`);
  if (i.sales.length < 5) warnings.push(`Only ${i.sales.length} sale${i.sales.length === 1 ? '' : 's'} given. The rules use the last five.`);
  warnings.push(...r.flags, Calc.SAME);
  return {
    type: 'hold', name: fullName(i), verdict, label, summary: summary + waits(r), priceConfirmed: !i.unconfirmed,
    average: r2(r.value), salesUsed: r.n, ...priceInfo(r), youPay: r2(r.cost),
    version: r.version && { id: r.version.id, name: r.version.name, pullRate: r.version.rate },
    rules: r.checks.map(c => ({ rule: c.label, pass: c.ok })),
    sellWhenAverageReaches: r2(r.target), sellIfSalesPerMonthBelow: s.sellSales, sellBy: ymd(sellBy),
    holdingPotPerMonth: r2(r.pot), monthsToSave: r.months,
    psa9SharePct: r.nine == null ? null : r1(r.nine * 100),
    years: r.years,
    scenarios: r.scen.map(x => ({ id: x.id, name: x.name, how: x.how, valueThen: r2(x.future), profit: r2(x.profit), returnPct: r1(x.roi * 100) })),
    note: 'Scenarios, not forecasts. Each one sells via your usual eBay channel. In the index the best card rose 607% and the worst fell 62% in the same 12 months.',
    warnings
  };
}

function gradeInput(input, s) {
  const i = {
    name: text(input, 'name'),
    raw: num(input, 'raw', { required: true, min: 0.01 }),
    rawValue: num(input, 'rawValue', { def: 0 }),
    psa10: num(input, 'psa10', { required: true, min: 0.01 }),
    psa9: num(input, 'psa9', { def: 0 }),
    p10: num(input, 'chance10', { def: s.p10, min: 1, max: 100 }),
    cost: num(input, 'cost', { def: 0 }),
    channel: oneOf(input, 'channel', ['auto', 'person', 'de', 'abroad', 'biz'], 'auto'),
    sales30: count(input, 'sales30'),
    listed: count(input, 'listed'),
    reprint: reprint(input),
    unconfirmed: unconfirmed(input),
    bgs95: num(input, 'bgs95', { def: 0 }),
    bgs10: num(input, 'bgs10', { def: 0 }),
    bgsBlack: num(input, 'bgsBlack', { def: 0 }),
    bgsChance: num(input, 'bgsChance10', { def: null, max: 100 }),
    blackChance: num(input, 'bgsChanceBlack', { def: 0, max: 100 }),
    bgsCost: num(input, 'bgsCost', { def: 0 })
  };
  if ((i.bgs95 > 0) !== (i.bgs10 > 0)) throw new ApiError('To compare with Beckett, give both "bgs95" and "bgs10"');
  return i;
}

function grade(input, s) {
  const i = gradeInput(input, s);
  const send = date(input, 'sendDate') || today();
  const r = Calc.grade(i, s);
  const [from, to] = Calc.readyWindow(send);
  const [verdict, label, good] = judge('grade', r);
  const summary = good
    ? `${label}: expected profit ${signed(r.profit)} (${pct(r.margin)} on all costs). A PSA 10 must sell above ${eur(r.sendAbove)} for ${s.target}% profit; yours sells for ${eur(i.psa10)}.`
    : verdict === 'borderline'
      ? `${label}: expected profit ${signed(r.profit)}. A PSA 10 at ${eur(i.psa10)} is above the ${eur(r.breakEven)} break-even but below ${eur(r.sendAbove)}, where you would make ${s.target}%.`
      : r.vsRaw <= 0 && r.profit > 0
        ? `${label}: selling it raw now leaves ${eur(-r.vsRaw)} more than grading it, even though grading would make ${signed(r.profit)}.`
        : `${label}: a PSA 10 at ${eur(i.psa10)} is below the ${eur(r.breakEven)} break-even. Expected profit ${signed(r.profit)}.`;
  const BEST = { psa: 'PSA', bgs: 'Beckett', raw: 'selling it raw' };
  const compared = r.bgs ? ` Best expected result: ${BEST[r.best]} (PSA ${signed(r.profit)}, Beckett ${signed(r.bgs.profit)}, raw now ${signed(r.sellRaw)}).` : '';
  const warnings = ['Your money is locked for about five months while the card is at PSA.', ...r.flags];
  if (!(i.psa9 > 0)) warnings.push(`PSA 9 price not given: assumed ${s.psa9Pct}% of the raw price (${eur(r.s9)}).`);
  if (i.sales30 == null) warnings.push('sales30 not given, so how fast the PSA 10 sells was not checked.');
  else if (i.sales30 < s.sellSales) warnings.push(`Fewer than ${s.sellSales} PSA 10 sales a month: hard to sell.`);
  return {
    type: 'grade', name: i.name || null, verdict, label, summary: summary + compared + waits(r), priceConfirmed: !i.unconfirmed,
    expectedProfit: r2(r.profit), expectedProfitPct: r1(r.margin * 100),
    breakEvenPsa10: r2(r.breakEven), sendOnlyIfPsa10Above: r2(r.sendAbove),
    ifPsa10: { chancePct: r1(r.p * 100), salePrice: r2(i.psa10), profit: r2(r.if10) },
    ifPsa9: { chancePct: r1((1 - r.p) * 100), salePrice: r2(r.s9), profit: r2(r.if9) },
    cases: r.cases.map(x => ({ case: x.id, name: x.name, chance10Pct: r1(x.chance * 100), psa10Price: r2(x.psa10), expectedProfit: r2(x.profit) })),
    beckett: r.bgs && {
      best: r.best, expectedProfit: r2(r.bgs.profit), expectedProfitPct: r1(r.bgs.margin * 100), gradingCost: r2(r.bgs.cost),
      chance10Pct: r1(r.bgs.ten * 100), chanceBlackLabelPct: r1(r.bgs.black * 100),
      profitIf95: r2(r.bgs.if95), profitIfPristine10: r2(r.bgs.if10), profitIfBlackLabel: r2(r.bgs.ifBlack),
      backNotBefore: ymd(Calc.readyWindow(send, 75, 75)[0])
    },
    sellingRawNowProfit: r2(r.sellRaw),
    monthsOfSupply: r1(r.supply),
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

/* ---------- reports ---------- */

const INPUTS = { raw: rawInput, slab: slabInput, hold: holdInput, grade: gradeInput };

function researchList(v) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 30) throw new ApiError('"research" must be a list of at most 30 findings');
  return v.map((x, k) => {
    const where = `research[${k}]`;
    if (x == null || typeof x !== 'object') throw new ApiError(`${where} must be an object`);
    if (!['for', 'against', 'open'].includes(x.side)) throw new ApiError(`${where}.side must be for, against or open`);
    const said = String(x.text || '').trim();
    if (!said) throw new ApiError(`${where}.text is required`);
    const url = String(x.url || '').trim();
    if (url && !/^https?:\/\//i.test(url)) throw new ApiError(`${where}.url must start with http:// or https://`);
    return { side: x.side, text: said.slice(0, 500), url: url.slice(0, 1000), source: String(x.source || '').trim().slice(0, 120) };
  });
}

// body: {check, card: {...}, research: [...], comment, save}
function buildReport(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('Input must be a JSON object');
  const { check, card } = body;
  if (!INPUTS[check]) throw new ApiError('"check" must be one of: raw, slab, hold, grade');
  if (card == null || typeof card !== 'object' || Array.isArray(card)) throw new ApiError('"card" must be an object with the fields of that check');
  const s = settings(Object.assign({}, body.settings, card.settings));
  return Report.build(check, INPUTS[check](card, s), s, today(), {
    research: researchList(body.research),
    comment: String(body.comment || '').trim().slice(0, 2000)
  });
}

const reportPage = r => Report.page(r, fs.readFileSync(path.join(__dirname, 'report.js'), 'utf8'));

function saveReport(r) {
  const slug = [r.created, r.name || 'card', r.grade, r.type].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90);
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  for (let k = 1; ; k++) {
    const file = path.join(REPORTS_DIR, `${slug}${k > 1 ? '-' + k : ''}.html`);
    try {
      fs.writeFileSync(file, reportPage(r), { flag: 'wx' }); // never write over an older report
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

const REPORT_FILE = /^[a-z0-9-]+\.html$/;
function listReports() {
  let names = [];
  try {
    names = fs.readdirSync(REPORTS_DIR).filter(f => REPORT_FILE.test(f));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return names.map(file => ({ file, path: `/reports/${file}`, saved: fs.statSync(path.join(REPORTS_DIR, file)).mtime.toISOString() }))
    .sort((a, b) => (a.saved < b.saved ? 1 : -1));
}
function readReport(file) {
  if (!REPORT_FILE.test(file)) return null;
  try {
    return fs.readFileSync(path.join(REPORTS_DIR, file));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// The report without the monthly points, which only the chart needs.
function report(body, save) {
  const r = buildReport(body);
  const file = save ? saveReport(r) : null;
  const { chart } = r;
  return Object.assign({}, r, {
    file,
    chart: {
      label: chart.label, valueNow: r2(chart.value), youPay: r2(chart.cost), breakEvenSale: r2(chart.breakEven),
      lines: chart.paths.map(p => ({ name: p.name, how: p.how, byYear: p.years.map(y => ({ year: y.year, value: r2(y.value), profit: r2(y.profit) })) })),
      note: 'What-if lines, not forecasts. Nobody can say how likely each one is.'
    }
  });
}

/* ---------- sold prices from eBay, through SoldComps ---------- */

function wordList(v) {
  if (v == null || v === '') return [];
  const list = Array.isArray(v) ? v : String(v).split(/[,;\s]+/);
  return list.map(x => String(x).trim()).filter(Boolean).slice(0, 8);
}

// input: {code, name, version, printing, grade, language, site, exclude, refresh}
async function soldPrices(input) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw new ApiError('Input must be a JSON object');
  const want = {
    code: text(input, 'code'),
    name: text(input, 'name'),
    version: oneOf(input, 'version', VERSION_IDS, ''),
    printing: text(input, 'printing'),
    grade: text(input, 'grade') || 'PSA 10',
    language: oneOf(input, 'language', ['en', 'ja'], 'en'),
    site: oneOf(input, 'site', ['de', 'us'], 'de'),
    exclude: wordList(input.exclude),
    refresh: bool(input, 'refresh'),
    today: today()
  };
  if (!want.code) throw new ApiError('"code" is required, e.g. "OP06-119"');
  try {
    return await Sold.lookup(want);
  } catch (e) {
    if (e instanceof Sold.SoldError) throw new ApiError(e.message, e.status);
    throw e;
  }
}

/* ---------- descriptions for AI tools and OpenAPI ---------- */

const P = {
  name: { type: 'string', description: 'Card name or code, e.g. "OP05-119 Luffy". Optional, echoed back.' },
  settings: { type: 'object', description: 'Optional. Overrides settings for this call only, e.g. {"account": "business"}. Keys: see GET /api/settings.' }
};
const reprintProp = { type: 'string', enum: ['none', 'rumour', 'confirmed'], description: 'Reprint or restock of this card: none = you looked and found nothing, rumour = not official, confirmed = announced by Bandai. Leave out if not checked.' };
const unconfirmedProp = what => ({ type: 'boolean', description: `True if ${what} not a confirmed recent sale: an index or tracker figure, an estimate, or prices without dates. A good verdict then becomes "Check price". Default false.` });
const releasedProp = { type: 'string', description: 'When the card\'s set came out: "YYYY-MM" or "YYYY-MM-DD".' };
const money = d => ({ type: 'number', minimum: 0, description: `${d} In EUR.` });
const feesProp = money('Other buying costs: payment, buyer protection and currency conversion fees. Default 0.');
const slabProps = {
  name: P.name,
  grade: { type: 'string', description: 'Grade, e.g. "PSA 10", "BGS 9.5", "BGS 10 Black Label" or "CGC 10". Optional.' },
  sales: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, description: 'Recent SOLD prices (not asking prices) of this card in this grade, in EUR, most recent first. Same code, artwork, language and grade only. Only the first five are used. A sale far above the rest is left out.' },
  ask: money('Asking price of the slab.'),
  ship: money('Postage you pay to get it. Default 0.'),
  fees: feesProp,
  unconfirmed: unconfirmedProp('the prices in "sales" are'),
  outsideEU: { type: 'boolean', description: 'True if the seller is outside the EU (Japan, USA...): adds import costs, 25% by default.' },
  sales30: { type: 'integer', minimum: 0, description: 'How many of this card in this grade sold in the last 30 days. Used to check how fast it sells.' },
  listed: { type: 'integer', minimum: 0, description: 'How many of this card in this grade are for sale right now. With sales30 it shows the months of supply.' },
  released: releasedProp,
  reprint: reprintProp,
  settings: P.settings
};

const SCHEMAS = {
  raw: {
    tool: 'check_raw_card',
    description: 'Should I buy this raw (ungraded) One Piece card to resell on Cardmarket? Pays at most 75% of the Cardmarket trend price and returns buy, haggle or pass with the profit.',
    properties: {
      name: P.name,
      trend: money('Cardmarket trend price of exactly this version and language.'),
      ask: money('Asking price.'),
      ship: money('Postage you pay to get it. Default 0.'),
      fees: feesProp,
      unconfirmed: { type: 'boolean', description: 'True if "trend" is an estimate, or not from Cardmarket. A good verdict then becomes "Check price". Default false.' },
      avg30: money('Cardmarket 30-day average price. Optional. Used to warn about a price spike.'),
      released: releasedProp,
      reprint: reprintProp,
      settings: P.settings
    },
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
    description: 'Should I buy this graded One Piece slab to hold for 1 to 3 years, and what could it return? Checks the hold rules (scarce version, popular character, enough sales, set out 2+ months, fair price, no confirmed reprint) and gives price scenarios, not forecasts. Returns hold, check or skip.',
    properties: Object.assign({}, slabProps, {
      rarity: { type: 'string', enum: VERSION_IDS, description: `Version of the card. ${Calc.VERSIONS.map(v => `${v.id} = ${v.name}`).join(', ')}. A star above the rarity symbol means alternate art (from OP-04 on), not Secret Rare.` },
      popular: { type: 'boolean', description: 'True if the character is popular.' },
      psa9: money('What a PSA 9 of the same card sells for. Optional.'),
      years: { type: 'integer', minimum: 1, maximum: 10, description: 'Years to hold. Default 3.' },
      saved: money('Already saved in the holding pot. Default 0.'),
      customRate: { type: 'number', description: 'Optional extra scenario: your own guess of the yearly price change in %, e.g. 10 or -15.' }
    }),
    required: ['sales', 'ask']
  },
  grade: {
    tool: 'check_grading',
    description: 'Is it worth sending this raw One Piece card to PSA for grading? Weighs the chance of a PSA 10 or 9 against the card price plus grading cost, compares it with selling raw now and gives a downside, base and upside case. Can also compare PSA with Beckett. Returns send, borderline or dont_send (for PSA) with the break-even PSA 10 price.',
    properties: {
      name: P.name,
      raw: money('Raw card price: what you paid or its trend price.'),
      rawValue: money('What the raw card would sell for today, if that differs from "raw". Default: same as "raw".'),
      psa10: money('What a PSA 10 of this card sells for (recent sold average).'),
      unconfirmed: unconfirmedProp('"psa10" is'),
      psa9: money('What a PSA 9 sells for. Default: 90% of the raw price.'),
      chance10: { type: 'number', minimum: 1, maximum: 100, description: 'Chance of a PSA 10 in %. Default 87. Lower it for worn or off-centre cards.' },
      cost: money('Grading cost per card. Default: PSA fee plus postage both ways for 5 cards, about 42 EUR.'),
      channel: { type: 'string', enum: ['auto', 'person', 'de', 'abroad', 'biz'], description: 'Where the slab would be sold. auto = usual eBay channel; person = in person; de = eBay.de private, buyer in Germany; abroad = eBay.de private, buyer elsewhere; biz = eBay.de business account.' },
      sendDate: { type: 'string', description: 'Date you send it, "YYYY-MM-DD". Default today.' },
      sales30: { type: 'integer', minimum: 0, description: 'How many PSA 10s of this card sold in the last 30 days.' },
      listed: { type: 'integer', minimum: 0, description: 'How many PSA 10s of this card are for sale right now.' },
      bgs95: money('What a Beckett (BGS) 9.5 sells for. Give it with bgs10 to compare Beckett with PSA.'),
      bgs10: money('What a Beckett Pristine 10 sells for. Not the Black Label price.'),
      bgsChance10: { type: 'number', minimum: 0, maximum: 100, description: 'Chance of a Beckett 10 or better in %. Default 40, a rough figure from one collector.' },
      bgsBlack: money('What a Beckett Black Label 10 sells for. Only counted together with bgsChanceBlack.'),
      bgsChanceBlack: { type: 'number', minimum: 0, maximum: 100, description: 'Chance of a Black Label in %. Extremely rare. Default 0.' },
      bgsCost: money('Beckett grading cost per card. Default: Beckett fee plus postage, about 30 EUR.'),
      reprint: reprintProp,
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

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    check: { type: 'string', enum: ['raw', 'slab', 'hold', 'grade'], description: 'raw = resell a raw card, slab = flip a graded slab, hold = hold a graded slab for up to 3 years, grade = send a raw card to grading.' },
    card: { type: 'object', description: 'The fields of that check, as in check_raw_card, check_slab_flip, check_slab_hold or check_grading. Always give "name". Leave out what you do not know, so the report lists it as open.' },
    research: {
      type: 'array', maxItems: 30,
      description: 'What you found out about this card, each with its source. Only facts you actually read.',
      items: {
        type: 'object',
        properties: {
          side: { type: 'string', enum: ['for', 'against', 'open'] },
          text: { type: 'string', description: 'One or two plain sentences, with the number and date where there is one.' },
          source: { type: 'string', description: 'Name of the page or site.' },
          url: { type: 'string', description: 'Link to the page.' }
        },
        required: ['side', 'text']
      }
    },
    comment: { type: 'string', description: 'Your own short reading of the card in two to four sentences. It may not contradict the verdict or promise a price.' },
    settings: P.settings
  },
  required: ['check', 'card']
};

const SOLD_SCHEMA = {
  type: 'object',
  properties: {
    code: { type: 'string', description: 'Card code, e.g. "OP06-119".' },
    name: { type: 'string', description: 'Character, e.g. "Sanji". Optional, only echoed back.' },
    version: { type: 'string', enum: VERSION_IDS, description: `Version, so other artworks with the same code are left out: ${Calc.VERSIONS.map(v => `${v.id} = ${v.name}`).join(', ')}. Without it, artworks may be mixed.` },
    printing: { type: 'string', description: 'The exact printing, as sellers write it in the title. Give it for every promo (version "promo"), because one code can have several: "1st Anniversary", "Gift Collection 2023", "Event Pack Vol. 2", "Championship 2023", "Winner". Only titles that say it are used, and other printings are left out with the reason. Keep it short: every word counts, apart from words like "set", "promo" or "card". For a card that came in a later set than its code says, give that set, e.g. "OP17" for the EB04-007 SP card; SP titles that name no set are then kept too. Without it, a promo lookup can mix printings, and the answer warns about it and lists the ones it saw. Asking again with another printing within 12 hours is free.' },
    grade: { type: 'string', description: 'Grade, e.g. "PSA 10" (default), "PSA 9", "BGS 9.5" or "CGC 10".' },
    language: { type: 'string', enum: ['en', 'ja'], description: 'Card language. Default en.' },
    site: { type: 'string', enum: ['de', 'us'], description: 'de = eBay.de in EUR (default; it also lists many sellers from abroad). us = eBay.com, converted at the ECB rate of the day.' },
    exclude: { type: 'array', items: { type: 'string' }, maxItems: 8, description: 'Extra words to leave out of the search, e.g. ["op11"] for a reprint with the same code. Also brings up older sales when the answer says the list was cut off: leave out the common other printings, e.g. ["kuji"]. Optional.' },
    refresh: { type: 'boolean', description: 'Ask SoldComps again even if this card was looked up in the last 12 hours. Costs credits. Default false.' }
  },
  required: ['code']
};

/* ---------- a whole set: filter, research, analyse, summary ---------- */

const SET_PROP = { type: 'string', description: 'The set, e.g. "OP-06", "EB-01", "PRB-01" or "ST-01". English sets only.' };
const FINDINGS_PROP = { type: 'array', maxItems: 30, items: { type: 'object', properties: { side: { type: 'string', enum: ['for', 'against', 'open'] }, text: { type: 'string' }, source: { type: 'string' }, url: { type: 'string' } }, required: ['side', 'text'] }, description: 'Facts with sources, one or two plain sentences each, with the number and date.' };
const SET_TOOLS = [
  {
    name: 'filter_set',
    description: 'Step 1 of a set scan. Gets every card of a One Piece set (free OPTCG API, English) and keeps only the versions worth looking at: every alternate art, SP, manga, Treasure Rare, gold and Golden DON, plus Secret or Super Rare normal arts worth at least €15 raw. Saves the list in scans/<set>/ and returns the kept cards and their characters, to research which are popular.',
    inputSchema: { type: 'object', properties: { set: SET_PROP, minRaw: { type: 'number', minimum: 0, description: 'Lowest raw price in EUR for a normal-art Secret or Super Rare to be kept. Default: the bottom of the raw flip band (15).' }, refresh: { type: 'boolean', description: 'Fetch the card list again even if it was fetched today.' } }, required: ['set'] }
  },
  {
    name: 'save_set_research',
    description: 'Step 2 of a set scan. Saves what you found out once for the whole set: release date, reprint news, which characters are popular and which are not (use the character names filter_set returned), and findings with sources. Per-card notes go in "cards". Every analysed card is judged again with it. Returns which characters still have unknown popularity.',
    inputSchema: {
      type: 'object',
      properties: {
        set: SET_PROP,
        released: { type: 'string', description: 'When the set came out in English: "YYYY-MM" or "YYYY-MM-DD".' },
        reprint: { type: 'string', enum: ['none', 'rumour', 'confirmed'], description: 'Reprint or restock of this set: none = you looked at Bandai\'s news and found nothing, rumour = not official, confirmed = announced by Bandai.' },
        popular: { type: 'array', items: { type: 'string' }, description: 'Characters that are popular, e.g. ["Roronoa Zoro", "Sanji", "Nami"].' },
        notPopular: { type: 'array', items: { type: 'string' }, description: 'Characters that are not popular.' },
        findings: FINDINGS_PROP,
        cards: { type: 'object', description: 'Notes for single cards, keyed by card id: {"OP06-118_p1": {"popular": true, "reprint": "none", "comment": "...", "findings": [...]}}.' }
      },
      required: ['set']
    }
  },
  {
    name: 'analyze_set',
    description: 'Step 3 of a set scan. For each kept card: free Cardmarket prices and a PSA 10 index from TCGGraph, and, only with lookups "needed", eBay sold prices through SoldComps for the cards that could work graded (this spends the user\'s credits: get their OK first, with the cost from set_scan_status). Then the calculator judges every strategy (raw flip, buy raw and grade, grade then hold, buy graded and hold, buy graded and flip) and puts the card in Worth buying, Needs exploration or Not worth buying. Does up to 12 cards a call: call again while "left" is above 0. Cards already done today are not fetched again.',
    inputSchema: { type: 'object', properties: { set: SET_PROP, lookups: { description: '"none" (free prices only, the default), "needed" (SoldComps for the cards the free screen picks) or a list of card ids to look up.', oneOf: [{ type: 'string', enum: ['none', 'needed'] }, { type: 'array', items: { type: 'string' } }] }, ids: { type: 'array', items: { type: 'string' }, description: 'Only these cards, e.g. ["OP06-118_p1"]. Default: all kept cards.' }, refresh: { type: 'boolean', description: 'Fetch prices again even if fetched today. Lookups again cost credits.' } }, required: ['set'] }
  },
  {
    name: 'set_scan_status',
    description: 'Where a set scan stands: how many cards are priced, which characters still have unknown popularity, how many SoldComps lookups the free screen asks for and what they would cost in credits, how many credits are left, the count per category, and the next step. Free.',
    inputSchema: { type: 'object', properties: { set: SET_PROP }, required: ['set'] }
  },
  {
    name: 'make_set_summary',
    description: 'Step 4 of a set scan. Writes a full report page for every card in Worth buying and Needs exploration, and one PDF with card pictures: Worth buying, Needs exploration and Not worth buying, each split by strategy (or by reason), with the most worth paying for each card. Returns the file path and the cards per category.',
    inputSchema: { type: 'object', properties: { set: SET_PROP }, required: ['set'] }
  }
];

const Scan = require('./scan.js');
const Sets = require('./sets.js');
const web = require('./web.js');
const ids = v => (v == null ? undefined : Array.isArray(v) ? v.map(String).slice(0, 300) : String(v).split(/[,;\s]+/).filter(Boolean).slice(0, 300));
async function setScan(name, args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) throw new ApiError('Input must be a JSON object');
  try {
    if (name === 'filter_set') return await Scan.filterSet({ set: args.set, minRaw: num(args, 'minRaw', { def: 0, max: 10000 }), refresh: bool(args, 'refresh') });
    if (name === 'save_set_research') return Scan.saveResearch(args);
    if (name === 'analyze_set') {
      const lookups = Array.isArray(args.lookups) ? ids(args.lookups) : oneOf(args, 'lookups', ['none', 'needed'], 'none');
      return await Scan.analyzeSet({ set: args.set, lookups, ids: ids(args.ids), refresh: bool(args, 'refresh'), today: today() });
    }
    if (name === 'set_scan_status') return await Scan.status({ set: args.set });
    if (name === 'make_set_summary') return await Scan.makeSummary({ set: args.set, today: today() });
  } catch (e) {
    if (e instanceof Scan.ScanError || e instanceof Sets.SetError || e instanceof web.WebError || e instanceof Sold.SoldError) throw new ApiError(e.message, e.status);
    throw e;
  }
  throw new ApiError(`Unknown tool ${JSON.stringify(name)}`);
}

const objectSchema = sch => ({ type: 'object', properties: sch.properties, required: sch.required });

function mcpTools() {
  const tools = Object.values(SCHEMAS).map(sch => ({ name: sch.tool, description: sch.description, inputSchema: objectSchema(sch) }));
  tools.push({
    name: 'check_cards_batch',
    description: 'Check up to 200 One Piece cards in one call. Each item has "type": raw, slab (flip), hold or grade, plus the fields of that check. Faster than one call per card.',
    inputSchema: BATCH_SCHEMA
  });
  tools.push({
    name: 'make_card_report',
    description: 'Write a full report on one One Piece card: conclusion, evidence for and against with sources, what is still open, when to sell, and a price chart for up to 3 years (optimistic, positive, flat, negative). Saves it as an HTML file on this computer and returns the content and file path.',
    inputSchema: REPORT_SCHEMA
  });
  tools.push({
    name: 'find_sold_prices',
    description: 'Look up recent eBay SOLD prices of one graded One Piece card through SoldComps.io: the last five sales in EUR (newest first), how many sold in the last 30 days, and every listing used or left out with the reason. For a promo, also name the "printing", e.g. "1st Anniversary". Pass the answer\'s "sales" and "sales30" to check_slab_flip, check_slab_hold or make_card_report, or its "average" as psa10 to check_grading. If "sales30IsMinimum" is true, SoldComps cut the list off and more may have sold: say so. Uses SoldComps credits (2,000 free a month, about 50 a lookup, at most 120); the same card again within 12 hours is free. Needs the user\'s SoldComps key in the calculator\'s .env file.',
    inputSchema: SOLD_SCHEMA
  });
  tools.push(...SET_TOOLS);
  tools.push({
    name: 'get_settings',
    description: 'Show the rules and fees the calculator uses (eBay account type, fees, grading cost, budget) and what each one means.',
    inputSchema: { type: 'object', properties: {} }
  });
  return tools;
}

const TOOL_TYPES = Object.fromEntries(Object.entries(SCHEMAS).map(([type, sch]) => [sch.tool, type]));
const isTool = name => name in TOOL_TYPES || ['check_cards_batch', 'make_card_report', 'find_sold_prices', 'get_settings'].includes(name) || SET_TOOLS.some(t => t.name === name);

function callTool(name, args) {
  if (name === 'get_settings') return settingsInfo();
  if (name === 'check_cards_batch') return batch(args);
  if (name === 'make_card_report') return report(args, true);
  if (name === 'find_sold_prices') return soldPrices(args || {}); // a promise: it asks SoldComps
  if (SET_TOOLS.some(t => t.name === name)) return setScan(name, args || {}); // a promise too
  if (TOOL_TYPES[name]) return evaluate(TOOL_TYPES[name], args || {});
  throw new ApiError(`Unknown tool ${JSON.stringify(name)}`);
}

const ABOUT = 'Checks whether a One Piece TCG card is worth buying, grading or holding, using the owner\'s trading plan (20 Dec 2026). All money is in EUR, before tax. The checks need recent SOLD prices from eBay.de and the Cardmarket trend price. find_sold_prices (GET /api/sold) gets the eBay sold prices of graded cards through SoldComps.io when a key is set. A whole set can be scanned with filter_set, save_set_research, analyze_set and make_set_summary (POST /api/sets/OP-06/filter and so on). Answers are calculations, not financial advice.';

function index() {
  return {
    name: 'One Piece card calculator API',
    about: ABOUT,
    endpoints: [
      ...Object.entries(SCHEMAS).map(([type, sch]) => ({ method: 'GET or POST', path: `/api/${type}`, does: sch.description, required: sch.required })),
      { method: 'POST', path: '/api/batch', does: 'Check up to 200 cards at once: {"items": [{"type": "raw", "trend": 30, "ask": 22.5}, ...]}' },
      { method: 'POST', path: '/api/report', does: 'Full report on one card: {"check": "hold", "card": {...}}. Add "save": true to keep it as an HTML file.' },
      { method: 'GET', path: '/api/reports', does: 'The saved HTML reports.' },
      { method: 'GET', path: '/api/sold', does: 'Recent eBay sold prices of one graded card, through SoldComps: ?code=OP06-119&version=sa&grade=PSA 10. For a promo, add the printing: ?code=OP01-013&version=promo&printing=1st Anniversary. Uses credits.' },
      { method: 'GET', path: '/api/sold/status', does: 'Whether a SoldComps key is set and how many credits are left. Free.' },
      { method: 'POST', path: '/api/sets/{set}/filter', does: 'Set scan step 1: keep the versions worth looking at. {"minRaw": 15}' },
      { method: 'POST', path: '/api/sets/{set}/research', does: 'Set scan step 2: release date, reprints, popular characters, findings.' },
      { method: 'POST', path: '/api/sets/{set}/analyze', does: 'Set scan step 3: prices and verdicts, up to 12 cards a call. {"lookups": "none" | "needed"}. "needed" uses SoldComps credits.' },
      { method: 'GET', path: '/api/sets/{set}/status', does: 'Where a set scan stands, lookups needed and their credit cost. Free.' },
      { method: 'POST', path: '/api/sets/{set}/summary', does: 'Set scan step 4: report pages and one PDF.' },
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
  paths['/api/report'] = {
    post: {
      operationId: 'make_card_report', summary: 'Full report on one card, with evidence and price lines for up to 3 years.',
      requestBody: { required: true, content: { 'application/json': { schema: Object.assign({}, REPORT_SCHEMA, { properties: Object.assign({}, REPORT_SCHEMA.properties, { save: { type: 'boolean', description: 'Also save it as an HTML file. Default false.' } }) }) } } },
      responses: { 200: ok, 400: error }
    }
  };
  paths['/api/sold'] = {
    get: {
      operationId: 'find_sold_prices', summary: 'Recent eBay sold prices of one graded card, through SoldComps.io. Uses credits.',
      parameters: Object.entries(SOLD_SCHEMA.properties).map(([name, schema]) => ({ name, in: 'query', required: SOLD_SCHEMA.required.includes(name), schema: schema.type === 'array' ? { type: 'string' } : schema, description: schema.description })),
      responses: { 200: ok, 400: error, 502: error }
    }
  };
  paths['/api/sold/status'] = { get: { operationId: 'sold_status', summary: 'Whether a SoldComps key is set and how many credits are left.', responses: { 200: ok } } };
  const setParam = [{ name: 'set', in: 'path', required: true, schema: { type: 'string' }, description: SET_PROP.description }];
  const bodyOf = tool => {
    const { inputSchema } = SET_TOOLS.find(t => t.name === tool);
    const props = Object.assign({}, inputSchema.properties);
    delete props.set;
    return { required: false, content: { 'application/json': { schema: { type: 'object', properties: props } } } };
  };
  for (const [step, tool] of [['filter', 'filter_set'], ['research', 'save_set_research'], ['analyze', 'analyze_set'], ['summary', 'make_set_summary']]) {
    paths[`/api/sets/{set}/${step}`] = { post: { operationId: tool, summary: SET_TOOLS.find(t => t.name === tool).description, parameters: setParam, requestBody: bodyOf(tool), responses: { 200: ok, 400: error } } };
  }
  paths['/api/sets/{set}/status'] = { get: { operationId: 'set_scan_status', summary: SET_TOOLS.find(t => t.name === 'set_scan_status').description, parameters: setParam, responses: { 200: ok } } };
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

const soldStatus = () => Sold.status();

module.exports = { ApiError, soldPrices, soldStatus, setScan, researchList, evaluate, batch, report, buildReport, reportPage, listReports, readReport, settings, settingsInfo, saveSettings, resetSettings, mcpTools, callTool, isTool, index, openapi, ABOUT, SETTINGS_FILE };
