/* Formulas for the One Piece card calculator.
   Rules and defaults come from the plan "Trade raw cards, hold graded ones" (20 Dec 2026).
   The price and risk checks (outliers, confidence, spikes, supply, reprints, grading cases) follow
   the r/OnePieceTCGFinance beginner's guide; the guide gives no numbers, so their limits are our own.
   All money is in EUR, before tax. */
(function (root) {
  'use strict';

  const DEFAULTS = {
    budget: 300,            // monthly budget
    packs: 50,              // part of it for packs, for fun
    account: 'private',     // eBay.de account: 'private' or 'business'
    cmFee: 5,               // Cardmarket fee, % of the sale price
    rawMaxPct: 75,          // raw card: pay at most this % of the Cardmarket trend
    rawLow: 15, rawHigh: 40, // raw price band that sold fastest
    slabPctPrivate: 80,     // slab: pay at most this % of the last-5-sales average
    slabPctBusiness: 73,    // same, with an eBay business account
    feeAbroad: 5,           // eBay.de private account, buyer outside Germany, %
    feeBiz: 11,             // eBay.de business account, %
    feeBizFixed: 0.45,      // eBay.de business account, per order
    shipCharged: 7,         // postage the buyer pays; eBay takes its % on it too
    packing: 1,             // your own cost per shipped slab
    importPct: 25,          // extra on arrival for parcels from outside the EU
    psaFee: 34.99,          // PSA Frankfurt, cheapest level, per card
    postTo: 15,             // postage to PSA, per parcel
    postBack: 20,           // return postage, per parcel (plan's assumption)
    batch: 5,               // cards per parcel
    p10: 87,                // chance of a PSA 10, %
    psa9Pct: 90,            // a PSA 9 sells for this % of the raw price
    target: 20,             // profit wanted before grading, % of total cost
    drop: 8,                // stress test: price fall before you sell, %
    minutes: 60,            // work per traded slab
    minHourly: 15,          // below this, stop trading and only hold
    holdSales: 5,           // hold: at least this many sales in 30 days
    sellSales: 3,           // sell (or skip) below this many sales a month
    waitMonths: 2,          // wait after a set comes out
    holdYears: 3,           // sell holding cards after this many years
    outlierPct: 30,         // leave out a sale this % above the middle sale (0 = keep all)
    spikePct: 20,           // warn when prices just moved by more than this %
    supplyMonths: 3,        // warn when more than this many months of supply is for sale
    swingPrice: 15,         // grading cases: slab prices this % lower or higher
    swingChance: 15,        // grading cases: chance of a 10 this many points lower or higher
    bgsFee: 22.95,          // Beckett Europe, Base level, per card
    bgs10: 40               // chance of a Beckett 10 (Pristine or Black Label), %
  };

  // Where a slab can be sold. Fee % is taken on price plus the postage the buyer pays.
  function channels(s) {
    return [
      { id: 'person', name: 'In person, e.g. at a card show', short: 'selling in person', pct: 0, fixed: 0, ship: false },
      { id: 'de', name: 'eBay.de private, buyer in Germany', short: 'eBay private (Germany)', pct: 0, fixed: 0, ship: true },
      { id: 'abroad', name: 'eBay.de private, buyer elsewhere', short: 'eBay private (abroad)', pct: s.feeAbroad, fixed: 0, ship: true },
      { id: 'biz', name: 'eBay.de business account', short: 'eBay business', pct: s.feeBiz, fixed: s.feeBizFixed, ship: true }
    ];
  }
  const mainChannel = s => (s.account === 'business' ? 'biz' : 'abroad');
  function channel(id, s) {
    const all = channels(s);
    return all.find(c => c.id === id) || all.find(c => c.id === mainChannel(s));
  }

  // A price nobody has checked cannot carry a "yes". The verdict then waits, and `doubt` says
  // what the price must really be.
  const CHECK_PRICE = 'Check price';
  function settle(i, r, doubt) {
    r.doubt = i.unconfirmed ? doubt : '';
    r.unsure = !!i.unconfirmed && r.verdict === 'yes';
    if (r.unsure) r.verdict = 'maybe';
    if (r.doubt) r.flags.unshift(r.doubt);
    return r;
  }

  // What you keep from one sale at `price` through channel `c`.
  function net(price, c, s) {
    if (!c.ship) return price;
    return price - (c.pct / 100) * (price + s.shipCharged) - c.fixed - s.packing;
  }
  // The sale price you need to keep `n`.
  function grossFor(n, c, s) {
    if (!c.ship) return n;
    return (n + (c.pct / 100) * s.shipCharged + c.fixed + s.packing) / (1 - c.pct / 100);
  }

  function verdictFor(cost, maxPay) {
    if (cost <= maxPay) return 'yes';
    if (cost <= maxPay * 1.1) return 'maybe';
    return 'no';
  }

  const eur = x => (x < 0 ? '−' : '') + '€' + Math.abs(x).toFixed(2);
  const mean = v => v.reduce((a, b) => a + b, 0) / v.length;
  function median(list) {
    const v = [...list].sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  // What recent sales (newest first) say a card is worth, and how far to trust it.
  // A sale far above the rest is left out, because one high sale is not a market.
  // A sale far below is kept: it may be the new price, and keeping it is the careful choice.
  // `unconfirmed` prices have no known order and no proof of a sale, so they show no direction.
  function priceFrom(list, sales30, s, unconfirmed) {
    const all = list.filter(x => x > 0);
    if (!all.length) return { value: 0, n: 0, low: 0, high: 0, dropped: [], lowSales: [], direction: null, confidence: 'low' };
    const mid = median(all);
    const judge = s.outlierPct > 0 && all.length >= 3;
    const tooHigh = x => judge && x > mid * (1 + s.outlierPct / 100);
    const used = all.filter(x => !tooHigh(x));
    const value = mean(used);
    const low = Math.min(...used);
    const high = Math.max(...used);

    // Both of the newest two sales must have moved, so one odd sale does not count as a trend.
    let direction = null;
    let recent = null;
    if (all.length >= 4 && !unconfirmed) {
      const older = median(all.slice(2));
      recent = mean(all.slice(0, 2));
      direction = Math.min(all[0], all[1]) > older * (1 + s.spikePct / 100) ? 'up'
        : Math.max(all[0], all[1]) < older * (1 - s.spikePct / 100) ? 'down' : 'flat';
    }
    const spread = (high - low) / value;
    const confidence = unconfirmed || used.length < 3 || spread > 0.6 || (sales30 != null && sales30 < s.sellSales) ? 'low'
      : used.length >= 5 && spread <= 0.3 && direction === 'flat' && sales30 != null && sales30 >= s.holdSales ? 'high'
        : 'medium';
    return {
      value, n: used.length, low, high, recent, direction, confidence,
      dropped: all.filter(tooHigh),
      lowSales: judge ? all.filter(x => x < mid * (1 - s.outlierPct / 100)) : []
    };
  }

  // Months it would take to sell everything that is for sale now.
  function supplyMonths(listed, sales30) {
    if (listed == null || sales30 == null) return null;
    return sales30 > 0 ? listed / sales30 : listed > 0 ? Infinity : 0;
  }

  // Half of the budget after packs goes to trading, half to holding.
  const monthlyPot = s => (s.budget - s.packs) / 2;

  const SAME = 'Compare like with like: same artwork, foil, language and condition or grade. The card code alone is not enough, because alternate arts and many reprints keep it.';

  // Card versions, with community pull rates for English boxes (24 packs; 12 boxes to a case).
  // scarce: counts as scarce for holding; null means it has to be looked up for that card.
  const VERSIONS = [
    { id: 'manga', name: 'Manga rare', scarce: true, rate: 'about 1 in 2 to 4 cases' },
    { id: 'gold', name: 'Gold, silver or red special art', scarce: true, rate: 'no reliable estimate' },
    { id: 'tr', name: 'Treasure Rare (TR)', scarce: true, rate: 'about 1 a case, sometimes rarer' },
    { id: 'sp', name: 'SP card', scarce: true, rate: 'about 1 to 2 a case' },
    { id: 'don', name: 'Golden DON!!', scarce: true, rate: 'about 2 a case, differs by product' },
    { id: 'sa', name: 'Alternate or special art', scarce: true, rate: 'about 2 a box',
      flag: 'Alternate arts are the easiest scarce version to pull: about 2 a box, against 1 or 2 SP cards in a 12-box case.' },
    { id: 'promo', name: 'Promo (P)', scarce: null, rate: 'depends on how it was given out',
      flag: 'Find out how this promo was given out. Participation promos can be very common, winner and numbered cards very rare.' },
    { id: 'sec', name: 'Secret Rare, normal art', scarce: false, rate: 'about 1 in 30 packs' },
    { id: 'sr', name: 'Super Rare or lower, normal art', scarce: false, rate: 'about 7 SR a box' },
    { id: 'other', name: 'Other', scarce: false, rate: null }
  ];
  const version = id => VERSIONS.find(v => v.id === id) || null;

  // Who graded a slab, from its grade text, and where to check the cert number.
  const GRADERS = [
    { id: 'psa', match: /psa/i, name: 'PSA', site: 'psacard.com', cert: n => `https://www.psacard.com/cert/${n}` },
    { id: 'bgs', match: /bgs|beckett/i, name: 'Beckett', site: 'beckett.com', cert: () => 'https://www.beckett.com/grading/card-lookup' },
    { id: 'cgc', match: /cgc/i, name: 'CGC', site: 'cgccards.com', cert: n => `https://www.cgccards.com/certlookup/${n}/` }
  ];
  const grader = grade => GRADERS.find(g => g.match.test(grade || '')) || null;
  function slabFlags(grade) {
    const g = grader(grade);
    const out = [];
    if (g && g.id === 'bgs') {
      out.push('Beckett slabs have fewer buyers than PSA slabs, so check that this one really sells.');
      if (/10/.test(grade)) out.push('A Black Label 10 sells for far more than a Pristine 10. Never mix their sales.');
    }
    return out;
  }
  const certCheck = grade => `Check the cert number on ${(grader(grade) || { site: "the grading company's website" }).site}, compare the photos, and pay only with buyer protection.`;

  // Warnings shared by the web app, the API and the AI tools. Plain text.
  function priceFlags(p, s) {
    const out = [];
    const many = v => v.map(eur).join(', ');
    if (p.dropped.length) out.push(`Left out ${many(p.dropped)}: more than ${s.outlierPct}% above the middle sale. Check it was the same version and grade.`);
    if (p.lowSales.length) out.push(`${many(p.lowSales)} is far below the other sales. It is still counted. Check it was the same version, or whether the price is falling.`);
    if (p.direction === 'up') out.push(`The newest two sales are more than ${s.spikePct}% above the older ones. You may be buying after a spike.`);
    if (p.direction === 'down') out.push(`The price is falling: the newest two sales average ${eur(p.recent)}. Value the card nearer to that.`);
    return out;
  }
  function riskFlags(i, s) {
    const out = [];
    const supply = supplyMonths(i.listed, i.sales30);
    if (i.reprint === 'confirmed') out.push('A reprint or restock is confirmed: more supply can push the price down fast.');
    if (i.reprint === 'rumour') out.push('A reprint is only a rumour so far. Look for an official announcement before you decide.');
    if (i.since != null && i.since < s.waitMonths) out.push(`The set has been out for less than ${s.waitMonths} months: prices often still move sharply.`);
    if (supply != null && supply > s.supplyMonths) {
      out.push(`${i.listed} for sale now but ${i.sales30} sold in 30 days${isFinite(supply) ? `: about ${Math.round(supply)} months of supply` : ''}. You may have to undercut to sell.`);
    }
    if (i.potCost != null && i.potCost > monthlyPot(s)) out.push(`Costs more than one month of your trading pot (${eur(monthlyPot(s))}). One card would hold all of it.`);
    return out;
  }

  // Raw card bought to resell on Cardmarket at the trend price.
  function raw(i, s, today) {
    const ship = i.ship || 0;
    const fees = i.fees || 0;
    const cost = i.ask + ship + fees;
    const maxPay = (i.trend * s.rawMaxPct) / 100;
    const keep = i.trend * (1 - s.cmFee / 100);
    const profit = keep - cost;
    const spike = i.avg30 > 0 && i.trend > i.avg30 * (1 + s.spikePct / 100);
    const since = i.release ? monthsBetween(i.release, today) : null;
    const flags = riskFlags({ reprint: i.reprint, since, potCost: cost }, s);
    if (spike) flags.unshift(`The trend price is ${Math.round((i.trend / i.avg30 - 1) * 100)}% above the 30-day average. If the spike fades, pay at most ${eur((i.avg30 * s.rawMaxPct) / 100)}.`);
    return settle(i, {
      cost, maxPay, maxAsk: maxPay - ship - fees, keep, profit, spike, flags,
      margin: i.trend ? profit / i.trend : 0,
      share: i.trend ? cost / i.trend : 0,
      breakEven: cost / (1 - s.cmFee / 100),
      inBand: i.trend >= s.rawLow && i.trend <= s.rawHigh,
      verdict: verdictFor(cost, maxPay)
    }, `The trend price is not confirmed. This is only a buy if it is really ${eur((cost * 100) / s.rawMaxPct)} or more.`);
  }

  const importFactor = (i, s) => (i.outside ? 1 + s.importPct / 100 : 1);
  // Everything you pay until the card is in your hands. Payment and currency fees carry no import costs.
  const landed = (i, s) => (i.ask + (i.ship || 0)) * importFactor(i, s) + (i.fees || 0);

  // Slab bought to resell at the average of its last sales.
  function slab(i, s, today) {
    const price = priceFrom(i.sales, i.sales30, s, i.unconfirmed);
    const { value, n } = price;
    const cost = landed(i, s);
    const pct = s.account === 'business' ? s.slabPctBusiness : s.slabPctPrivate;
    const maxPay = (value * pct) / 100;
    const maxAsk = (maxPay - (i.fees || 0)) / importFactor(i, s) - (i.ship || 0);
    const since = i.release ? monthsBetween(i.release, today) : null;
    const main = mainChannel(s);
    const rows = channels(s).map(c => {
      const keep = net(value, c, s);
      return { id: c.id, name: c.name, main: c.id === main, keep, profit: keep - cost, margin: value ? (keep - cost) / value : 0 };
    });
    const m = rows.find(r => r.main);
    const dropProfit = net(value * (1 - s.drop / 100), channel(main, s), s) - cost;
    return settle(i, {
      value, n, cost, pct, maxPay, maxAsk, rows, price,
      supply: supplyMonths(i.listed, i.sales30),
      flags: priceFlags(price, s).concat(riskFlags({ reprint: i.reprint, since, listed: i.listed, sales30: i.sales30, potCost: cost }, s), slabFlags(i.grade)),
      profit: m.profit, margin: m.margin, dropProfit,
      hourly: m.profit / (s.minutes / 60),
      slow: i.sales30 != null && i.sales30 < s.sellSales,
      verdict: verdictFor(cost, maxPay)
    }, `The sold prices are not confirmed. This is only a buy if the average is really ${eur((cost * 100) / pct)} or more.`);
  }

  // Price lines for the future: at(years) is how many times today's price. What-ifs, not forecasts.
  // The index rose 106% in the last 12 months and fell 7% in the last 90 days.
  const SCENARIOS = [
    { id: 'optimistic', name: 'Optimistic', how: "Last year's +106% happens once more, then the price stays flat", at: y => Math.pow(2.06, Math.min(y, 1)) },
    { id: 'positive', name: 'Positive', how: 'Doubles in 3 years, about +26% a year. That is your sell target', at: y => Math.pow(2, y / 3) },
    { id: 'flat', name: 'Flat', how: 'The price does not change', at: () => 1 },
    { id: 'negative', name: 'Negative', how: 'The recent fall goes on: −7% per 90 days, about −25% a year', at: y => Math.pow(0.75, y) }
  ];
  const customScenario = rate => ({ id: 'custom', name: 'Your own guess', how: `${rate < 0 ? '−' : '+'}${Math.abs(rate)}% a year`, at: y => Math.pow(1 + rate / 100, y) });

  function monthsBetween(a, b) {
    return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + (b.getDate() - a.getDate()) / 30;
  }

  // Slab bought to hold for up to `holdYears`.
  function hold(i, s, today) {
    const price = priceFrom(i.sales, i.sales30, s, i.unconfirmed);
    const { value, n } = price;
    const cost = landed(i, s);
    const since = i.release ? monthsBetween(i.release, today) : null;
    const ver = version(i.rarity);
    const checks = [
      { ok: ver ? ver.scarce : null, label: 'Scarce version, such as manga, SP, TR, gold or alternate art' },
      { ok: !!i.popular, label: 'Popular character' },
      { ok: i.sales30 == null ? null : i.sales30 >= s.holdSales, label: `At least ${s.holdSales} sales in the last 30 days` },
      { ok: since == null ? null : since >= s.waitMonths, label: `Set has been out for ${s.waitMonths}+ months` },
      { ok: value ? cost <= value : null, label: 'You pay no more than the last-5 average' }
    ];
    if (i.reprint) checks.push({ ok: i.reprint !== 'confirmed', label: 'No confirmed reprint or restock' });
    const flags = priceFlags(price, s).concat(riskFlags({ reprint: i.reprint === 'rumour' ? 'rumour' : '', listed: i.listed, sales30: i.sales30 }, s));
    if (ver && ver.flag) flags.push(ver.flag);
    flags.push(...slabFlags(i.grade));
    if (!i.reprint) flags.push('Reprint risk was not checked. New supply can end the scarcity you are paying for.');
    const failed = checks.filter(x => x.ok === false).length;
    const unknown = checks.filter(x => x.ok == null).length;
    const pot = monthlyPot(s);
    const months = pot > 0 ? Math.max(0, Math.ceil((cost - (i.saved || 0)) / pot)) : null;
    const years = i.years || s.holdYears;
    const c = channel(mainChannel(s), s);
    const list = SCENARIOS.concat(i.custom != null ? [customScenario(i.custom)] : []);
    const scen = list.map(r => {
      const future = value * r.at(years);
      const keep = net(future, c, s);
      return Object.assign({ id: r.id, name: r.name, how: r.how }, { future, keep, profit: keep - cost, roi: cost ? (keep - cost) / cost : 0 });
    });
    return settle(i, {
      value, n, cost, checks, failed, unknown, pot, months, years, scen, since, price, flags, version: ver,
      supply: supplyMonths(i.listed, i.sales30),
      target: value * 2,
      nine: i.psa9 > 0 && value ? i.psa9 / value : null,
      verdict: failed ? 'no' : unknown ? 'maybe' : 'yes'
    }, `The sold prices are not confirmed. You pay too much if the average is really below ${eur(cost)}.`);
  }

  const postPerCard = s => (s.postTo + s.postBack) / Math.max(1, s.batch);
  const gradeCost = s => s.psaFee + postPerCard(s);
  const bgsCost = s => s.bgsFee + postPerCard(s); // both companies grade in Germany: same postage

  // The same card at Beckett. Anything below a 10 is counted as a 9.5, so this is the kind view.
  // Black Label only counts when both its price and its chance are given.
  function beckett(i, s, c) {
    if (!(i.bgs95 > 0 && i.bgs10 > 0)) return null;
    const cost = i.bgsCost > 0 ? i.bgsCost : bgsCost(s);
    const total = i.raw + cost;
    const ten = Math.min(100, Math.max(0, i.bgsChance == null ? s.bgs10 : i.bgsChance)) / 100;
    const black = i.bgsBlack > 0 && i.blackChance > 0 ? Math.min(ten, i.blackChance / 100) : 0;
    const k95 = net(i.bgs95, c, s);
    const k10 = net(i.bgs10, c, s);
    const kBlack = black ? net(i.bgsBlack, c, s) : 0;
    const profit = black * kBlack + (ten - black) * k10 + (1 - ten) * k95 - total;
    return {
      cost, total, profit, margin: total ? profit / total : 0, ten, black,
      if95: k95 - total, if10: k10 - total, ifBlack: black ? kBlack - total : null
    };
  }

  // Send a raw card to PSA, then sell the slab.
  function grade(i, s) {
    const c = channel(i.channel, s);
    const p = Math.min(Math.max(i.p10, 1), 100) / 100;
    const cost = i.cost > 0 ? i.cost : gradeCost(s);
    const rawValue = i.rawValue > 0 ? i.rawValue : i.raw;
    const s9 = i.psa9 > 0 ? i.psa9 : (rawValue * s.psa9Pct) / 100;
    const k10 = net(i.psa10, c, s);
    const k9 = net(s9, c, s);
    const total = i.raw + cost;
    const ev = p * k10 + (1 - p) * k9;
    const profit = ev - total;
    const breakEven = grossFor((total - (1 - p) * k9) / p, c, s);
    const sendAbove = grossFor((total * (1 + s.target / 100) - (1 - p) * k9) / p, c, s);
    const rawNow = rawValue * (1 - s.cmFee / 100);
    const vsRaw = ev - cost - rawNow;

    // Downside, base and upside: both the prices and the chance of a 10 move.
    const cases = [['down', 'Downside', -1], ['base', 'Base', 0], ['up', 'Upside', 1]].map(([id, name, d]) => {
      const chance = Math.min(1, Math.max(0, p + (d * s.swingChance) / 100));
      const f = 1 + (d * s.swingPrice) / 100;
      const back = chance * net(i.psa10 * f, c, s) + (1 - chance) * net(s9 * f, c, s);
      return { id, name, chance, psa10: i.psa10 * f, profit: back - total };
    });
    const flags = riskFlags({ reprint: i.reprint, listed: i.listed, sales30: i.sales30 }, s);
    const bgs = beckett(i, s, c);
    const sellRaw = rawNow - i.raw;
    // Best of the three on expected profit. Null without Beckett prices to compare.
    const best = !bgs ? null : sellRaw >= Math.max(profit, bgs.profit) ? 'raw' : bgs.profit > profit ? 'bgs' : 'psa';
    if (bgs && best === 'bgs') {
      flags.push(`Beckett's expected profit is ${eur(bgs.profit - profit)} higher than PSA's, but it depends on ${Math.round(bgs.ten * 100)}% of cards getting a 10.`);
    }
    if (bgs) flags.push('Beckett slabs have fewer buyers than PSA slabs and can take longer to sell.');
    if (bgs && i.bgsBlack > 0 && !bgs.black) flags.push('The Black Label price is not counted, because no chance was given. Black Labels are extremely rare.');
    if (vsRaw <= 0) flags.unshift(`Selling it raw now leaves ${eur(-vsRaw)} more than grading it.`);
    if (profit > 0 && k9 < total) flags.push(`It only pays off with a 10: a 9 loses ${eur(total - k9)}. Judge centering, corners, edges and surface first.`);
    if (profit > 0 && cases[0].profit < 0) flags.push(`Small safety margin: you lose ${eur(-cases[0].profit)} in the downside case.`);
    return settle(i, {
      channel: c, cost, s9, total, ev, profit, p,
      margin: total ? profit / total : 0,
      breakEven, sendAbove,
      if10: k10 - total, if9: k9 - total,
      rawNow, vsRaw, cases, flags, bgs, best, sellRaw,
      supply: supplyMonths(i.listed, i.sales30),
      // Grading must also beat selling the card raw today.
      verdict: vsRaw <= 0 ? 'no' : i.psa10 >= sendAbove ? 'yes' : i.psa10 >= breakEven ? 'maybe' : 'no'
    }, `The PSA 10 price is not confirmed. Grading loses money if it is really below ${eur(breakEven)}, and reaches your ${s.target}% goal only above ${eur(sendAbove)}.`);
  }

  function addBusinessDays(d, n) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    let k = 0;
    while (k < n) {
      x.setDate(x.getDate() + 1);
      const w = x.getDay();
      if (w !== 0 && w !== 6) k++;
    }
    return x;
  }
  // PSA takes 90 to 100 business days; add about a week or more for the return post.
  // Beckett's Base level takes 75 or more, so only its start date means much.
  function readyWindow(send, from = 90, to = 100) {
    const a = addBusinessDays(send, from);
    const b = addBusinessDays(send, to);
    a.setDate(a.getDate() + 7);
    b.setDate(b.getDate() + 10);
    return [a, b];
  }

  const Calc = { DEFAULTS, SCENARIOS, customScenario, monthsBetween, channels, mainChannel, channel, net, grossFor, raw, slab, hold, grade, gradeCost, bgsCost, readyWindow, priceFrom, monthlyPot, VERSIONS, version, grader, certCheck, SAME, CHECK_PRICE };
  root.Calc = Calc;
  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
})(typeof window !== 'undefined' ? window : globalThis);
