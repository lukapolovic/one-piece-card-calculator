/* Free prices for one card from its TCGGraph page (tcggraph.com, card pages are open to tools by its robots.txt):
   Cardmarket trend, 7- and 30-day averages, the cheapest English copy, TCGplayer, and TCGGraph's PSA 10 index.
   Cached for 12 hours, one page at a time. Never uses tcggraph.com/api/, which robots.txt closes. */
'use strict';

const web = require('./web.js');

const CACHE_HOURS = 12;

// "OP06-118_p1" -> "op_op06_118_p1"
function pageId(id) {
  const m = /^(OP|EB|ST|PRB)(\d{2})-(\d{3})(_p\d+)?$/i.exec(String(id || '').trim());
  if (!m) return null;
  return `op_${m[1].toLowerCase()}${m[2]}_${m[3]}${(m[4] || '').toLowerCase()}`;
}
const pageUrl = id => `https://tcggraph.com/cards/${pageId(id)}`;

const money = s => (s == null ? null : Number(String(s).replace(/,/g, '')));
function grab(text, re) {
  const m = re.exec(text);
  return m ? money(m[1]) : null;
}
const plain = html => html
  .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ');

// Reads the figures from the page. Exported for tests.
function parse(html) {
  const meta = (/<meta name="description" content="([^"]*)"/i.exec(html) || [])[1] || '';
  const text = plain(html);
  const N = '([\\d,]+(?:\\.\\d+)?)';
  return {
    title: (/^(.*?) price:/.exec(meta) || [])[1] || null,
    trend: grab(meta, new RegExp(`trend €${N}`)),
    from: grab(meta, new RegExp(`Cardmarket from €${N}`)),
    english: grab(meta, new RegExp(`English €${N}`)),
    tcgplayerUsd: grab(meta, new RegExp(`TCGplayer \\$${N}`)),
    psa10IndexUsd: grab(meta, new RegExp(`PSA 10 \\$${N}`)),
    avg7: grab(text, new RegExp(`7-day average €${N}`)),
    avg30: grab(text, new RegExp(`7-day average €[\\d,.]+, 30-day €${N}`)),
    gradedSoldYear: grab(text, /([\d,]+) sold in the last year, all grades/)
  };
}

async function prices(id, { refresh } = {}) {
  const pid = pageId(id);
  if (!pid) return null;
  const hit = refresh ? null : web.cached('tcggraph', pid, CACHE_HOURS);
  if (hit) return Object.assign({}, hit, { fromCache: true });
  await web.politely('tcggraph', 1500);
  let res, html;
  try {
    res = await web.fetch(pageUrl(id), { headers: { Accept: 'text/html' } });
    html = await res.text();
  } catch (e) {
    return { url: pageUrl(id), error: 'TCGGraph could not be reached' };
  }
  if (res.status === 404) return web.keep('tcggraph', pid, { url: pageUrl(id), error: 'TCGGraph has no page for this card' });
  if (!res.ok) return { url: pageUrl(id), error: `TCGGraph answered with an error (${res.status})` };
  const p = parse(html);
  const today = new Date();
  return web.keep('tcggraph', pid, Object.assign({ url: pageUrl(id), checked: today.toISOString().slice(0, 10), source: 'TCGGraph (Cardmarket and TCGplayer prices)' }, p));
}

module.exports = { prices, parse, pageId, pageUrl };
