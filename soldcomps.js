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
const DAYS = 90;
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
  fr: /\b(french|fran[cç]aise?|franz[oö]sisch|vf|fr)\b/i,
  en: /\b(english|englisch|eng|en)\b/i
};
const LANG_NAMES = { en: 'English', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', fr: 'French' };
const ALT = /\balt(ernat(e|ive))?[\s.-]*art\b|\balt\b|\baa\b|\bparallel\b|\balternat(e|ive)\b/i;
const MANGA = /\bmanga\b|\bcomic\b/i;
// "special" is often misspelled. "Color of Supreme King Haki" is the SP artwork from OP17, also when sellers call it alt art.
const SP = /\bsp\b|\bspe?c(ia|ai|a|i)l\b|\bspeical\b|\bsupreme king('?s)? haki\b/i;
const TR = /\btreasure\b/i;
const DON = /\bdon\b/i;
// Other printings that share the code: reprint sets, anniversary sets, promos and stamped cards.
const OTHER_PRINT = /anniversary|premium\s*booster|\bthe\s*best\b|\bprb[\s-]?\d*\b|fist of divine speed|\bpromo\b|championship|tournament|\bwinner\b|pre-?release|\bstamp(ed)?\b|\bserial(ised|ized)?\b|\bfinalist\b|\bjudge\b/i;
const SET_CODE = /\b(OP|EB|ST|PRB)[\s-]?(\d{2})(?!\d)/gi;

// What the title must show for each version (the ids of Calc.VERSIONS). Promos: see printingFault.
const VERSION_RULES = {
  sa: [t => ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'does not say alternate art'],
  manga: [t => MANGA.test(t), 'does not say manga'],
  sp: [t => SP.test(t) && !MANGA.test(t), 'does not say SP'],
  tr: [t => TR.test(t), 'does not say Treasure Rare'],
  don: [t => DON.test(t), 'does not say DON!!'],
  sec: [t => !ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'is another artwork'],
  sr: [t => !ALT.test(t) && !MANGA.test(t) && !SP.test(t) && !TR.test(t), 'is another artwork']
};
const VERSION_WORDS = { sa: 'alternate art', manga: 'manga', sp: 'SP', tr: 'Treasure Rare', don: 'DON!!', sec: 'normal art', sr: 'normal art', promo: 'promo' };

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

/* ---------- promo printings ---------- */

/* One code can have many printings: OP01-013 is a Romance Dawn alternate art, a Gift Collection card, a 25th
   Anniversary card and a 1st Anniversary promo, at very different prices.
   re: how a title shows the printing, after plain().
   apart: a title that says this is another card, unless this printing was asked for.
   reprint: a booster set, so not a promo. set: its code, when the name stands for one set. */
const PRINTINGS = [
  { name: 'Premium Booster', re: /\bpremium booster\b|\bthe best\b|\bprb ?\d*\b/, apart: true, reprint: true },
  { name: 'A Fist of Divine Speed', re: /\bfist of divine speed\b|\bop ?11\b/, set: 'OP11', apart: true, reprint: true },
  { name: 'Championship', re: /\bchampionships?\b/, apart: true },
  { name: 'Winner', re: /\bwinners?\b/, apart: true },
  { name: 'Finalist', re: /\bfinalists?\b/, apart: true },
  { name: 'Judge', re: /\bjudges?\b/, apart: true },
  { name: 'Serial number', re: /\bserial(i[sz]ed)?( number(s|ed)?)?\b/, apart: true },
  { name: 'Pre-Release', re: /\bprerelease\b/, apart: true },
  { name: 'Premium Card Collection', re: /\bpremium (card )?coll(ection)?\b/ },
  { name: 'Gift Collection', re: /\bgift( coll(ection)?)?\b/ },
  { name: 'Event Pack', re: /\bevent (pack|vol(ume)?)\b/ },
  { name: 'One Piece Day', re: /\bone piece day\b/ },
  { name: 'Shonen Jump', re: /\b(weekly )?shou?nen jump\b/ },
  { name: 'Ichiban Kuji', re: /\bichiban kuji\b/ },
  { name: '3 on 3 Cup', re: /\b3 on 3( cup)?\b/ }
];
const PROMO = /\b(promos?|promotional|anniversary|stamp(ed)?|tournament|prize|cup|bonus|event|exclusive|participa(nt|tion))\b/;
// Words in a printing's name that many right titles leave out.
const FILLER = new Set(('xx a an and of the set sets card cards pack packs vol volume edition ed version ver print printing coll collection ' +
  'promo promos promotional stamp stamped foil holo one piece tcg bandai english eng en japanese japan jpn jp sp special alt alternate alternative art aa').split(' '));
const CARD_CODE = /\b(?:(?:OP|EB|ST|PRB)[\s-]?\d{2}[\s#-]*\d{3}|P-\d{3})\b/gi;
/* English boosters can carry two set codes: "OP14-EB04" is The Azure Sea's Seven and "OP15-EB04" Adventure on Kami's
   Island. That is one set, not two. "OP14 EB04-007" is a set and a card code, so the EB part may not have a card number. */
const DOUBLE_SET = /\bOP[\s-]?(\d{2})[\s\/&+-]*EB[\s-]?(\d{2})(?!\d|[\s#-]*\d{3}\b)/gi;
const doubleSetsIn = t => [...t.matchAll(DOUBLE_SET)].map(m => ['OP' + m[1], 'EB' + m[2]]);
const setsIn = t => [...t.matchAll(SET_CODE)].map(m => (m[1] + m[2]).toUpperCase());
const yearName = y => y + ' Anniversary';
const yearsIn = p => [...new Set([...p.matchAll(/\b(\d{1,2}(?:st|nd|rd|th)) anniversary\b/g)].map(m => m[1]))];

// A title in small letters without accents and signs, with one spelling for each printing. Card code and grade become "xx".
function plain(t) {
  return t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(CARD_CODE, ' xx ').replace(/\b(psa|bgs|cgc|sgc|tag|ace)[\s-]*(gem\s*(mt|mint)\s*)?\d+(\.5)?/g, ' xx ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(ist|first)\b/g, '1st').replace(/\bsecond\b/g, '2nd').replace(/\bthird\b/g, '3rd').replace(/\bfourth\b/g, '4th')
    // "1st Anniv.", "1st Ann.", "1st Anv", "1st Prospect Anniversary", "25th Edition"
    .replace(/\b(\d{1,2}(?:st|nd|rd|th)) (?:[a-z]+ )?(?:an+iv[a-z]*|anv|ann)\b/g, '$1 anniversary')
    .replace(/\b25th(?! anniversary)( (edition|ed|year))?\b/g, '25th anniversary')
    .replace(/\ban+iv[a-z]*\b|\banv\b/g, 'anniversary')
    // CS next to a year is Championship: "CS 2023", "2023 CS", "CS 23-24"
    .replace(/\bcs ?(?=(20)?2\d\b)/g, 'championship ').replace(/\b(20\d\d) cs\b/g, '$1 championship')
    .replace(/\bchampionship (?:20)?(2\d)(?: (?:20)?(2\d))?\b/g, (m, a, b) => 'championship 20' + a + (b ? ' 20' + b : ''))
    .replace(/\bpre release\b/g, 'prerelease').replace(/\b(\d)on(\d)\b/g, '$1 on $2')
    .trim();
}

// Any other CS is Chinese (simplified), as in "OP08 CS Sanji", unless an event or the wanted language is named.
function isLang(l, t, wanted) {
  if (LANGS[l].test(t)) return true;
  return l === 'zh' && /\bcs\b(?! (winner|finalist|judge|champion|event|top|promo))/.test(plain(t)) && (wanted === 'zh' || !LANGS[wanted].test(t));
}

// "1st Anniversary" -> what a title must show to be that printing. null when no printing was named.
function parsePrinting(given) {
  const text = String(given || '').trim();
  if (!text) return null;
  const p = plain(text).replace(/\bcs\b/g, 'championship');
  const bare = text.replace(CARD_CODE, ' ').replace(DOUBLE_SET, 'OP$1'); // "OP14-EB04": EB04 alone could also be OP15-EB04
  const kinds = PRINTINGS.filter(k => k.re.test(p));
  let rest = plain(bare.replace(SET_CODE, ' ')).replace(/\bcs\b/g, 'championship');
  for (const y of yearsIn(p)) rest = rest.replace(y + ' anniversary', ' ');
  for (const k of kinds) rest = rest.replace(k.re, ' ');
  const out = { text, kinds, years: yearsIn(p), sets: [...new Set([...setsIn(bare), ...kinds.map(k => k.set).filter(Boolean)])], words: [...new Set(rest.split(' '))].filter(w => w && !FILLER.has(w)) };
  if (!out.kinds.length && !out.years.length && !out.sets.length && !out.words.length) {
    throw new SoldError('The printing must say what sets it apart, e.g. "1st Anniversary", "Event Pack Vol. 2" or "OP17".', 400);
  }
  return out;
}

// The printings a title names, without the ones that were asked for.
function otherPrintings(p, asked) {
  return [
    ...yearsIn(p).filter(y => !(asked && asked.years.includes(y))).map(yearName),
    ...PRINTINGS.filter(k => k.re.test(p) && !(asked && asked.kinds.includes(k))).map(k => k.name)
  ];
}

// The sets a title names, by code or by name.
const setsNamed = t => [...setsIn(t), ...PRINTINGS.filter(k => k.set && k.re.test(plain(t))).map(k => k.set)];

// Why a title is not the promo or the printing that was asked for, or ''.
function printingFault(t, want) {
  const p = plain(t);
  const asked = want.printing;
  const kinds = PRINTINGS.filter(k => k.re.test(p));
  const years = yearsIn(p);
  // Dragon Ball, hockey and other cards have numbers like P-033 too.
  if (want.promoCode && !/\bone ?piece\b|\bop ?tcg\b/.test(p)) return 'does not say One Piece';
  if (!asked) {
    const reprint = kinds.find(k => k.reprint);
    if (reprint) return `another printing (${reprint.name})`;
    return want.promoCode || kinds.length || PROMO.test(p) ? '' : 'does not name a promo';
  }
  const otherYear = asked.years.length ? years.find(y => !asked.years.includes(y)) : null;
  if (otherYear) return `another printing (${yearName(otherYear)})`;
  const other = kinds.find(k => k.apart && !asked.kinds.includes(k));
  if (other) return `another printing (${other.name})`;
  // Sellers often leave out which set an SP card came in, and a code seldom has two SP cards.
  const setNeeded = want.version !== 'sp';
  const words = p.split(' ');
  const fits = asked.years.every(y => years.includes(y)) &&
    asked.kinds.every(k => kinds.includes(k) || (k.reprint && !setNeeded)) &&
    asked.words.every(w => words.includes(w)) &&
    (!asked.sets.length || !setNeeded || setsNamed(t).some(x => asked.sets.includes(x)));
  if (fits) return '';
  const says = otherPrintings(p, asked);
  return `does not say ${asked.text}${says.length ? ` (says ${says.join(', ')})` : ''}`;
}

// "1st Anniversary (3), 4th Anniversary Winner (2)": the printings that the titles name, most first.
function printingCounts(titles, asked) {
  const n = new Map();
  for (const t of titles) {
    const name = otherPrintings(plain(t), asked).join(' ');
    if (name) n.set(name, (n.get(name) || 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1]).map(([name, k]) => `${name} (${k})`);
}

// Another printing in a normal lookup: reprint sets, promos and stamped cards.
function reprintFault(t, want) {
  const other = OTHER_PRINT.exec(t);
  if (other && !(want.printName && want.printName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').includes(other[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()))) {
    return `another printing (${other[0].trim()})`;
  }
  return '';
}

const FAR = 'price far from the rest';
const isOutlier = item => (item.flags || []).includes('outlier');

/* SoldComps looks for outliers among all printings of a code together, so a dear promo is always one. When the
   printing is named, a marked sale only goes when it is over twice or under half the middle of that printing's sales. */
function farFromPrinting(items) {
  const rest = items.filter(x => !isOutlier(x)).map(x => Number(x.price)).sort((a, b) => a - b);
  if (rest.length < 3) return () => false; // too few to say what the middle is
  const mid = (rest[(rest.length - 1) >> 1] + rest[rest.length >> 1]) / 2;
  return x => isOutlier(x) && (Number(x.price) > 2 * mid || Number(x.price) < mid / 2);
}

/* SoldComps can stop at 20 to 25 sales without saying so (seen on eBay.com, December 2026: 25 sales of OP13-001 from
   five days, though 100 from 90 days were asked for). A list that long whose oldest sale is well inside the 90 days is probably cut. */
const CUT_FROM = 20, CUT_GAP = 14;

// Why a sale is left out, or '' when it fits the card that was asked for.
function why(item, want) {
  const t = String(item.title || '');
  const flag = (item.flags || []).find(f => !(f === 'outlier' && want.printing)); // lookup() checks those itself
  if (flag) return { lot: 'several cards sold together', for_parts: 'damaged', box_only: 'case or box only', replica: 'replica', accessory: 'not the card itself', outlier: FAR }[flag] || `marked ${flag} by SoldComps`;
  if (item.best_offer_accepted && item.best_offer_price_known === false) return 'best offer, real price hidden by eBay';
  if (!(Number(item.price) > 0)) return 'no price';
  if (!want.gradeOk(t)) return `not a ${want.grade.text}`;
  for (const l of Object.keys(LANGS)) {
    if (l === want.language || l === 'en') continue;
    if (isLang(l, t, want.language)) return `${LANG_NAMES[l]} card`;
  }
  if (want.language !== 'en' && !isLang(want.language, t, want.language)) return `does not say ${LANG_NAMES[want.language]}`;
  const fault = want.printing || want.version === 'promo' ? printingFault(t, want) : reprintFault(t, want);
  if (fault) return fault;
  // A double code fits when one half does. If a later set was asked for, it must be that one: OP15-EB04 is not the OP17 card.
  const later = want.laterSets.length ? want.laterSets : want.sets;
  for (const pair of doubleSetsIn(t)) {
    if (want.sets.length && !pair.some(set => later.includes(set))) return `another set (${pair.join('-')})`;
  }
  for (const set of setsIn(t.replace(DOUBLE_SET, ' '))) {
    if (want.anyPrb && set.startsWith('PRB')) continue;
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

/* want: {code, name, version, printing, grade, language, site, exclude, refresh, today}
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
  const printing = parsePrinting(want.printing);
  const exclude = (want.exclude || []).map(w => String(w).toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean).slice(0, 8);

  // The printing is not in the search, so another printing of the same code comes from the cache for free.
  const minus = [];
  if (language === 'en') minus.push('japanese', 'jp');
  if (['sa', 'sec', 'sr', 'sp'].includes(want.version)) minus.push('manga');
  const q = [code, `"${g.grader.toLowerCase()} ${g.grade}"`, ...[...new Set([...minus, ...exclude])].map(w => '-' + w)].join(' ');
  const params = { q, site: SITES[site], days: DAYS, limit: want.limit || LIMIT };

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
  const laterSets = [printSet, ...(printing ? printing.sets : [])].filter(Boolean);
  const sets = cm[1] === 'P' ? [] : [(cm[1] + cm[2]).toUpperCase(), ...laterSets];
  const rule = {
    grade: g, gradeOk: gradeRule(g), language, version: want.version || '', sets, laterSets, printName: String(want.printName || ''),
    printing, promoCode: cm[1] === 'P', anyPrb: !!printing && !printing.sets.length && printing.kinds.some(k => k.name === 'Premium Booster')
  };
  const used = [], skipped = [];
  const isFar = printing ? farFromPrinting(data.items.filter(x => !why(x, rule))) : () => false;
  for (const x of data.items.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))) {
    const reason = why(x, rule) || (isFar(x) ? FAR : '');
    const row = { date: x.date, price: Number(x.price), currency: x.currency, priceEur: Number(x.price) > 0 ? eur(x) : null, title: x.title, url: x.url, auction: x.format === 'auction' };
    if (reason) skipped.push(Object.assign(row, { reason }));
    else used.push(row);
  }

  const today = want.today || new Date();
  const daysAgo = n => ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));
  const sales30 = used.filter(x => x.date >= daysAgo(30)).length;
  const oldest = data.items.map(x => String(x.date || '').slice(0, 10)).filter(Boolean).sort()[0] || null;
  const cut = data.count > data.returned || (data.items.length >= CUT_FROM && oldest > daysAgo(DAYS - CUT_GAP));
  const cut30 = cut && oldest > daysAgo(30); // then sales30 is a minimum

  const warnings = [];
  if (rule.version !== 'promo' && !VERSION_RULES[rule.version]) warnings.push('No version given, so different artworks of this code may be mixed. Check the titles.');
  const named = printingCounts(used.concat(skipped.filter(x => x.reason === FAR)).map(x => x.title), printing);
  if (rule.version === 'promo' && !printing) {
    warnings.push(`No printing given, so different promos of this code may be mixed.${named.length ? ` The titles name: ${named.join(', ')}.` : ''} Check the titles, or name the printing to look up, e.g. "1st Anniversary".`);
  } else if (printing && named.length > 1) {
    warnings.push(`The titles also name different printings: ${named.join(', ')}. Name the printing more exactly if they should not be mixed.`);
  }
  if (printing && printing.sets.length && rule.version === 'sp') {
    const silent = used.filter(x => !setsNamed(x.title).some(set => printing.sets.includes(set))).length;
    if (silent) warnings.push(`${silent} of the sales used ${silent === 1 ? 'does' : 'do'} not say ${printing.sets.join(' or ')}. SP titles often leave the set out, so they are kept.`);
  }
  if (cut) {
    warnings.push((data.count > data.returned
      ? `SoldComps found ${data.count} sales but sent the newest ${data.returned}, so older ones are not in the list.`
      : `SoldComps sent ${data.items.length} sales of this code, the oldest from ${oldest}, so the list is probably cut off and older sales are missing.`)
      + (cut30 ? ` It does not reach back 30 days: the real 30-day count can be higher than ${sales30}.` : '')
      + ' To reach further back, leave out common other printings with "exclude" (a new search, which costs credits).');
  }
  if (used.length < 5) warnings.push(`Only ${used.length} sale${used.length === 1 ? '' : 's'} of exactly this card ${cut ? `since ${oldest}` : `in ${DAYS} days`}.`);
  if (site === 'de') warnings.push('Counts the sales SoldComps finds on eBay.de, which also lists many sellers from abroad. Sales on other eBay sites can be missing, so the 30-day count may be low.');
  warnings.push('The card is matched by the listing title only. Open the listings if a price looks odd.');

  return {
    card: [code, want.name].filter(Boolean).join(' '), grade: g.text, version: VERSION_WORDS[rule.version] || 'any', printing: printing ? printing.text : null, language: LANG_NAMES[language],
    site: `ebay.${site === 'de' ? 'de' : 'com'}`, query: q, checked: ymd(today), fromCache: cached,
    sales: used.slice(0, 5).map(x => x.priceEur), sales30, sales30IsMinimum: cut30, salesFound: used.length, oldestSale: oldest, listCut: cut,
    average: used.length ? r2(used.slice(0, 5).reduce((a, x) => a + x.priceEur, 0) / Math.min(5, used.length)) : null,
    dollarRate: fx ? { eurPerUsd: fx.rate, date: fx.date, source: 'European Central Bank' } : null,
    credits: cached ? { charged: 0, remaining: null } : data.credits,
    used, skipped, warnings,
    source: 'Sold data by SoldComps.io', sourceUrl: 'https://www.soldcomps.io/'
  };
}

module.exports = { lookup, status, hasKey, setFetch, SoldError, parseGrade, VERSION_WORDS, ENV_FILE };
