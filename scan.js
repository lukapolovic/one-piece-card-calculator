/* A whole set, step by step:
   1. filterSet    keeps the versions worth looking at              -> scans/OP-06/candidates.json
   2. saveResearch release date, reprints, popular characters      -> scans/OP-06/research.json
   3. analyzeSet   free prices for every card, then (after the user's OK) SoldComps for the cards that need it,
                   and the calculator's verdict on every strategy     -> scans/OP-06/cards/<id>.json
   4. makeSummary  full reports for the interesting cards and one PDF -> scans/OP-06/OP-06 summary <date>.pdf
   status() says where a scan stands and what to do next. The calculator decides; nothing here guesses a price. */
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const Calc = require('./calc.js');
const Sets = require('./sets.js');
const Graph = require('./tcggraph.js');
const Sold = require('./soldcomps.js');
const web = require('./web.js');
const { Pdf } = require('./pdf.js');

const api = () => require('./api.js'); // loaded late: api.js loads this file too
const SCANS = () => process.env.CARD_CALC_SCANS || path.join(__dirname, 'scans');
const CREDITS_TYPICAL = 50; // a SoldComps search: 20 + 1 per sale returned
const CREDITS_MAX = 80;
const LOOKUP_LIMIT = 60;
const BATCH = 12;           // cards fetched per call, and
const SECONDS = 40;         // no new card or picture is started after this, so a tool call stays under a minute

class ScanError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const r2 = x => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const folder = set => path.join(SCANS(), Sets.setId(set));
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}
const cardFile = (set, id) => path.join(folder(set), 'cards', `${id}.json`);
function candidates(set) {
  const c = read(path.join(folder(set), 'candidates.json'));
  if (!c) throw new ScanError(`${Sets.setId(set)} has not been filtered yet. Run the filter first (filter_set).`, 404);
  return c;
}
const researchOf = set => read(path.join(folder(set), 'research.json')) || { set: Sets.setId(set), cards: {} };

/* ---------- 1. filter ---------- */

async function filterSet({ set, minRaw, refresh } = {}) {
  const s = api().settings();
  const all = await Sets.getSet(set, { refresh });
  let rate = null;
  try { rate = (await web.usdToEur()).rate; } catch (e) { /* without a rate, pricey normal arts are kept to check */ }
  const floor = minRaw > 0 ? minRaw : s.rawLow;
  const f = Sets.filter(all.cards, rate, s, floor);
  const data = {
    set: all.set, setName: all.setName, made: new Date().toISOString(), source: all.source, eurPerUsd: rate, minRaw: floor,
    total: all.cards.length, kept: f.kept, droppedByRarity: f.droppedByRarity,
    dropped: f.dropped.map(c => ({ id: c.id, label: c.label, rarity: c.rarity, versionName: c.versionName, rawGuessEur: c.rawGuessEur, why: c.why }))
  };
  write(path.join(folder(set), 'candidates.json'), data);
  return {
    set: data.set, setName: data.setName, total: data.total, kept: f.kept.length, dropped: f.dropped.length, droppedByRarity: f.droppedByRarity,
    rule: `Kept every scarce version (alternate art, SP, manga, Treasure Rare, gold, Golden DON) and Secret or Super Rare normal arts worth at least €${floor} raw (TCGplayer price at the ECB rate).`,
    cards: f.kept.map(c => ({ id: c.id, label: c.label, character: c.name, version: c.versionName, rarity: c.rarity, rawGuessEur: c.rawGuessEur })),
    characters: [...new Set(f.kept.map(c => c.name))].sort(),
    folder: folder(set), source: data.source
  };
}

/* ---------- 2. research shared by the whole set ---------- */

const words = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const sameCharacter = (cardName, given) => {
  const have = words(cardName), want = words(given);
  return want.length > 0 && want.every(w => have.includes(w));
};
function popularity(card, research) {
  const own = research.cards && research.cards[card.id];
  if (own && typeof own.popular === 'boolean') return own.popular;
  if ((research.popular || []).some(n => sameCharacter(card.name, n))) return true;
  if ((research.notPopular || []).some(n => sameCharacter(card.name, n))) return false;
  return null;
}
function releaseDate(v) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(v || ''));
  return m ? new Date(+m[1], +m[2] - 1, m[3] ? +m[3] : 1) : null;
}

function saveResearch(input = {}) {
  const set = Sets.setId(input.set);
  const r = researchOf(set);
  if (input.released != null) {
    if (!releaseDate(input.released)) throw new ScanError('"released" must look like "2024-03" or "2024-03-08"');
    r.released = String(input.released);
  }
  if (input.reprint != null) {
    if (!['none', 'rumour', 'confirmed'].includes(input.reprint)) throw new ScanError('"reprint" must be none, rumour or confirmed');
    r.reprint = input.reprint;
  }
  for (const k of ['popular', 'notPopular']) {
    if (input[k] == null) continue;
    if (!Array.isArray(input[k])) throw new ScanError(`"${k}" must be a list of character names`);
    r[k] = [...new Set(input[k].map(x => String(x).trim()).filter(Boolean))].slice(0, 200);
  }
  if (input.findings != null) r.findings = api().researchList(input.findings);
  if (input.cards != null) {
    if (typeof input.cards !== 'object' || Array.isArray(input.cards)) throw new ScanError('"cards" must be an object keyed by card id, e.g. {"OP06-118_p1": {"popular": true}}');
    r.cards = r.cards || {};
    for (const [id, v] of Object.entries(input.cards)) {
      const o = Object.assign({}, r.cards[id]);
      if (typeof v.popular === 'boolean') o.popular = v.popular;
      if (['none', 'rumour', 'confirmed'].includes(v.reprint)) o.reprint = v.reprint;
      if (v.comment != null) o.comment = String(v.comment).trim().slice(0, 2000);
      if (v.findings != null) o.findings = api().researchList(v.findings);
      r.cards[id] = o;
    }
  }
  r.saved = new Date().toISOString();
  write(path.join(folder(set), 'research.json'), r);
  const c = read(path.join(folder(set), 'candidates.json'));
  const unknown = c ? [...new Set(c.kept.filter(k => popularity(k, r) == null).map(k => k.name))] : [];
  return { set, released: r.released || null, reprint: r.reprint || null, popular: r.popular || [], notPopular: r.notPopular || [], findings: (r.findings || []).length, cardsWithNotes: Object.keys(r.cards || {}).length, popularityStillUnknown: unknown };
}

/* ---------- 3. prices and the verdict on every strategy ---------- */

// Cardmarket and TCGplayer far apart usually means the page shows another printing.
function disagree(trend, usd, rate) {
  if (!(trend > 0) || !(usd > 0) || !rate) return false;
  const other = usd * rate, hi = Math.max(trend, other), lo = Math.min(trend, other);
  return hi >= 10 && hi / lo > 2.5;
}

function calcInput(card, prices, research) {
  const own = (research.cards && research.cards[card.id]) || {};
  const cm = prices.cardmarket || {};
  const sold = prices.sold && !prices.sold.error ? prices.sold : null;
  const usd = cm.tcgplayerUsd || card.tcgplayerUsd;
  const unsure = disagree(cm.trend, usd, prices.eurPerUsd);
  // When the two markets disagree, count the higher price: paying too little is not the risk, overpaying is.
  const other = unsure ? usd * prices.eurPerUsd : 0;
  return {
    trend: Math.max(cm.trend || 0, other) || null, avg30: unsure ? null : cm.avg30 || null,
    raw: Math.max(cm.english || cm.from || 0, other) || null,
    rawUnsure: unsure,
    sales: sold && sold.sales.length ? sold.sales : null, sales30: sold ? sold.sales30 : null,
    psa10Index: prices.psa10IndexEur || null,
    rarity: card.version, popular: popularity(card, research),
    release: releaseDate(research.released), reprint: own.reprint || research.reprint || ''
  };
}

function judge(card, prices, research, s, today) {
  const c = calcInput(card, prices, research);
  const options = Calc.options(c, s, today);
  const verdict = Calc.category(options);
  return { input: Object.assign({}, c, { release: c.release ? ymd(c.release) : null }), options, ...verdict, needsLookup: Calc.needsLookup(c, s) };
}

async function freePrices(card, refresh) {
  const cm = await Graph.prices(card.id, { refresh });
  let rate = null;
  try { rate = (await web.usdToEur()).rate; } catch (e) { /* index stays in USD only */ }
  return {
    cardmarket: cm, eurPerUsd: rate,
    psa10IndexUsd: cm && cm.psa10IndexUsd || null,
    psa10IndexEur: cm && cm.psa10IndexUsd && rate ? r2(cm.psa10IndexUsd * rate) : null
  };
}

async function soldPrices(card, today, refresh) {
  try {
    const r = await Sold.lookup({
      code: card.code, name: card.name, version: card.version, grade: 'PSA 10', language: 'en', site: 'de',
      printSet: card.printedIn, printName: card.setName, limit: LOOKUP_LIMIT, refresh, today
    });
    return {
      sales: r.sales, sales30: r.sales30, salesFound: r.salesFound, average: r.average, query: r.query, checked: r.checked,
      used: r.used.slice(0, 8).map(x => ({ date: x.date, priceEur: x.priceEur, title: x.title, url: x.url })),
      skipped: r.skipped.length, warnings: r.warnings, fromCache: r.fromCache,
      creditsCharged: r.credits ? r.credits.charged || 0 : 0, creditsRemaining: r.credits ? r.credits.remaining : null,
      source: r.source
    };
  } catch (e) {
    if (e instanceof Sold.SoldError) return { error: e.message, status: e.status };
    throw e;
  }
}

// lookups: 'none' (free prices only), 'needed' (SoldComps for the cards the screen picks) or a list of card ids.
async function analyzeSet({ set, lookups = 'none', ids, refresh = false, max = BATCH, seconds = SECONDS, today = new Date() } = {}) {
  const stopAt = Date.now() + seconds * 1000;
  const c = candidates(set);
  const s = api().settings();
  const research = researchOf(set);
  const want = ids && ids.length ? c.kept.filter(k => ids.includes(k.id)) : c.kept;
  if (ids && ids.length && !want.length) throw new ScanError('None of those ids are in the filtered list. Use the ids that filter_set returned, e.g. "OP06-118_p1".');
  const day = ymd(today);
  const lookupList = Array.isArray(lookups) ? lookups : null;
  if (!lookupList && !['none', 'needed'].includes(lookups)) throw new ScanError('"lookups" must be "none", "needed" or a list of card ids');
  if ((lookups === 'needed' || lookupList) && !Sold.hasKey()) throw new ScanError('No SoldComps key is set, so sold prices cannot be looked up. Run with lookups "none" and the graded prices stay unconfirmed.');

  const work = [];
  for (const card of want) {
    const old = read(cardFile(set, card.id));
    const priced = old && old.prices && old.prices.checked === day && !refresh;
    const wantsLookup = lookupList ? lookupList.includes(card.id) : lookups === 'needed' && old && old.needsLookup;
    const looked = old && old.prices && old.prices.sold && !old.prices.sold.error;
    if (!priced || (wantsLookup && (!looked || refresh))) work.push({ card, old, lookup: !!wantsLookup && (!looked || refresh) });
  }
  // New cards first, so a first pass reaches every card. Cards whose lookup failed before go last, so they never block the rest.
  const turn = w => (!w.old ? 0 : w.old.prices && w.old.prices.sold && w.old.prices.sold.error ? 2 : 1);
  work.sort((a, b) => turn(a) - turn(b));
  const now = work.slice(0, Math.max(1, max));
  const errors = [];
  let done = 0, stopped = '', failed = 0, inARow = 0;
  let credits = 0, creditsLeft = null;
  for (const { card, old, lookup: asked } of now) {
    if ((done && Date.now() > stopAt) || inARow >= 3) break; // three failures in a row: the site is down, so leave it alone
    const prices = old && old.prices && old.prices.checked === day && !refresh ? old.prices : Object.assign(await freePrices(card, refresh), { checked: day });
    if (prices.cardmarket && prices.cardmarket.error) errors.push(`${card.id}: ${prices.cardmarket.error}`);
    // A card priced for the first time in a "needed" pass is screened right away.
    const lookup = asked || (lookups === 'needed' && !old && judge(card, prices, research, s, today).needsLookup);
    if (lookup) {
      prices.sold = await soldPrices(card, today, refresh);
      if (prices.sold.error) {
        errors.push(`${card.id}: ${prices.sold.error}`);
        if (prices.sold.status === 402 || prices.sold.status === 401) { stopped = prices.sold.error; break; } // out of credits or a bad key
        failed++;
        inARow++;
        if (old && old.prices && old.prices.sold && !old.prices.sold.error) prices.sold = old.prices.sold; // a failed refresh keeps the sales it had
      } else {
        inARow = 0;
        credits += prices.sold.creditsCharged;
        if (prices.sold.creditsRemaining != null) creditsLeft = prices.sold.creditsRemaining;
      }
    } else if (old && old.prices && old.prices.sold) prices.sold = old.prices.sold;
    write(cardFile(set, card.id), Object.assign({}, card, { prices }, judge(card, prices, research, s, today), { judged: today.toISOString() }));
    done++;
  }
  // Every card already priced gets judged again with the newest research. No web calls.
  const results = [];
  for (const card of c.kept) {
    const f = read(cardFile(set, card.id));
    if (!f) continue;
    const again = Object.assign({}, f, judge(card, f.prices, research, s, today), { judged: today.toISOString() });
    write(cardFile(set, card.id), again);
    if (!(ids && ids.length) || ids.includes(card.id)) results.push(row(again));
  }
  const left = work.length - done;
  return {
    set: c.set, done, left, failedLookups: failed, creditsUsed: credits, creditsLeft,
    next: stopped ? `Stopped: ${stopped} Tell the user. The cards done so far are saved.`
      : inARow >= 3 ? `SoldComps looks down: ${failed} lookups failed, so the rest were not tried. No credits were used for them. Try again in some minutes, or go on without them: those cards stay in Needs exploration.`
      : failed ? `${failed} lookup${failed === 1 ? '' : 's'} failed. Try analyze_set once more; if they fail again, go on without them: those cards stay in Needs exploration.`
      : left ? `Call analyze_set again with the same lookups to do the ${left} card${left === 1 ? '' : 's'} left.` : 'All cards in this pass are done. Check set_scan_status.',
    errors, cards: results
  };
}

function row(f) {
  const best = f.best && f.options.find(o => o.id === f.best);
  return {
    id: f.id, card: f.label, category: f.category, best: best ? best.name : null, fit: best ? best.fit : null,
    buyUpTo: best ? best.buyUpTo : null, buys: best ? best.buys : null,
    why: best ? best.reasons[0] : (Calc.SKIP_REASONS.find(r => r.id === f.reason) || {}).name,
    needsLookup: f.needsLookup, soldLookedUp: !!(f.prices.sold && !f.prices.sold.error)
  };
}

/* ---------- where a scan stands ---------- */

async function status({ set } = {}) {
  const c = candidates(set);
  const r = researchOf(set);
  const files = c.kept.map(k => read(cardFile(set, k.id)));
  const done = files.filter(Boolean);
  const day = ymd(new Date());
  const unpriced = c.kept.filter((k, i) => !files[i]);
  const stale = done.filter(f => f.prices.checked !== day).length;
  const needed = done.filter(f => f.needsLookup && !(f.prices.sold && !f.prices.sold.error));
  const counts = { worth: 0, explore: 0, skip: 0 };
  for (const f of done) counts[f.category]++;
  const unknownPopular = [...new Set(c.kept.filter(k => popularity(k, r) == null).map(k => k.name))];
  let credits = null;
  if (Sold.hasKey()) {
    try { credits = await Sold.status(); } catch (e) { credits = null; }
  }
  const cost = { typical: needed.length * CREDITS_TYPICAL, most: needed.length * CREDITS_MAX };
  let next;
  if (!r.released || unknownPopular.length === c.kept.length) next = 'Research the set (release date, reprint news, which characters are popular) and save it with save_set_research.';
  else if (unpriced.length) next = `Run analyze_set with lookups "none" to get free prices for the ${unpriced.length} card${unpriced.length === 1 ? '' : 's'} left.`;
  else if (needed.length && Sold.hasKey()) next = `Ask the user before spending credits: ${needed.length} SoldComps lookup${needed.length === 1 ? '' : 's'}, about ${cost.typical} credits (at most ${cost.most})${credits && credits.creditsRemaining != null ? `, of ${credits.creditsRemaining} left this month` : ''}. If they agree, run analyze_set with lookups "needed". If not, go on to make_set_summary: those cards stay in Needs exploration.`;
  else next = 'Make the PDF with make_set_summary.';
  return {
    set: c.set, setName: c.setName, total: c.total, kept: c.kept.length, priced: done.length, notPricedYet: unpriced.map(k => k.id), pricedBeforeToday: stale,
    research: { released: r.released || null, reprint: r.reprint || null, popularityUnknown: unknownPopular },
    lookups: { needed: needed.map(f => ({ id: f.id, card: f.label })), done: done.filter(f => f.prices.sold && !f.prices.sold.error).length, creditsTypical: cost.typical, creditsAtMost: cost.most, creditsLeft: credits ? credits.creditsRemaining : null, keySet: Sold.hasKey() },
    categories: counts, next, folder: folder(set)
  };
}

/* ---------- 4. full reports and the PDF ---------- */

// The single check that explains a card best, as the input of make_card_report.
function reportBody(f, research) {
  const best = f.options.find(o => o.id === f.best);
  const sold = f.prices.sold && !f.prices.sold.error ? f.prices.sold : null;
  const cm = f.prices.cardmarket || {};
  const own = (research.cards && research.cards[f.id]) || {};
  const base = { name: `${f.code} ${f.label}`, released: f.input.release ? f.input.release.slice(0, 7) : undefined, reprint: f.input.reprint || undefined };
  const graded = Object.assign({}, base, { grade: 'PSA 10', sales: sold ? sold.sales : f.input.psa10Index ? [f.input.psa10Index] : [], sales30: sold ? sold.sales30 : undefined, unconfirmed: !sold || sold.sales.length < 3 });
  let check, card;
  if (best.id === 'rawflip') {
    check = 'raw';
    card = Object.assign({}, base, { trend: cm.trend, ask: best.buyUpTo, avg30: cm.avg30 || undefined, unconfirmed: f.input.rawUnsure });
  } else if (best.id === 'grade' || (best.id === 'gradehold' && !graded.sales.length)) {
    check = 'grade';
    card = Object.assign({}, base, { raw: f.input.raw || cm.trend, rawValue: cm.trend || undefined, psa10: sold ? sold.average : f.input.psa10Index, sales30: graded.sales30, unconfirmed: graded.unconfirmed });
  } else if (best.id === 'slabflip') {
    check = 'slab';
    card = Object.assign({}, graded, { ask: best.buyUpTo });
  } else {
    check = 'hold';
    const gradeCost = Calc.gradeCost(api().settings());
    const ask = best.id === 'gradehold' ? (f.input.raw || cm.trend) + gradeCost : best.buyUpTo;
    card = Object.assign({}, graded, { ask: r2(ask), rarity: f.version, popular: f.input.popular === true });
  }
  if (!(check === 'raw' ? card.trend > 0 && card.ask > 0 : check === 'grade' ? card.raw > 0 && card.psa10 > 0 : card.sales.length && card.ask > 0)) return null;
  const findings = [...(research.findings || []), ...(own.findings || [])].slice(0, 30);
  const comment = own.comment || `Part of the ${f.set} set scan: ${best.name.toLowerCase()} fits ${best.fit === 'yes' ? '' : 'only maybe '}at up to €${best.buyUpTo != null ? best.buyUpTo.toFixed(2) : '?'}. ${best.reasons[0]}`;
  return { check, card, research: findings, comment };
}

async function picture(card, stopAt = Infinity) {
  if (!card.image || !/^https:\/\//.test(card.image)) return null;
  const dir = path.join(web.CACHE_DIR(), 'images');
  const file = path.join(dir, `${card.id}.img`);
  try { return fs.readFileSync(file); } catch (e) { /* not saved yet */ }
  if (Date.now() > stopAt) return null;
  try {
    await web.politely('optcgapi', 500);
    const res = await web.fetch(card.image);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, buf);
    return buf;
  } catch (e) {
    return null;
  }
}

// Cheapest English raw copy on Cardmarket today, unless the page may show another printing.
const cheapestRaw = f => (f.input.rawUnsure ? null : (f.prices.cardmarket || {}).english || null);

const COLORS = { worth: '#1f6f43', explore: '#9a6700', skip: '#4b5563', yes: '#1f6f43', maybe: '#9a6700', no: '#6b7280', link: '#1a56db', soft: '#5f6368', ink: '#1a1a1a', line: '#dadce0', panel: '#f4f5f7' };
const TITLES = { worth: 'Worth buying', explore: 'Needs exploration', skip: 'Not worth buying' };
const BLURB = {
  worth: 'At least one way to make money fits your plan at the price shown. "Up to" is the most worth paying: buy only at that price or less.',
  explore: 'Could work, but a price is unconfirmed, sales are few or something is not checked yet. "What to check" says what.',
  skip: 'No way to make money fits your plan, grouped by the main reason.'
};
const HOW = {
  gradehold: 'Buy the raw card, send it to PSA, and keep the PSA 10 for up to 3 years.',
  hold: 'Buy a PSA 10 and keep it for up to 3 years.',
  grade: 'Buy the raw card, send it to PSA, and sell the slab.',
  slabflip: 'Buy a PSA 10 below the market and sell it soon. Only works when you find a cheap one.',
  rawflip: 'Buy the raw card below trend and resell it on Cardmarket.'
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = d => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const money = x => (x == null ? '—' : '€' + (x >= 1000 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2)));

async function makeSummary({ set, today = new Date(), reports = true, seconds = SECONDS } = {}) {
  const stopAt = Date.now() + seconds * 1000;
  const c = candidates(set);
  const research = researchOf(set);
  const files = c.kept.map(k => read(cardFile(set, k.id))).filter(Boolean);
  if (!files.length) throw new ScanError('No card has been analysed yet. Run analyze_set first.', 409);
  const missing = c.kept.length - files.length;
  const dir = folder(set);

  // Full report pages for the cards worth a closer look.
  const A = api();
  const reportDir = path.join(dir, 'reports');
  if (reports) fs.mkdirSync(reportDir, { recursive: true });
  for (const f of files) {
    f.reportFile = null;
    if (!reports || f.category === 'skip') continue;
    const body = reportBody(f, research);
    if (!body) continue;
    try {
      const file = path.join(reportDir, `${f.id}.html`);
      fs.writeFileSync(file, A.reportPage(A.buildReport(body)));
      f.reportFile = file;
    } catch (e) { /* a card without enough numbers for a report keeps its PDF entry */ }
  }

  const doc = new Pdf({ title: `${c.set} ${c.setName}: set scan` });
  const L = 40, R = doc.W - 40, Wd = R - L, BOTTOM = doc.H - 50;
  let y = 0;
  const pics = {};
  let noPicture = 0;
  // The interesting cards first, in case time runs out.
  for (const f of files.slice().sort((a, b) => (a.category === 'skip') - (b.category === 'skip'))) {
    const buf = await picture(f, stopAt);
    pics[f.id] = buf ? doc.picture(buf, f.category === 'skip' ? 90 : 200) : null;
    if (pics[f.id] == null) noPicture++;
  }
  const newPage = () => { doc.page(); y = 40; };
  const room = h => { if (y + h > BOTTOM) newPage(); };
  const byCat = cat => files.filter(f => f.category === cat);
  const credits = files.reduce((a, f) => a + (f.prices.sold && f.prices.sold.creditsCharged || 0), 0);
  const looked = files.filter(f => f.prices.sold && !f.prices.sold.error).length;

  /* cover */
  newPage();
  doc.line('ONE PIECE CARD GAME · SET SCAN', L, y, { size: 9, bold: true, color: COLORS.soft });
  y += 18;
  y += doc.text(`${c.set} ${c.setName}`, L, y, { size: 26, bold: true, width: Wd, gap: 1.15 });
  doc.line(`${longDate(today)} · checked against your plan "Trade raw cards, hold graded ones"`, L, y + 4, { size: 10.5, color: COLORS.soft });
  y += 34;
  doc.rect(L, y, Wd, 46, { fill: COLORS.panel, radius: 8 });
  const funnel = [[c.total, 'cards in the set'], [c.kept.length, 'kept by the filter'], [files.length, 'analysed'], [looked, 'with eBay sold prices']];
  funnel.forEach(([num, label], k) => {
    const x = L + 14 + k * (Wd / 4);
    doc.line(String(num), x, y + 8, { size: 17, bold: true });
    doc.line(label, x, y + 29, { size: 8.5, color: COLORS.soft });
  });
  y += 62;
  const boxW = (Wd - 20) / 3;
  ['worth', 'explore', 'skip'].forEach((cat, k) => {
    const x = L + k * (boxW + 10);
    doc.rect(x, y, boxW, 74, { fill: COLORS[cat], radius: 10 });
    doc.line(String(byCat(cat).length), x + 14, y + 10, { size: 30, bold: true, color: '#ffffff' });
    doc.line(TITLES[cat], x + 14, y + 50, { size: 11, bold: true, color: '#ffffff' });
  });
  y += 92;
  const top = byCat('worth').slice(0, 6);
  if (top.length) {
    doc.line('Worth buying, at a glance', L, y, { size: 13, bold: true });
    y += 22;
    for (const f of top) {
      const best = f.options.find(o => o.id === f.best);
      doc.text(`${f.label} · ${f.code}`, L, y, { size: 10, bold: true, width: 220, maxLines: 1 });
      const now = best.buys === 'PSA 10' ? null : cheapestRaw(f);
      doc.text(`${best.name}: ${best.buys} up to ${money(best.buyUpTo)}${now ? ` (today ${money(now)})` : ''}`, L + 225, y, { size: 10, color: COLORS.worth, width: Wd - 225, maxLines: 1 });
      y += 17;
    }
    // A verdict holds at the "up to" price, so say how many can really be bought for it today.
    const raws = byCat('worth').map(f => [f.options.find(o => o.id === f.best), cheapestRaw(f)]).filter(([b, now]) => b.buys !== 'PSA 10' && now);
    if (raws.length) {
      const ok = raws.filter(([b, now]) => now <= b.buyUpTo).length;
      y += doc.text(`"Today" is the cheapest English copy on Cardmarket. ${ok ? `${ok} of ${raws.length} can be bought at a price that fits today.` : 'None can be bought at a price that fits today: wait for a cheaper copy or haggle.'}`, L, y + 2, { size: 9, width: Wd, color: COLORS.soft }) + 4;
    }
    y += 10;
  }
  doc.line('How to read this', L, y, { size: 13, bold: true });
  y += 20;
  for (const st of Calc.STRATEGIES) {
    doc.line(st.name, L, y, { size: 9.5, bold: true });
    y += doc.text(HOW[st.id], L + 140, y, { size: 9.5, width: Wd - 140, color: COLORS.soft }) + 3;
  }
  y += 6;
  y += doc.text('Every verdict comes from the calculator, with the same rules as a single card check. A price that is not backed by real sales can never give "Worth buying": the card goes to Needs exploration instead. "Up to" is the highest price that still fits; buy only at that price or less.', L, y, { size: 9.5, width: Wd, color: COLORS.soft }) + 8;
  if (missing) y += doc.text(`${missing} kept card${missing === 1 ? ' was' : 's were'} not analysed yet and ${missing === 1 ? 'is' : 'are'} missing from this summary.`, L, y, { size: 9.5, width: Wd, bold: true, color: COLORS.explore }) + 6;
  doc.text(`Sources: card list OPTCG API · Cardmarket and TCGplayer prices via TCGGraph · Sold data by SoldComps.io (${looked} lookups, ${credits} credits). Calculations, not financial advice.`, L, BOTTOM - 14, { size: 8, width: Wd, color: COLORS.soft });

  /* the cards */
  const tile = f => {
    const best = f.best && f.options.find(o => o.id === f.best);
    const cm = f.prices.cardmarket || {};
    const sold = f.prices.sold && !f.prices.sold.error ? f.prices.sold : null;
    const reasons = best ? best.reasons : [];
    const also = f.also.map(id => f.options.find(o => o.id === id)).filter(Boolean);
    const textW = Wd - 100;
    const reasonText = (f.category === 'explore' ? 'What to check: ' : '') + reasons.join(' ');
    const reasonLines = Math.min(4, doc.wrap(reasonText, textW, 9).length);
    const h = Math.max(122, 71 + reasonLines * 11.7 + (also.length ? 13 : 0) + 22);
    room(h + 10);
    doc.rect(L, y, Wd, h, { stroke: COLORS.line, radius: 8 });
    if (pics[f.id] != null) doc.draw(pics[f.id], L + 8, y + 8, 76, 106);
    else doc.rect(L + 8, y + 8, 76, 106, { fill: COLORS.panel, radius: 4 });
    const x = L + 94;
    let ty = y + 9;
    doc.line(f.label, x, ty, { size: 12, bold: true });
    const chip = best ? (best.fit === 'yes' ? 'FITS' : 'MAYBE') : 'NO';
    const cw = doc.measure(chip, 7.5, true) + 12;
    doc.rect(R - 8 - cw, ty - 1, cw, 14, { fill: COLORS[best ? best.fit : 'no'], radius: 7 });
    doc.line(chip, R - 8 - cw, ty + 2, { size: 7.5, bold: true, color: '#ffffff', align: 'center', width: cw });
    ty += 16;
    doc.line(`${f.code} · ${f.versionName} · ${f.rarity}${f.code.slice(0, 4) !== f.printedIn ? ` · printed in ${c.set}` : ''}`, x, ty, { size: 8.5, color: COLORS.soft });
    ty += 15;
    if (best) {
      const isSlab = best.buys === 'PSA 10';
      const head = best.buyUpTo ? `${isSlab ? 'Buy a PSA 10' : 'Buy the raw card'} up to ${money(best.buyUpTo)}` : `No price that fits yet: ${best.name.toLowerCase()}`;
      const w = doc.line(head, x, ty, { size: 11.5, bold: true, color: COLORS[f.category] });
      const now = isSlab ? null : cheapestRaw(f);
      if (now && best.buyUpTo) doc.line(now <= best.buyUpTo ? `cheapest English copy today ${money(now)}` : `today's cheapest is ${money(now)}: wait or haggle`, x + w + 10, ty + 2, { size: 8.5, color: COLORS.soft });
    }
    ty += 17;
    const facts = [`Cardmarket trend ${money(cm.trend)}`, cm.avg30 && !f.input.rawUnsure ? `30-day ${money(cm.avg30)}` : null,
      f.input.rawUnsure && cm.tcgplayerUsd ? `TCGplayer $${cm.tcgplayerUsd.toFixed(2)}` : null,
      sold ? `PSA 10 ${money(sold.average)} (${sold.sales.length} sales, ${sold.sales30} in 30 days)` : f.prices.psa10IndexEur ? `PSA 10 index ${money(f.prices.psa10IndexEur)}, not sales` : 'no PSA 10 price'];
    doc.line(facts.filter(Boolean).join('  ·  '), x, ty, { size: 8.5 });
    ty += 14;
    ty += doc.text(reasonText, x, ty, { size: 9, width: textW, maxLines: 4, gap: 1.3, color: COLORS.ink });
    if (also.length) {
      doc.text(`${f.category === 'worth' ? 'Also fits' : 'Also possible'}: ${also.map(o => (o.buyUpTo ? `${o.name} (up to ${money(o.buyUpTo)})` : o.name)).join('; ')}`, x, ty + 1, { size: 8.5, width: textW, maxLines: 1, color: COLORS.soft });
      ty += 13;
    }
    let lx = x;
    const linkTo = (label, url) => {
      if (!url) return;
      const w = doc.line(label, lx, y + h - 16, { size: 8.5, color: COLORS.link });
      doc.link(lx, y + h - 17, w, 11, url);
      lx += w + 14;
    };
    linkTo('Full report', f.reportFile ? pathToFileURL(f.reportFile).href : null);
    linkTo('Prices on TCGGraph', cm.url || Graph.pageUrl(f.id));
    if (sold && sold.used[0]) linkTo('Newest eBay sale', sold.used[0].url);
    y += h + 10;
  };
  const row = f => {
    room(58);
    doc.rect(L, y, Wd, 52, { stroke: COLORS.line, radius: 6 });
    if (pics[f.id] != null) doc.draw(pics[f.id], L + 6, y + 5, 30, 42);
    const cm = f.prices.cardmarket || {};
    doc.line(f.label, L + 46, y + 8, { size: 10, bold: true });
    doc.line(`${f.code} · ${f.versionName} · trend ${money(cm.trend)}${f.prices.psa10IndexEur ? ` · PSA 10 index ${money(f.prices.psa10IndexEur)}` : ''}`, L + 46, y + 22, { size: 8.5, color: COLORS.soft });
    // The plainest reason first: the raw price, then grading, then the hold rules.
    const why = ['rawflip', 'grade', 'hold', 'slabflip', 'gradehold'].map(id => f.options.find(o => o.id === id)).filter(o => o && o.code === f.reason).map(o => o.reasons[0])[0] || '';
    doc.text(why, L + 46, y + 35, { size: 8.5, width: Wd - 56, maxLines: 1 });
    y += 58;
  };
  newPage(); // the cards start after the cover
  for (const cat of ['worth', 'explore', 'skip']) {
    const list = byCat(cat);
    if (!list.length) continue;
    if (y > 60) { room(300); if (y > 60) y += 10; }
    doc.rect(L, y, Wd, 50, { fill: COLORS[cat], radius: 10 });
    doc.line(`${TITLES[cat]} (${list.length})`, L + 16, y + 9, { size: 17, bold: true, color: '#ffffff' });
    doc.text(BLURB[cat], L + 16, y + 31, { size: 8.5, width: Wd - 32, maxLines: 1, color: '#ffffff' });
    y += 66;
    const groups = cat === 'skip'
      ? Calc.SKIP_REASONS.map(r => [r.name, null, list.filter(f => f.reason === r.id)])
      : Calc.STRATEGIES.map(st => [st.name, HOW[st.id], list.filter(f => f.best === st.id)]);
    for (const [name, how, cards] of groups) {
      if (!cards.length) continue;
      room(cat === 'skip' ? 90 : 170);
      doc.line(`${name} (${cards.length})`, L, y, { size: 13, bold: true, color: COLORS[cat] });
      y += 17;
      if (how) y += doc.text(how, L, y, { size: 9, width: Wd, color: COLORS.soft }) + 6;
      else y += 4;
      for (const f of cards) (cat === 'skip' ? row : tile)(f);
      y += 6;
    }
  }

  /* appendix */
  newPage();
  doc.line('What the filter left out', L, y, { size: 15, bold: true });
  y += 22;
  const dropped = Object.entries(c.droppedByRarity).map(([k, v]) => `${v} ${{ C: 'Common', UC: 'Uncommon', R: 'Rare', SR: 'Super Rare', SEC: 'Secret Rare', L: 'Leader' }[k] || k}`).join(', ');
  y += doc.text(`${c.total - c.kept.length} of ${c.total} cards: ${dropped}. Kept: every scarce version (alternate art, SP, manga, Treasure Rare, gold, Golden DON), and Secret or Super Rare normal arts worth at least €${c.minRaw} raw.`, L, y, { size: 9.5, width: Wd }) + 8;
  const near = (c.dropped || []).filter(d => d.rawGuessEur != null && (d.rarity === 'SEC' || d.rarity === 'SR')).sort((a, b) => b.rawGuessEur - a.rawGuessEur).slice(0, 8);
  if (near.length) y += doc.text(`Dearest normal arts left out: ${near.map(d => `${d.label} ${money(d.rawGuessEur)}`).join(', ')}.`, L, y, { size: 9, width: Wd, color: COLORS.soft }) + 12;
  doc.line('Set research', L, y, { size: 15, bold: true });
  y += 22;
  y += doc.text(`Released: ${research.released || 'not checked'}. Reprints: ${{ none: 'none found', rumour: 'only rumours', confirmed: 'confirmed' }[research.reprint] || 'not checked'}. Popular characters: ${(research.popular || []).join(', ') || 'not checked'}.`, L, y, { size: 9.5, width: Wd }) + 6;
  for (const x of research.findings || []) {
    room(30);
    y += doc.text(`${{ for: 'For', against: 'Against', open: 'Open' }[x.side]}: ${x.text}${x.source ? ` (${x.source})` : ''}`, L, y, { size: 9, width: Wd }) + 4;
  }
  y += 10;
  room(160);
  doc.line('Method and sources', L, y, { size: 15, bold: true });
  y += 22;
  const method = [
    `Cards: OPTCG API (optcgapi.com), English cards only. Pictures: the official card images it serves.`,
    `Raw prices: Cardmarket trend, 30-day average and cheapest English copy, read from TCGGraph (tcggraph.com) on ${longDate(today)}. When Cardmarket and TCGplayer differ more than 2.5 times, the raw price counts as unsure.`,
    `PSA 10 prices: eBay.de sold listings through SoldComps.io ("Sold data by SoldComps.io"), matched by title to the same version, language and grade. Cards without a lookup use TCGGraph's PSA 10 index, which is not sales and can never give "Worth buying".`,
    `Rules: your plan of 20 Dec 2026 and your settings (raw at most ${api().settings().rawMaxPct}% of trend, slabs at most ${api().settings().slabPctPrivate}% of the last-5 average, grading for a ${api().settings().target}% profit, the five hold rules).`,
    'These are calculations on public prices at one moment, not financial advice. Prices move: check them again before you buy.'
  ];
  for (const m of method) y += doc.text(m, L, y, { size: 9, width: Wd, color: COLORS.ink }) + 5;

  // Page numbers
  doc.pages.forEach((p, k) => {
    doc.cur = p;
    doc.line(`${c.set} set scan · ${longDate(today)}`, L, doc.H - 32, { size: 7.5, color: COLORS.soft });
    doc.line(`${k + 1} / ${doc.pages.length}`, L, doc.H - 32, { size: 7.5, color: COLORS.soft, align: 'right', width: Wd });
  });

  const file = path.join(dir, `${c.set} summary ${ymd(today)}.pdf`);
  fs.writeFileSync(file, doc.save());
  for (const f of files) write(cardFile(set, f.id), f);
  const pick = cat => byCat(cat).map(f => {
    const best = f.best && f.options.find(o => o.id === f.best);
    return { id: f.id, card: f.label, strategy: best ? best.name : null, buyUpTo: best ? best.buyUpTo : null, buys: best ? best.buys : null, cheapestRawToday: cheapestRaw(f), why: best ? best.reasons[0] : (Calc.SKIP_REASONS.find(r => r.id === f.reason) || {}).name };
  });
  return {
    set: c.set, setName: c.setName, file, pages: doc.pages.length, reports: files.filter(f => f.reportFile).length, reportFolder: reports ? reportDir : null,
    notAnalysed: missing, withoutPicture: noPicture, note: noPicture ? `${noPicture} card${noPicture === 1 ? ' has' : 's have'} no picture yet. Pictures are saved as they load, so make the summary once more to add them.` : undefined, lookups: looked, creditsUsed: credits,
    worth: pick('worth'), explore: pick('explore'), skip: pick('skip')
  };
}

/* ---------- command line, for the skills when the tools are not loaded ---------- */

async function cli(argv) {
  const [cmd, set, ...rest] = argv;
  const flag = k => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  const jobs = {
    filter: () => filterSet({ set, minRaw: Number(flag('min-raw')) || undefined }),
    research: () => saveResearch(Object.assign(JSON.parse(fs.readFileSync(rest[0], 'utf8')), { set })),
    analyze: () => analyzeSet({ set, lookups: flag('lookups') || 'none', ids: flag('ids') ? flag('ids').split(',') : undefined, max: Number(flag('max')) || 1000, seconds: 3600 }),
    status: () => status({ set }),
    summary: () => makeSummary({ set, seconds: 3600 })
  };
  if (!jobs[cmd] || !set) {
    console.error('Use: scan.js filter|research|analyze|status|summary OP-06 [research.json] [--lookups none|needed] [--ids A,B] [--min-raw 15]');
    return 1;
  }
  try {
    console.log(JSON.stringify(await jobs[cmd](), null, 2));
    return 0;
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}

if (require.main === module) cli(process.argv.slice(2)).then(code => { process.exitCode = code; });

module.exports = { filterSet, saveResearch, analyzeSet, status, makeSummary, judge, calcInput, reportBody, cli, ScanError, popularity, sameCharacter };
