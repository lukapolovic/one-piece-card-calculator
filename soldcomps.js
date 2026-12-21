/* Looks up eBay sold prices through SoldComps.io (https://www.soldcomps.io).
   Needs a SoldComps API key in .env (SOLDCOMPS_API_KEY=...) or in the environment.
   The key is only ever sent to SoldComps, in a header. It is never logged or returned.

   SoldComps costs credits: 20 a search plus 1 for each sale it returns (2,000 free a month).
   Answers are kept in cache/ for 12 hours, so asking again for the same card is free. */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const web = require('./web.js');

const ENV_FILE = process.env.CARD_CALC_ENV || path.join(__dirname, '.env');
const CACHE_DIR = process.env.CARD_CALC_CACHE || path.join(__dirname, 'cache');
const BASE = 'https://www.soldcomps.io/v1';
const LIMIT = 100;            // sales read per search: 120 credits at most
const CACHE_HOURS = 12;
const SITES = { de: 'EBAY_DE', us: 'EBAY_US' };

const setFetch = web.setFetch; // for tests: replaces the fetch of every lookup

class SoldError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/* ---------- the key ---------- */

// SOLDCOMPS_API_KEY from the environment, else from .env. Never printed anywhere.
function key() {
  if (process.env.SOLDCOMPS_API_KEY && process.env.SOLDCOMPS_API_KEY.trim()) return process.env.SOLDCOMPS_API_KEY.trim();
  let text;
  try {
    text = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (e) {
    return '';
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?SOLDCOMPS_API_KEY\s*=\s*(.*)$/.exec(line);
    if (m) return m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return '';
}
const hasKey = () => key() !== '';

const NO_KEY = 'No SoldComps key yet. Put it in the .env file in the calculator folder (SOLDCOMPS_API_KEY=...), then try again.';

async function call(url, headers) {
  let res;
  try {
    res = await web.fetch(url, { headers: Object.assign({ Accept: 'application/json' }, headers) });
  } catch (e) {
    throw new SoldError('Could not reach SoldComps. Check the internet connection and try again.');
  }
  let body = null;
  try {
    body = await res.json();
  } catch (e) { /* not JSON */ }
  return { res, body };
}

// What SoldComps said, in plain words. Its answer is never passed on as it is.
function problem(res, body) {
  const code = body && body.error && body.error.code;
  const s = res.status;
  if (s === 401) return new SoldError('SoldComps refused the key in .env. Check that it is copied whole, or make a new key on soldcomps.io.', 401);
  if (s === 402) return new SoldError('No SoldComps credits left this month. They come back on the 1st.', 402);
  if (s === 429) return new SoldError('Too many lookups in one minute. Wait a minute and try again.', 429);
  if (s === 503) return new SoldError('SoldComps has used up its free searches for today. Try again after midnight UTC.', 503);
  if (s === 400) return new SoldError(`SoldComps did not accept the search${body && body.error && body.error.param ? ` (${body.error.param})` : ''}.`, 400);
  if (s >= 500) return new SoldError('eBay did not answer SoldComps cleanly. Try again in a few minutes. No credits were used.', 502);
  return new SoldError(`SoldComps answered with an error (${s}${code ? ', ' + code : ''}).`, 502);
}

// Whether a key is set and, if so, how many credits are left. Checking costs nothing.
async function status() {
  const k = key();
  if (!k) return { keySet: false, message: NO_KEY };
  const { res, body } = await call(`${BASE}/usage`, { Authorization: `Bearer ${k}` });
  if (!res.ok) {
    const e = problem(res, body);
    return { keySet: true, keyWorks: res.status === 401 ? false : null, message: e.message };
  }
  const pick = (...names) => {
    for (const n of names) {
      const v = n.split('.').reduce((o, p) => (o == null ? o : o[p]), body);
      if (v != null && typeof v !== 'object') return v;
    }
    return null;
  };
  return {
    keySet: true,
    keyWorks: true,
    plan: pick('plan', 'plan.name'),
    // total_remaining = this month's credits plus bought ones. credits_remaining counts only bought ones.
    creditsRemaining: pick('total_remaining', 'remaining', 'credits.remaining'),
    creditsUsed: pick('used', 'credits.used', 'credits_used'),
    creditsPerMonth: pick('limit', 'credits.limit'),
    resetsAt: pick('credits.resets_at', 'resets_at', 'reset_at', 'period.end'),
    message: 'The SoldComps key works.'
  };
}

/* ---------- reading the listing titles ---------- */

const LANGS = {
  ja: /\b(japanese|japan|japanisch|jpn|jap|jp)\b|日本/i,
  zh: /\b(chinese|chinesisch|simplified|traditional|chn|cn)\b/i,
  ko: /\b(korean|koreanisch|kor|kr)\b/i,
  fr: /\b(french|fran[cç]ais|franz[oö]sisch|vf)\b/i,
  en: /\b(english|englisch|eng|en)\b/i
};
const LANG_NAMES = { en: 'English', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', fr: 'French' };
const ALT = /\balt(ernat(e|ive))?[\s.-]*art\b|\balt\b|\baa\b|\bparallel\b|\balternat(e|ive)\b/i;
const MANGA = /\bmanga\b|\bcomic\b/i;
const SP = /\bsp\b|\bspecial\b/i;
const TR = /\btreasure\b/i;
const DON = /\bdon\b/i;
// Other printings that share the code: reprint sets, anniversary sets, promos and stamped cards.
const OTHER_PRINT = /anniversary|premium\s*booster|\bthe\s*best\b|\bprb[\s-]?\d*\b|fist of divine speed|\bpromo\b|championship|tournament|\bwinner\b|pre-?release|\bstamp(ed)?\b|\bserial(ised|ized)?\b|\bfinalist\b|\bjudge\b/i;
const SET_CODE = /\b(OP|EB|ST|PRB)[\s-]?(\d{2})(?!\d)/gi;

// What the title must show for each version (the ids of Calc.VERSIONS).
const VERSION_RULES = {
  sa: [t => ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'does not say alternate art'],
  manga: [t => MANGA.test(t), 'does not say manga'],
  sp: [t => SP.test(t) && !MANGA.test(t), 'does not say SP'],
  tr: [t => TR.test(t), 'does not say Treasure Rare'],
  don: [t => DON.test(t), 'does not say DON!!'],
  sec: [t => !ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'is another artwork'],
  sr: [t => !ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'is another artwork']
};
const VERSION_WORDS = { sa: 'alternate art', manga: 'manga', sp: 'SP', tr: 'Treasure Rare', don: 'DON!!', sec: 'normal art', sr: 'normal art' };

// "PSA 10" -> {grader: "PSA", grade: "10"}
function parseGrade(g) {
  const m = /^\s*(PSA|BGS|CGC|SGC|TAG|ACE)\s*([0-9]+(?:\.5)?)\s*(.*)$/i.exec(String(g || 'PSA 10'));
  if (!m) throw new SoldError('The grade must look like "PSA 10", "PSA 9", "BGS 9.5" or "CGC 10".', 400);
  return { grader: m[1].toUpperCase(), grade: m[2], black: /black/i.test(m[3]), text: `${m[1].toUpperCase()} ${m[2]}${/black/i.test(m[3]) ? ' Black Label' : ''}` };
}

function gradeRule(g) {
  const num = g.grade.replace('.', '\\.');
  const re = new RegExp(`\\b${g.grader}\\s*-?\\s*(gem\\s*(mt|mint)\\s*)?${num}(?![\\d.])`, 'i');
  return t => re.test(t) && (g.black ? /black/i.test(t) : !(g.grader === 'BGS' && /black\s*label/i.test(t)));
}

// Why a sale is left out, or '' when it fits the card that was asked for.
function why(item, want) {
  const t = String(item.title || '');
  if (item.flags && item.flags.length) return { lot: 'several cards sold together', for_parts: 'damaged', box_only: 'case or box only', replica: 'replica', accessory: 'not the card itself', outlier: 'price far from the rest' }[item.flags[0]] || `marked ${item.flags[0]} by SoldComps`;
  if (item.best_offer_accepted && item.best_offer_price_known === false) return 'best offer, real price hidden by eBay';
  if (!(Number(item.price) > 0)) return 'no price';
  if (!want.gradeOk(t)) return `not a ${want.grade.text}`;
  for (const [l, re] of Object.entries(LANGS)) {
    if (l === want.language || l === 'en') continue;
    if (re.test(t)) return `${LANG_NAMES[l]} card`;
  }
  if (want.language !== 'en' && !LANGS[want.language].test(t)) return `does not say ${LANG_NAMES[want.language]}`;
  const other = OTHER_PRINT.exec(t);
  if (other && !(want.printName && want.printName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').includes(other[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()))) {
    return `another printing (${other[0].trim()})`;
  }
  for (const m of t.matchAll(SET_CODE)) {
    const set = (m[1] + m[2]).toUpperCase();
    if (want.sets.length && !want.sets.includes(set)) return `another set (${set})`;
  }
  const rule = VERSION_RULES[want.version];
  if (rule && !rule[0](t)) return rule[1];
  return '';
}

/* ---------- the lookup ---------- */

function cacheFile(params) {
  const h = crypto.createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 24);
  return path.join(CACHE_DIR, `soldcomps-${h}.json`);
}
function fromCache(params) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(params), 'utf8'));
    if (Date.now() - Date.parse(c.savedAt) < CACHE_HOURS * 3600e3) return c;
  } catch (e) { /* none */ }
  return null;
}
function toCache(params, data) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(cacheFile(params), JSON.stringify(Object.assign({ savedAt: new Date().toISOString() }, data)));
  } catch (e) { /* the cache is only a saving */ }
}

async function usdToEur() {
  try {
    return await web.usdToEur();
  } catch (e) {
    throw new SoldError('Could not get today\'s dollar rate from the European Central Bank. Try again, or use site "de".');
  }
}

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const r2 = x => Math.round(x * 100) / 100;

/* want: {code, name, version, grade, language, site, exclude, refresh, today}
   Returns the sales of exactly that card, newest first, in EUR, and the ones left out with the reason. */
async function lookup(want) {
  const k = key();
  if (!k) throw new SoldError(NO_KEY, 400);
  const code = String(want.code || '').trim().toUpperCase().replace(/\s+/g, '-');
  const cm = /^(OP|EB|ST|PRB)-?(\d{2})-(\d{3})$/.exec(code) || /^(P)-(\d{3})$/.exec(code);
  if (!cm) throw new SoldError('The card code must look like "OP06-119", "EB01-006", "ST01-012" or "P-001".', 400);
  const g = parseGrade(want.grade);
  const language = want.language || 'en';
  const site = want.site || 'de';
  const exclude = (want.exclude || []).map(w => String(w).toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean).slice(0, 8);

  const minus = [];
  if (language === 'en') minus.push('japanese', 'jp');
  if (['sa', 'sec', 'sr', 'sp'].includes(want.version)) minus.push('manga');
  const q = [code, `"${g.grader.toLowerCase()} ${g.grade}"`, ...[...new Set([...minus, ...exclude])].map(w => '-' + w)].join(' ');
  const params = { q, site: SITES[site], days: 90, limit: want.limit || LIMIT };

  let data = want.refresh ? null : fromCache(params);
  const cached = !!data;
  if (!data) {
    const url = `${BASE}/sold?${new URLSearchParams(Object.assign({}, params, { days: String(params.days), limit: String(params.limit) }))}`;
    const { res, body } = await call(url, { Authorization: `Bearer ${k}` });
    if (!res.ok || !body || !Array.isArray(body.items)) throw problem(res, body || {});
    data = {
      count: body.count, returned: body.returned != null ? body.returned : body.items.length,
      credits: body.credits ? { charged: body.credits.charged, remaining: body.credits.remaining } : null,
      items: body.items.map(x => ({
        id: x.item_id, title: x.title, price: x.sold_price && x.sold_price.value, currency: x.sold_price && x.sold_price.currency,
        date: x.sold_at, format: x.buying_format, best_offer_accepted: x.best_offer_accepted, best_offer_price_known: x.best_offer_price_known,
        flags: x.flags || [], url: x.url
      }))
    };
    toCache(params, data);
  }

  let fx = null;
  if (data.items.some(x => x.currency && x.currency !== 'EUR')) {
    if (data.items.some(x => x.currency !== 'EUR' && x.currency !== 'USD')) throw new SoldError('SoldComps sent prices in a currency the calculator cannot convert.');
    fx = await usdToEur();
  }
  const eur = x => (x.currency === 'USD' ? r2(x.price * fx.rate) : r2(Number(x.price)));

  // printSet/printName: the set a reprint came in, e.g. an OP05 SP card printed in OP06 "Wings of the Captain".
  const printSet = String(want.printSet || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const sets = cm[1] === 'P' ? [] : [(cm[1] + cm[2]).toUpperCase(), printSet].filter(Boolean);
  const rule = { grade: g, gradeOk: gradeRule(g), language, version: want.version || '', sets, printName: String(want.printName || '') };
  const used = [], skipped = [];
  for (const x of data.items.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
    const reason = why(x, rule);
    const row = { date: x.date, price: Number(x.price), currency: x.currency, priceEur: Number(x.price) > 0 ? eur(x) : null, title: x.title, url: x.url, auction: x.format === 'auction' };
    if (reason) skipped.push(Object.assign(row, { reason }));
    else used.push(row);
  }

  const today = want.today || new Date();
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);
  const sales30 = used.filter(x => x.date >= ymd(since)).length;

  const warnings = [];
  if (!rule.version || !VERSION_RULES[rule.version]) warnings.push('No version given, so different artworks of this code may be mixed. Check the titles.');
  if (data.count > data.returned) warnings.push(`SoldComps found ${data.count} sales but sent the newest ${data.returned}, so older ones are not in the list.`);
  if (used.length < 5) warnings.push(`Only ${used.length} sale${used.length === 1 ? '' : 's'} of exactly this card in 90 days.`);
  if (site === 'de') warnings.push('Counts the sales SoldComps finds on eBay.de, which also lists many sellers from abroad. Sales on other eBay sites can be missing, so the 30-day count may be low.');
  warnings.push('The card is matched by the listing title only. Open the listings if a price looks odd.');

  return {
    card: [code, want.name].filter(Boolean).join(' '), grade: g.text, version: VERSION_WORDS[rule.version] || 'any', language: LANG_NAMES[language],
    site: `ebay.${site === 'de' ? 'de' : 'com'}`, query: q, checked: ymd(today), fromCache: cached,
    sales: used.slice(0, 5).map(x => x.priceEur), sales30, salesFound: used.length,
    average: used.length ? r2(used.slice(0, 5).reduce((a, x) => a + x.priceEur, 0) / Math.min(5, used.length)) : null,
    dollarRate: fx ? { eurPerUsd: fx.rate, date: fx.date, source: 'European Central Bank' } : null,
    credits: cached ? { charged: 0, remaining: null } : data.credits,
    used, skipped, warnings,
    source: 'Sold data by SoldComps.io', sourceUrl: 'https://www.soldcomps.io/'
  };
}

module.exports = { lookup, status, hasKey, setFetch, SoldError, parseGrade, VERSION_WORDS, ENV_FILE };
