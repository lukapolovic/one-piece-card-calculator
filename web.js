/* Shared web access for the lookups: one fetch that tests can replace, a small file cache,
   and today's dollar rate. Plain Node 18+, no dependencies. */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_DIR = () => process.env.CARD_CALC_CACHE || path.join(__dirname, 'cache');
const RATE_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR';
const AGENT = 'one-piece-card-calculator (personal use)';

let fetcher = (...a) => globalThis.fetch(...a);
let pauses = true;
const setFetch = f => { fetcher = f; pauses = false; }; // for tests: a fake site needs no pauses
const fetch = (url, opt = {}) => fetcher(url, Object.assign({ signal: AbortSignal.timeout(30000) }, opt, {
  headers: Object.assign({ 'User-Agent': AGENT }, opt.headers)
}));

class WebError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/* ---------- cache: one JSON file per answer, kept for a number of hours ---------- */

function cacheFile(kind, key) {
  const h = crypto.createHash('sha256').update(typeof key === 'string' ? key : JSON.stringify(key)).digest('hex').slice(0, 24);
  return path.join(CACHE_DIR(), `${kind}-${h}.json`);
}
function cached(kind, key, hours) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(kind, key), 'utf8'));
    if (Date.now() - Date.parse(c.savedAt) < hours * 3600e3) return c.data;
  } catch (e) { /* none */ }
  return null;
}
function keep(kind, key, data) {
  try {
    fs.mkdirSync(CACHE_DIR(), { recursive: true });
    fs.writeFileSync(cacheFile(kind, key), JSON.stringify({ savedAt: new Date().toISOString(), data }));
  } catch (e) { /* the cache is only a saving */ }
  return data;
}

/* ---------- today's dollar rate (European Central Bank) ---------- */

async function usdToEur() {
  const hit = cached('usd-eur', 'rate', 12);
  if (hit) return hit;
  let res, body;
  try {
    res = await fetch(RATE_URL, { headers: { Accept: 'application/json' } });
    body = await res.json();
  } catch (e) {
    throw new WebError('Could not get today\'s dollar rate from the European Central Bank. Check the internet connection and try again.');
  }
  const rate = body && body.rates && body.rates.EUR;
  if (!res.ok || !(rate > 0)) throw new WebError('Could not get today\'s dollar rate from the European Central Bank. Try again later.');
  return keep('usd-eur', 'rate', { rate, date: body.date, source: 'European Central Bank' });
}

// One request at a time per site, with a pause in between, so free sites are not hammered.
const last = {};
async function politely(site, ms) {
  if (!pauses) return;
  const wait = (last[site] || 0) + ms - Date.now();
  last[site] = Math.max(Date.now(), (last[site] || 0) + ms);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}

module.exports = { fetch, setFetch, WebError, cached, keep, usdToEur, politely, CACHE_DIR };
