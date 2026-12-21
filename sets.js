/* Every card of a One Piece set, from the free OPTCG API (optcgapi.com, English cards only),
   and the filter that keeps only the versions worth looking at.
   The API's owner asks for few calls, so a set is fetched at most once a day. */
'use strict';

const Calc = require('./calc.js');
const web = require('./web.js');

const BASE = 'https://optcgapi.com/api';
const CACHE_HOURS = 24;

class SetError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// "op06", "OP 06", "OP-06" -> "OP-06". Starter decks: "ST-01". Extra and premium boosters: "EB-01", "PRB-01".
function setId(v) {
  const m = /^\s*(OP|EB|ST|PRB)\s*-?\s*(\d{1,2})\s*$/i.exec(String(v || ''));
  if (!m) throw new SetError('The set must look like "OP-06", "EB-01", "PRB-01" or "ST-01".');
  return `${m[1].toUpperCase()}-${m[2].padStart(2, '0')}`;
}
const setFolder = id => id.replace('-', ''); // "OP-06" -> "OP06", as in card codes

/* ---------- which version a card is, from its name and code ---------- */

// The API names other artworks like "Roronoa Zoro (Alternate Art) (Manga)", "Rebecca (SP)", "Nami (TR)".
// "Hody Jones (035)" only tells two cards with the same name apart.
function versionOf(entry) {
  const name = String(entry.card_name || '');
  const tags = [...name.matchAll(/\(([^)]*)\)/g)].map(m => m[1].trim().toLowerCase()).filter(t => !/^\d+$/.test(t));
  const has = re => tags.some(t => re.test(t));
  const parallel = /_p\d+$/i.test(entry.card_image_id || '');
  if (has(/manga|comic/)) return 'manga';
  if (has(/^tr$|treasure/)) return 'tr';
  if (has(/\bgold\b|\bsilver\b/)) return 'gold';
  if (has(/^sp$|special/)) return 'sp';
  if (has(/alternate|alt art|parallel/) || parallel) return 'sa';
  const rarity = String(entry.rarity || '').toUpperCase();
  if (rarity === 'SEC') return 'sec';
  if (rarity === 'SR') return 'sr';
  return 'other';
}
const character = name => String(name || '').replace(/\s*\([^)]*\)/g, '').trim();

function card(entry, set) {
  const id = String(entry.card_image_id || entry.card_set_id || '').toUpperCase().replace(/_P(\d+)$/, '_p$1');
  const code = String(entry.card_set_id || id.replace(/_p\d+$/, '')).toUpperCase();
  const version = versionOf(entry);
  const v = Calc.version(version);
  return {
    id, code, name: character(entry.card_name), label: String(entry.card_name || '').replace(/\s*\(\d+\)/, '').trim(),
    rarity: String(entry.rarity || '').toUpperCase(), type: entry.card_type || null,
    version, versionName: v ? v.name : 'Normal art', scarce: v ? v.scarce : false,
    set: set.id, setName: set.name, printedIn: setFolder(set.id), reprintFrom: code.slice(0, code.indexOf('-')) !== setFolder(set.id) ? code.slice(0, code.indexOf('-')) : null,
    tcgplayerUsd: Number(entry.market_price) > 0 ? Number(entry.market_price) : null,
    image: entry.card_image || null
  };
}

/* ---------- fetching ---------- */

async function getJson(url) {
  await web.politely('optcgapi', 1500);
  let res, body;
  try {
    res = await web.fetch(url, { headers: { Accept: 'application/json' } });
    body = await res.json();
  } catch (e) {
    throw new SetError('Could not reach the OPTCG card list (optcgapi.com). Check the internet connection and try again.', 502);
  }
  if (res.status === 404 || (body && !Array.isArray(body) && /not found/i.test(JSON.stringify(body)))) return null;
  if (!res.ok || !Array.isArray(body)) throw new SetError(`The OPTCG card list answered with an error (${res.status}). Try again later.`, 502);
  return body;
}

// Every card of a set, normal and other artworks. Cached for a day.
async function getSet(value, { refresh } = {}) {
  const id = setId(value);
  let entries = refresh ? null : web.cached('optcg-set', id, CACHE_HOURS);
  const fromCache = !!entries;
  if (!entries) {
    entries = await getJson(`${BASE}/${id.startsWith('ST') ? 'decks' : 'sets'}/${id}/`);
    if (!entries || !entries.length) throw new SetError(`The OPTCG card list has no cards for ${id}. It only has English sets that are out.`, 404);
    web.keep('optcg-set', id, entries);
  }
  const name = (entries.find(e => (e.set_id || '').toUpperCase() === id && e.set_name) || entries[0]).set_name || id;
  const set = { id, name };
  const cards = entries.map(e => card(e, set)).sort((a, b) => (a.id < b.id ? -1 : 1));
  return { set: id, setName: name, cards, fromCache, source: 'OPTCG API (optcgapi.com), English cards, prices from TCGplayer in USD' };
}

/* ---------- the filter ---------- */

// Keeps the scarce versions, and normal Secret and Super Rares worth at least `minRaw` EUR raw.
function filter(list, rate, s, minRaw = s.rawLow) {
  const kept = [], dropped = [];
  for (const c of list) {
    const eur = c.tcgplayerUsd != null && rate ? Math.round(c.tcgplayerUsd * rate * 100) / 100 : null;
    const row = Object.assign({}, c, { rawGuessEur: eur });
    let why = '', keep = false;
    if (c.scarce) {
      keep = true;
      why = `${c.versionName}: a scarce version`;
    } else if (c.version === 'sec' || c.version === 'sr') {
      const kind = c.version === 'sec' ? 'Secret Rare' : 'Super Rare';
      if (eur == null) { keep = true; why = `${kind} normal art without a price yet: kept to check`; }
      else if (eur >= minRaw) { keep = true; why = `${kind} normal art at about €${eur.toFixed(2)}, at least €${minRaw}`; }
      else why = `${kind} normal art at about €${eur.toFixed(2)}, under €${minRaw}`;
    } else {
      why = c.rarity === 'L' ? 'Leader, normal art' : ({ C: 'Common', UC: 'Uncommon', R: 'Rare' }[c.rarity] || c.rarity || 'Other') + ', normal art';
    }
    (keep ? kept : dropped).push(Object.assign(row, { why }));
  }
  const byRarity = {};
  for (const c of dropped) byRarity[c.rarity || '?'] = (byRarity[c.rarity || '?'] || 0) + 1;
  return { kept, dropped, droppedByRarity: byRarity };
}

module.exports = { getSet, filter, setId, setFolder, versionOf, card, SetError };
