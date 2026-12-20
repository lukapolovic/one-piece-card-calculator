/* Formulas for the One Piece card calculator.
   Rules and defaults come from the plan "Trade raw cards, hold graded ones" (20 Dec 2026).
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
    holdYears: 3            // sell holding cards after this many years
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

  // Raw card bought to resell on Cardmarket at the trend price.
  function raw(i, s) {
    const ship = i.ship || 0;
    const cost = i.ask + ship;
    const maxPay = (i.trend * s.rawMaxPct) / 100;
    const keep = i.trend * (1 - s.cmFee / 100);
    const profit = keep - cost;
    return {
      cost, maxPay, maxAsk: maxPay - ship, keep, profit,
      margin: i.trend ? profit / i.trend : 0,
      share: i.trend ? cost / i.trend : 0,
      breakEven: cost / (1 - s.cmFee / 100),
      inBand: i.trend >= s.rawLow && i.trend <= s.rawHigh,
      verdict: verdictFor(cost, maxPay)
    };
  }

  function average(list) {
    const v = list.filter(x => x > 0);
    return { value: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, n: v.length };
  }
  const importFactor = (i, s) => (i.outside ? 1 + s.importPct / 100 : 1);
  const landed = (i, s) => (i.ask + (i.ship || 0)) * importFactor(i, s);

  // Slab bought to resell at the average of its last sales.
  function slab(i, s) {
    const { value, n } = average(i.sales);
    const cost = landed(i, s);
    const pct = s.account === 'business' ? s.slabPctBusiness : s.slabPctPrivate;
    const maxPay = (value * pct) / 100;
    const maxAsk = maxPay / importFactor(i, s) - (i.ship || 0);
    const main = mainChannel(s);
    const rows = channels(s).map(c => {
      const keep = net(value, c, s);
      return { id: c.id, name: c.name, main: c.id === main, keep, profit: keep - cost, margin: value ? (keep - cost) / value : 0 };
    });
    const m = rows.find(r => r.main);
    const dropProfit = net(value * (1 - s.drop / 100), channel(main, s), s) - cost;
    return {
      value, n, cost, pct, maxPay, maxAsk, rows,
      profit: m.profit, margin: m.margin, dropProfit,
      hourly: m.profit / (s.minutes / 60),
      slow: i.sales30 != null && i.sales30 < s.sellSales,
      verdict: verdictFor(cost, maxPay)
    };
  }

  // Yearly price changes to show for a held slab. Scenarios, not forecasts.
  const SCENARIOS = [
    { id: 'worst', name: 'Like the worst card in the index', rate: -62 },
    { id: 'recent', name: 'Recent fall goes on (−7% per 90 days)', rate: -25 },
    { id: 'flat', name: 'Price stays flat', rate: 0 },
    { id: 'year', name: 'Last 12 months repeat (+106%)', rate: 106 }
  ];
  const SCARCE = ['manga', 'sp', 'sa'];

  function monthsBetween(a, b) {
    return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + (b.getDate() - a.getDate()) / 30;
  }

  // Slab bought to hold for up to `holdYears`.
  function hold(i, s, today) {
    const { value, n } = average(i.sales);
    const cost = landed(i, s);
    const since = i.release ? monthsBetween(i.release, today) : null;
    const checks = [
      { ok: i.rarity ? SCARCE.includes(i.rarity) : null, label: 'Scarce version: manga rare, SP or special art' },
      { ok: !!i.popular, label: 'Popular character' },
      { ok: i.sales30 == null ? null : i.sales30 >= s.holdSales, label: `At least ${s.holdSales} sales in the last 30 days` },
      { ok: since == null ? null : since >= s.waitMonths, label: `Set has been out for ${s.waitMonths}+ months` },
      { ok: value ? cost <= value : null, label: 'You pay no more than the last-5 average' }
    ];
    const failed = checks.filter(x => x.ok === false).length;
    const unknown = checks.filter(x => x.ok == null).length;
    const pot = (s.budget - s.packs) / 2;
    const months = pot > 0 ? Math.max(0, Math.ceil((cost - (i.saved || 0)) / pot)) : null;
    const years = i.years || s.holdYears;
    const c = channel(mainChannel(s), s);
    const list = SCENARIOS.concat(i.custom != null ? [{ id: 'custom', name: 'Your own guess', rate: i.custom }] : []);
    const scen = list.map(r => {
      const future = value * Math.pow(1 + r.rate / 100, years);
      const keep = net(future, c, s);
      return Object.assign({}, r, { future, keep, profit: keep - cost, roi: cost ? (keep - cost) / cost : 0 });
    });
    return {
      value, n, cost, checks, failed, unknown, pot, months, years, scen, since,
      target: value * 2,
      nine: i.psa9 > 0 && value ? i.psa9 / value : null,
      verdict: failed ? 'no' : unknown ? 'maybe' : 'yes'
    };
  }

  const gradeCost = s => s.psaFee + (s.postTo + s.postBack) / Math.max(1, s.batch);

  // Send a raw card to PSA, then sell the slab.
  function grade(i, s) {
    const c = channel(i.channel, s);
    const p = Math.min(Math.max(i.p10, 1), 100) / 100;
    const cost = i.cost > 0 ? i.cost : gradeCost(s);
    const s9 = i.psa9 > 0 ? i.psa9 : (i.raw * s.psa9Pct) / 100;
    const k10 = net(i.psa10, c, s);
    const k9 = net(s9, c, s);
    const total = i.raw + cost;
    const ev = p * k10 + (1 - p) * k9;
    const profit = ev - total;
    const breakEven = grossFor((total - (1 - p) * k9) / p, c, s);
    const sendAbove = grossFor((total * (1 + s.target / 100) - (1 - p) * k9) / p, c, s);
    const rawNow = i.raw * (1 - s.cmFee / 100);
    return {
      channel: c, cost, s9, total, ev, profit, p,
      margin: total ? profit / total : 0,
      breakEven, sendAbove,
      if10: k10 - total, if9: k9 - total,
      rawNow, vsRaw: ev - cost - rawNow,
      verdict: i.psa10 >= sendAbove ? 'yes' : i.psa10 >= breakEven ? 'maybe' : 'no'
    };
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
  function readyWindow(send) {
    const a = addBusinessDays(send, 90);
    const b = addBusinessDays(send, 100);
    a.setDate(a.getDate() + 7);
    b.setDate(b.getDate() + 10);
    return [a, b];
  }

  const Calc = { DEFAULTS, SCENARIOS, channels, mainChannel, channel, net, grossFor, raw, slab, hold, grade, gradeCost, readyWindow, average };
  root.Calc = Calc;
  if (typeof module !== 'undefined' && module.exports) module.exports = Calc;
})(typeof window !== 'undefined' ? window : globalThis);
