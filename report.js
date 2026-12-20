/* Card reports for the One Piece card calculator: a conclusion, the evidence for and
   against it, and a price chart for up to 3 years. Used by the web app, the API, the AI
   tools and the Claude skill, so a card gets the same report everywhere.
   Report.build() makes the data, Report.mount() shows it, Report.page() makes one HTML file. */
(function (root) {
  'use strict';

  const Calc = root.Calc || (typeof require === 'function' ? require('./calc.js') : null);

  const PLAN = 'Your plan';
  const GUIDE = "Beginner's guide";
  const RARITY = 'Rarity guide';
  const GRADERS = 'PSA vs Beckett post';
  const MATHS = 'Calculated';
  const LINKS = {
    [GUIDE]: 'https://www.reddit.com/r/OnePieceTCGFinance/comments/1fpwzzw/a_beginners_guide_to_one_piece_tcg_finance/',
    [RARITY]: 'https://www.reddit.com/r/OnePieceTCGFinance/comments/1fp510n/understanding_one_piece_tcg_rarity_system_pull/',
    [GRADERS]: 'https://www.reddit.com/r/OnePieceTCGFinance/comments/1fn1pv8/psa_vs_beckett_grading_for_one_piece_cards_which/'
  };
  const TYPES = { raw: 'Raw card to resell', slab: 'Graded slab to flip', hold: 'Graded slab to hold', grade: 'Raw card to grade' };
  const WORDS = {
    raw: { yes: 'Buy', maybe: 'Haggle', no: 'Pass' },
    slab: { yes: 'Buy', maybe: 'Haggle', no: 'Pass' },
    hold: { yes: 'Hold it', maybe: 'Check', no: 'Skip' },
    grade: { yes: 'Send it', maybe: 'Borderline', no: "Don't send" }
  };

  const group = (n, d) => n.toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const eur = x => (x < 0 ? '−' : '') + '€' + (Math.abs(x) >= 1000 ? group(Math.abs(x), 0) : Math.abs(x).toFixed(2));
  const eur0 = x => (x < 0 ? '−' : '') + '€' + group(Math.abs(x), 0);
  const signed = x => (x >= 0 ? '+' : '') + eur(x);
  const pct = x => Math.round(Math.abs(x) * 100) + '%';
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  /* ---------- the data ---------- */

  // Price lines from today, one point a month. They are what-ifs, not forecasts.
  function priceChart({ value, cost, breakEven, keep, years, custom, label }) {
    const list = Calc.SCENARIOS.concat(custom != null ? [Calc.customScenario(custom)] : []);
    return {
      label, value, cost, breakEven, years,
      paths: list.map(p => ({
        id: p.id, name: p.name, how: p.how,
        months: Array.from({ length: years * 12 + 1 }, (_, m) => value * p.at(m / 12)),
        years: Array.from({ length: years }, (_, k) => {
          const v = value * p.at(k + 1);
          return { year: k + 1, value: v, profit: keep(v) - cost };
        })
      }))
    };
  }

  // `i` is the same checked input that Calc takes, plus name and grade.
  // `extra` can hold research: [{side, text, url, source}] and a comment, both from Claude.
  function build(type, i, s, today, extra) {
    extra = extra || {};
    const r = Calc[type](i, s, today);
    const usual = Calc.channel(Calc.mainChannel(s), s);
    const b = { for: [], against: [], open: [] };
    // `weight` says how much a point matters, to pick the biggest concern. Open points count only if they have one.
    const add = (side, text, source, weight) => b[side].push({ text, source, weight: weight == null ? (side === 'against' ? 25 : 0) : weight });
    const good = r.verdict === 'yes' || r.unsure;
    const average = i.unconfirmed ? 'average of the prices given' : 'average of recent sales';
    const years = Math.min(3, Math.max(1, type === 'hold' && i.years ? i.years : 3));
    const slabLike = type === 'slab' || type === 'hold';
    let headline, chart, numbers, sell;

    /* facts that several checks share */
    const room = (value, breakEven) => {
      const left = 1 - breakEven / value;
      if (left > 0 && left < 0.05) add('against', `Almost no room for error: you lose money once the price falls ${pct(left)}, with fees counted.`, MATHS, 30);
      else if (left > 0) add('for', `The price can fall ${pct(left)} before you lose money, with fees counted.`, MATHS);
      else add('against', `The price must rise ${pct(breakEven / value - 1)} before you get your money back, with fees counted.`, MATHS, breakEven / value > 1.1 ? 60 : 20);
    };
    const demand = what => {
      if (i.sales30 == null) add('open', `How many ${what} sold in the last 30 days was not filled in, so it is unclear how easily it sells.`, PLAN, type === 'hold' ? 75 : 40);
      else if (i.sales30 >= s.holdSales) add('for', `It sells often: ${i.sales30} sold in 30 days. Your plan asks for ${s.holdSales} to hold a card.`, PLAN);
      else if (i.sales30 < s.sellSales) add('against', `Hard to sell: only ${i.sales30} sold in 30 days. Your plan avoids cards below ${s.sellSales}.`, PLAN, type === 'hold' ? 100 : 80);
      else if (type === 'hold') add('against', `Only ${i.sales30} sold in 30 days. Your plan asks for at least ${s.holdSales}.`, PLAN, 100);
      else add('open', `Sells at a moderate pace: ${i.sales30} in 30 days.`, PLAN);
      if (r.supply == null) add('open', 'Competing supply was not checked: how many are for sale right now?', GUIDE);
      else if (r.supply > s.supplyMonths) add('against', `${i.listed} are for sale against ${i.sales30} sold in 30 days${isFinite(r.supply) ? `, about ${Math.round(r.supply)} months of supply` : ''}. You may have to undercut.`, GUIDE, 55);
      else add('for', `Little competition: ${i.listed} for sale against ${i.sales30} sold in 30 days.`, GUIDE);
    };
    const reprint = () => {
      if (i.reprint === 'none') add('for', 'You looked for a reprint or restock and found none announced.', GUIDE);
      else if (i.reprint === 'rumour') add('open', 'A reprint is rumoured but not official.', GUIDE, 65);
      else if (i.reprint === 'confirmed') add('against', 'A reprint or restock is confirmed. New supply can push the price down fast.', GUIDE, 100);
      else add('open', 'Reprint risk was not checked. It is the fastest way for a scarce card to lose value.', GUIDE, 28);
    };
    const setAge = since => {
      if (since == null) add('open', 'When the set came out was not filled in.', PLAN, type === 'hold' ? 70 : 0);
      else if (since >= s.waitMonths) add('for', `The set has been out for ${since >= 24 ? `${Math.floor(since / 12)} years` : plural(Math.floor(since), 'month')}, past the launch swings.`, PLAN);
      else add('against', `The set is newer than ${plural(s.waitMonths, 'month')}. Launch prices often still move sharply.`, PLAN, type === 'hold' ? 100 : 50);
    };
    const since = i.release ? Calc.monthsBetween(i.release, today) : null;
    const pot = cost => {
      if (cost > Calc.monthlyPot(s)) add('against', `It costs more than one month of your trading pot (${eur(Calc.monthlyPot(s))}).`, PLAN, 40);
    };

    if (r.doubt) add('open', r.doubt, MATHS, 90);

    if (slabLike) {
      const p = r.price;
      const breakEven = Calc.grossFor(r.cost, usual, s);
      const under = 1 - r.cost / r.value;
      if (type === 'hold') {
        const v = r.version;
        if (!v) add('open', 'The version was not chosen, so scarcity was not checked.', RARITY, 70);
        else if (v.scarce) add('for', `${v.name} counts as a scarce version${/\d/.test(v.rate) ? `, pulled ${v.rate}` : ''}.${v.id === 'sa' ? ' It is the easiest of the scarce versions to pull.' : ''}`, RARITY);
        else if (v.scarce === false) add('against', `${v.name} is not a scarce version${v.rate ? ` (${v.rate})` : ''}. Your plan holds only scarce cards.`, RARITY, 100);
        else add('open', 'A promo can be common or very rare. Find out how this one was given out.', RARITY, 70);
        if (i.popular) add('for', 'Popular character, as you marked it. Collector demand follows characters.', PLAN);
        else add('against', 'Not marked as a popular character, which your plan asks for.', PLAN, 100);
        if (under >= 0) add('for', `You pay ${eur(r.cost)}, ${under < 0.005 ? 'the same as' : `${pct(under)} below`} the ${eur(r.value)} ${average}.`, PLAN);
        else add('against', `You pay ${eur(r.cost)}, ${pct(under)} above the ${eur(r.value)} ${average}.`, PLAN, 100);
      } else {
        const rule = `${Math.round((r.cost / r.value) * 100)}% of the ${eur(r.value)} average. Your limit is ${r.pct}%.`;
        add(good ? 'for' : 'against', `You pay ${eur(r.cost)}, ${rule}`, PLAN, 100);
        add(r.hourly >= s.minHourly ? 'for' : 'against', `Sold at the average you make ${signed(r.profit)} via ${usual.short}, ${eur(r.hourly)} an hour of work${r.hourly < s.minHourly ? `. Your plan wants ${eur(s.minHourly)}` : ''}.`, PLAN);
      }
      room(r.value, breakEven);
      demand('of this card and grade');
      const span = `${plural(p.n, 'sale')} from ${eur(p.low)} to ${eur(p.high)}`;
      if (i.unconfirmed) add('open', `The average comes from ${span}.`, MATHS);
      else if (p.confidence === 'high') add('for', `The price is well supported: ${span}.`, GUIDE);
      else if (p.confidence === 'low') add('against', `The price is weakly supported: ${span}. Treat the average as a rough guess.`, GUIDE, 72);
      else add('open', `The price is fairly well supported, but not fully: ${span}.`, GUIDE);
      if (p.direction === 'up') add('against', `The newest two sales are more than ${s.spikePct}% above the older ones. You may be buying after a spike.`, GUIDE, 65);
      if (p.direction === 'down') add('against', `The price is falling: the newest two sales average ${eur(p.recent)}.`, GUIDE, 65);
      if (p.dropped.length) add('open', `${p.dropped.map(eur).join(', ')} was left out as unusually high. Check it was the same version.`, GUIDE);
      if (p.lowSales.length) add('open', `${p.lowSales.map(eur).join(', ')} is far below the other sales. Check it was the same version.`, GUIDE);
      setAge(since);
      reprint();
      if ((Calc.grader(i.grade) || {}).id === 'bgs') add('against', 'Beckett slabs have fewer buyers than PSA slabs.', GRADERS);
      if (i.outside) add('against', `Buying from outside the EU adds ${s.importPct}% import costs.`, PLAN);
      if (type === 'slab') pot(r.cost);
      if (r.nine != null && r.nine <= 0.6) add('open', `A PSA 9 costs only ${Math.round(r.nine * 100)}% of this slab. Consider the 9 to save money.`, PLAN);

      if (type === 'hold') {
        const named = ok => r.checks.filter(c => (ok === false ? c.ok === false : c.ok == null)).map(c => c.label.charAt(0).toLowerCase() + c.label.slice(1)).join('; ');
        headline = r.verdict === 'yes' ? `It passes all ${r.checks.length} of your hold rules.`
          : r.verdict === 'no' ? `It fails ${r.failed} of your ${r.checks.length} hold rules: ${named(false)}.`
            : `No hold rule fails, but ${r.unknown} could not be checked: ${named(null)}.`;
        sell = [
          `The average reaches ${eur(r.target)}, double today's.`,
          `Fewer than ${s.sellSales} sell in a month.`,
          `You have held it for ${plural(r.years, 'year')}.`,
          'A reprint is officially announced: check the rules again at once.'
        ];
      } else {
        headline = r.verdict === 'yes' ? `The price is inside your ${r.pct}% rule.` : `The price is above your ${r.pct}% rule.`;
        sell = [
          `Your plan for a flip is to sell soon, at about ${eur(r.value)}.`,
          good ? `It stops being a buy above an asking price of ${eur(r.maxAsk)}.`
            : r.maxAsk > 0 ? `It becomes a buy at an asking price of ${eur(r.maxAsk)} or less.` : 'Postage and fees alone are too high for this rule.',
          `Below ${eur(breakEven)} you lose money.`
        ];
      }
      numbers = [['You pay, all costs in', eur(r.cost)], [i.unconfirmed ? 'Average, not confirmed' : 'Average now', eur(r.value)], ['Break-even sale', eur(breakEven)]];
      chart = priceChart({ value: r.value, cost: r.cost, breakEven, keep: v => Calc.net(v, usual, s), years, custom: i.custom, label: `${i.grade || 'Slab'} price` });
    }

    if (type === 'raw') {
      const share = `${Math.round(r.share * 100)}% of the ${eur(i.trend)} trend price. Your limit is ${s.rawMaxPct}%.`;
      add(good ? 'for' : 'against', `You pay ${eur(r.cost)}, ${share}`, PLAN, 100);
      add(r.margin >= 0.1 ? 'for' : 'against', `Sold at trend you make ${signed(r.profit)} and keep ${r.margin < 0 ? '−' : ''}${pct(r.margin)} of the sale. Your goal is 10%.`, PLAN);
      add(r.inBand ? 'for' : 'against', `At ${eur(i.trend)} it is ${r.inBand ? 'inside' : 'outside'} the €${s.rawLow} to €${s.rawHigh} band that sells fastest.`, PLAN);
      room(i.trend, r.breakEven);
      if (!(i.avg30 > 0)) add('open', 'The 30-day average was not filled in, so a price spike was not checked.', GUIDE);
      else if (r.spike) add('against', `The trend is ${pct(i.trend / i.avg30 - 1)} above the 30-day average. You may be buying after a spike.`, GUIDE, 65);
      else add('for', `The trend is in line with the 30-day average of ${eur(i.avg30)}, so there is no sign of a spike.`, GUIDE);
      setAge(since);
      reprint();
      pot(r.cost);
      headline = r.verdict === 'yes' ? `The price is inside your ${s.rawMaxPct}% rule.` : `The price is above your ${s.rawMaxPct}% rule.`;
      sell = [
        'Your plan trades raw cards and holds graded ones, so sell this soon. The chart shows what waiting could do.',
        good ? `It stops being a buy above an asking price of ${eur(r.maxAsk)}.`
          : r.maxAsk > 0 ? `It becomes a buy at an asking price of ${eur(r.maxAsk)} or less.` : 'Postage and fees alone are too high for this rule.',
        `Below ${eur(r.breakEven)} you lose money.`
      ];
      numbers = [['You pay, all costs in', eur(r.cost)], [i.unconfirmed ? 'Trend, not confirmed' : 'Trend price now', eur(i.trend)], ['Break-even sale', eur(r.breakEven)]];
      chart = priceChart({ value: i.trend, cost: r.cost, breakEven: r.breakEven, keep: v => v * (1 - s.cmFee / 100), years, label: 'Raw card price' });
    }

    if (type === 'grade') {
      const breakEven = Calc.grossFor(r.total, r.channel, s);
      add(r.profit > 0 ? 'for' : 'against', `Expected profit is ${signed(r.profit)}, ${r.margin < 0 ? '−' : ''}${pct(r.margin)} of all costs${i.unconfirmed ? `, if a PSA 10 really sells for ${eur(i.psa10)}` : ''}. Your goal is ${s.target}%.`, PLAN, 100);
      add(r.vsRaw > 0 ? 'for' : 'against', r.vsRaw > 0 ? `Grading brings ${eur(r.vsRaw)} more than selling it raw now.` : `Selling it raw now leaves ${eur(-r.vsRaw)} more than grading it.`, GUIDE, 100);
      add(r.cases[0].profit >= 0 ? 'for' : 'against', r.cases[0].profit >= 0 ? `Even the downside case makes ${signed(r.cases[0].profit)}.` : `The downside case loses ${eur(-r.cases[0].profit)}.`, GUIDE, 60);
      if (r.if9 < 0) add('against', `A 9 loses ${eur(-r.if9)}, and the chance of that is ${pct(1 - r.p)}.`, GUIDE, 50);
      else add('for', `Even a 9 makes ${signed(r.if9)}.`, GUIDE);
      if (r.bgs) add('open', `Beckett's expected profit is ${signed(r.bgs.profit)} against ${signed(r.profit)} at PSA. Beckett slabs have fewer buyers.`, GRADERS);
      demand('PSA 10s');
      reprint();
      add('against', 'Your money is locked for about five months while the card is at PSA.', PLAN, 10);
      headline = r.verdict === 'yes' ? `A PSA 10 sells above the ${eur(r.sendAbove)} you need.`
        : r.vsRaw <= 0 ? 'Selling it raw today is the better choice.'
          : r.verdict === 'maybe' ? `It should make money, but less than your ${s.target}% goal.` : `A PSA 10 sells below your ${eur(r.breakEven)} break-even.`;
      sell = [
        `Send it only while a PSA 10 sells above ${eur(r.sendAbove)}.`,
        'Check centering, corners, edges and surface before you send it.',
        `If it gets a 10, you lose money below a sale price of ${eur(breakEven)}.`
      ];
      numbers = [['Card and grading', eur(r.total)], [i.unconfirmed ? 'PSA 10, not confirmed' : 'PSA 10 sells for', eur(i.psa10)], ['Expected profit', signed(r.profit)]];
      chart = priceChart({ value: i.psa10, cost: r.total, breakEven, keep: v => Calc.net(v, r.channel, s), years, label: 'PSA 10 price, if it gets a 10' });
    }

    for (const n of extra.research || []) b[n.side].push({ text: n.text, source: n.source, url: n.url || '', research: true, weight: n.side === 'against' ? 45 : 0 });

    const last = chart.paths.map(p => p.years[p.years.length - 1].value);
    if (r.unsure) headline = 'The numbers fit your plan, but the price behind them is not confirmed.';
    else if (i.unconfirmed) headline += ' The price behind this is not confirmed either.';

    const concern = b.against.concat(b.open).filter(x => x.weight > 0).sort((x, y) => y.weight - x.weight)[0];
    for (const x of b.for.concat(b.against, b.open)) delete x.weight;
    const conclusion = [
      headline,
      b.for.length ? `In its favour: ${b.for.slice(0, 2).map(x => x.text).join(' ')}` : 'None of the checks speaks for it.',
      concern ? `Biggest concern: ${concern.text}` : `No check speaks against it${b.open.length ? `, but ${plural(b.open.length, 'point')} ${b.open.length === 1 ? 'is' : 'are'} still open` : ''}.`,
      `${type === 'grade' ? 'If it gets a 10, the' : 'The'} price lines after ${plural(years, 'year')} run from ${eur0(Math.min(...last))} to ${eur0(Math.max(...last))}. You need ${eur0(chart.breakEven)} to get your money back.`
    ];
    return {
      format: 1, type, plan: TYPES[type], name: i.name || '', grade: slabLike ? i.grade || '' : '', created: ymd(today),
      verdict: r.verdict, word: r.unsure ? Calc.CHECK_PRICE : WORDS[type][r.verdict], headline, conclusion, comment: extra.comment || '',
      numbers, for: b.for, against: b.against, open: b.open, sell, chart,
      before: [Calc.SAME].concat(slabLike ? [Calc.certCheck(i.grade)] : [])
    };
  }

  /* ---------- showing it ---------- */

  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => (/^https?:\/\//i.test(u || '') ? u : '');
  const title = r => [r.name || 'Unnamed card', r.grade].filter(Boolean).join(' · ');
  const niceDay = t => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };

  const CSS = `
.rp{--s-optimistic:light-dark(#257de0,#338ced);--s-positive:light-dark(#00b894,#00a888);--s-flat:light-dark(#8a7f78,#a39a94);--s-negative:light-dark(#f47230,#e76624);--s-custom:light-dark(#6a4ce2,#9887ef)}
.rp h2{font-size:clamp(28px,4vw,40px);margin:0}
.rp h3{font-size:24px;margin:32px 0 10px}
.rp-meta{color:var(--soft);margin:4px 0 18px}
.rp-top{display:flex;flex-wrap:wrap;gap:14px 28px;align-items:center;background:var(--panel);border-radius:16px;padding:18px 20px}
.rp-word{font-family:var(--display);font-weight:700;font-size:clamp(38px,6vw,52px);line-height:1}
.rp-yes{color:var(--yes)}.rp-maybe{color:var(--maybe)}.rp-no{color:var(--red)}
.rp-nums{display:flex;flex-wrap:wrap;gap:10px 28px;margin:0}
.rp-nums dt{color:var(--soft);font-size:14px}.rp-nums dd{margin:0;font-weight:700;font-size:20px}
.rp-con{max-width:72ch;font-size:17px;margin:18px 0 0}.rp-con p{margin:0 0 8px}.rp-con p:first-child{font-weight:700}
.rp-list{display:grid;gap:12px;list-style:none;padding:0;margin:0}
.rp-list a{display:block;text-decoration:none;background:var(--panel);border:1px solid transparent;border-radius:16px;padding:14px 18px}
.rp-list a:hover{border-color:var(--ink)}
.rp-list .rp-word{font-size:28px;margin-right:12px}.rp-list .rp-name{font-weight:700;font-size:18px}
.rp-list .rp-meta{margin:2px 0 10px}.rp-list .rp-nums dd{font-size:17px}
.rp-note{background:var(--panel);border-radius:12px;padding:12px 14px;margin:14px 0 0;max-width:80ch}
.rp-ev{display:grid;gap:0 32px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}
.rp ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.rp li{display:flex;gap:10px;align-items:flex-start}
.rp li i{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font:700 14px/1 sans-serif;color:var(--bg)}
.rp-m-for{background:var(--yes)}.rp-m-against{background:var(--red)}.rp-m-open{background:var(--maybe)}.rp-m-dot{background:var(--soft)}
.rp li small{display:block;color:var(--soft);font-size:13px}
.rp-chart{position:relative;outline-offset:4px;touch-action:pan-y}
.rp-chart svg{display:block;width:100%}
.rp-chart text{font:13px Barlow,system-ui,sans-serif;fill:var(--soft)}
.rp-chart .rp-ref{fill:var(--ink);font-weight:600;paint-order:stroke;stroke:var(--bg);stroke-width:4px;stroke-linejoin:round}
.rp-tip{position:absolute;top:0;pointer-events:none;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:14px;box-shadow:0 8px 20px -10px #0008;white-space:nowrap}
.rp-tip div{display:flex;align-items:center;gap:8px}.rp-tip b{min-width:56px}.rp-tip span{color:var(--soft)}
.rp-key{display:inline-block;width:18px;height:0;border-top:3px solid;border-radius:2px;flex:none;vertical-align:middle}
.rp table{width:100%;border-collapse:collapse;margin-top:14px;font-variant-numeric:tabular-nums;font-size:15px}
.rp th,.rp td{text-align:right;padding:4px 0 4px 8px;font-weight:400}
.rp thead th{color:var(--soft);font-size:14px}
.rp tbody th{text-align:left;padding:10px 0 0;border-top:1px solid var(--line)}
.rp tbody th b{margin-left:8px}.rp tbody th small{display:block;color:var(--soft);font-size:14px}
.rp tbody td{font-weight:600;padding-bottom:10px}
.rp-up{color:var(--yes)}.rp-down{color:var(--red)}
@media print{.rp-noprint{display:none!important}.rp h3{break-after:avoid}.rp li,.rp-chart,.rp tbody{break-inside:avoid}}`;

  const MARK = { for: '✓', against: '✕', open: '?' };
  function list(side, items) {
    if (!items.length) return '<p class="rp-meta">Nothing here.</p>';
    return `<ul>${items.map(x => {
      const url = safeUrl(x.url || LINKS[x.source]);
      const from = esc(x.source || '');
      return `<li><i class="rp-m-${side}" aria-hidden="true">${MARK[side]}</i><div>${esc(x.text)}<small>${x.research ? 'Found by Claude: ' : ''}${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${from || esc(url)}</a>` : from}</small></div></li>`;
    }).join('')}</ul>`;
  }
  const dots = items => `<ul>${items.map(t => `<li><i class="rp-m-dot" aria-hidden="true">•</i><div>${esc(t)}</div></li>`).join('')}</ul>`;

  function chartTable(c) {
    const head = c.paths[0].years.map(y => `<th scope="col">${plural(y.year, 'year')}</th>`).join('');
    return `<table><thead><tr>${head}<th scope="col">Profit then</th></tr></thead>${c.paths.map(p => {
      const end = p.years[p.years.length - 1];
      return `<tbody><tr><th colspan="${p.years.length + 1}" scope="rowgroup"><span class="rp-key" style="color:var(--s-${esc(p.id)})"></span><b>${esc(p.name)}</b><small>${esc(p.how)}</small></th></tr>
        <tr>${p.years.map(y => `<td>${eur0(y.value)}</td>`).join('')}<td class="${end.profit < 0 ? 'rp-down' : 'rp-up'}">${end.profit >= 0 ? '+' : ''}${eur0(end.profit)}</td></tr></tbody>`;
    }).join('')}</table>`;
  }
  const chartBlock = c => `<div class="rp-chart" tabindex="0" role="img" aria-label="${esc(`${c.label} over ${plural(c.years, 'year')}. Today ${eur0(c.value)}, break-even ${eur0(c.breakEven)}. The table below has the values.`)}"></div>
    ${chartTable(c)}
    <p class="rp-note">What-if lines, not forecasts, and nobody can say how likely each one is. Reality can fall outside them: in the last 12 months the best card in the index rose 607% and the worst fell 62%. The index does not show raw and graded cards apart, so both use the same lines. Profit counts your usual selling fees.</p>`;

  function html(r) {
    return `<article class="rp">
      <h2>${esc(title(r))}</h2>
      <p class="rp-meta">${esc(r.plan)} · ${esc(niceDay(r.created))}</p>
      <div class="rp-top"><strong class="rp-word rp-${esc(r.verdict)}">${esc(r.word)}</strong>
        <dl class="rp-nums">${r.numbers.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></div>
      <div class="rp-con">${r.conclusion.map(t => `<p>${esc(t)}</p>`).join('')}</div>
      ${r.comment ? `<p class="rp-note"><b>Claude's reading:</b> ${esc(r.comment)}</p>` : ''}
      <h3>What the price could do</h3>
      <p class="rp-meta">${esc(r.chart.label)} over ${plural(r.chart.years, 'year')}</p>
      ${chartBlock(r.chart)}
      <div class="rp-ev">
        <div><h3>Why it could be good</h3>${list('for', r.for)}</div>
        <div><h3>What speaks against it</h3>${list('against', r.against)}</div>
        <div><h3>What is still open</h3>${list('open', r.open)}</div>
        <div><h3>${r.type === 'hold' ? 'Sell when' : 'What to do next'}</h3>${dots(r.sell)}</div>
      </div>
      <h3>Before you pay</h3>${dots(r.before)}
      <p class="rp-note">This is evidence, not proof. The rules show whether the price and the card fit your plan, not that the price will rise. Not licensed financial advice.</p>
    </article>`;
  }

  // Draw one chart into `host` and keep it fitting its width.
  function draw(host, c) {
    const NS = 'http://www.w3.org/2000/svg';
    const n = c.years * 12;
    const top = Math.max(c.breakEven, ...c.paths.map(p => Math.max(...p.months)));
    const rough = top / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= rough);
    const max = Math.ceil((top * 1.04) / step) * step;
    const H = 300, M = { t: 12, r: 14, b: 28, l: 12 + eur0(max).length * 8 };
    let W = 0, x, y, cross, tip, at = -1;
    const el = (name, attrs, parent, text) => {
      const e = document.createElementNS(NS, name);
      for (const k in attrs) e.setAttribute(k, attrs[k]);
      if (text != null) e.textContent = text;
      parent.appendChild(e);
      return e;
    };
    function paint() {
      const w = host.clientWidth;
      if (!w || w === W) return;
      W = w;
      at = -1;
      host.textContent = '';
      x = m => M.l + (m / n) * (W - M.l - M.r);
      y = v => H - M.b - (v / max) * (H - M.t - M.b);
      const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true' }, host);
      for (let v = 0; v <= max + step / 2; v += step) {
        el('line', { x1: M.l, x2: W - M.r, y1: y(v), y2: y(v), style: 'stroke:var(--line)' }, svg);
        el('text', { x: M.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, svg, eur0(v));
      }
      for (let k = 0; k <= c.years; k++) {
        el('text', { x: x(k * 12), y: H - 8, 'text-anchor': k === 0 ? 'start' : k === c.years ? 'end' : 'middle' }, svg, k ? plural(k, 'year') : 'Today');
      }
      el('line', { x1: M.l, x2: W - M.r, y1: y(c.breakEven), y2: y(c.breakEven), 'stroke-dasharray': '6 4', style: 'stroke:var(--soft);stroke-width:1.5' }, svg);
      cross = el('line', { y1: M.t, y2: H - M.b, visibility: 'hidden', style: 'stroke:var(--soft)' }, svg);
      for (const p of c.paths) {
        el('path', { d: p.months.map((v, m) => `${m ? 'L' : 'M'}${x(m).toFixed(1)} ${y(v).toFixed(1)}`).join(''), fill: 'none', style: `stroke:var(--s-${p.id});stroke-width:2;stroke-linejoin:round;stroke-linecap:round` }, svg);
        el('circle', { cx: x(n), cy: y(p.months[n]), r: 5, style: `fill:var(--s-${p.id});stroke:var(--bg);stroke-width:2` }, svg);
      }
      // Put the break-even label where the price lines leave it the most room.
      const words = `Break-even ${eur0(c.breakEven)}`;
      const wide = words.length * 7.5;
      let spot = null;
      for (let k = 0; k <= 6; k++) {
        const right = W - M.r - 10 - (k / 6) * (W - M.r - M.l - wide - 20);
        for (const side of [17, -7]) {
          const mid = y(c.breakEven) + side - 4;
          if (mid < M.t || mid > H - M.b - 6) continue;
          let free = Infinity;
          for (const p of c.paths) p.months.forEach((v, m) => { if (x(m) > right - wide - 8 && x(m) < right + 8) free = Math.min(free, Math.abs(y(v) - mid)); });
          if (!spot || Math.min(free, 18) > Math.min(spot.free, 18)) spot = { right, at: y(c.breakEven) + side, free };
        }
      }
      el('text', { x: spot.right, y: spot.at, 'text-anchor': 'end', class: 'rp-ref' }, svg, words);
      tip = document.createElement('div');
      tip.className = 'rp-tip';
      tip.hidden = true;
      host.appendChild(tip);
    }
    function show(m) {
      if (!tip) return;
      m = Math.max(0, Math.min(n, m));
      if (m === at) return;
      at = m;
      cross.setAttribute('x1', x(m));
      cross.setAttribute('x2', x(m));
      cross.setAttribute('visibility', 'visible');
      tip.textContent = '';
      const row = (value, name, id) => {
        const d = document.createElement('div');
        if (id) {
          const k = document.createElement('i');
          k.className = 'rp-key';
          k.style.color = `var(--s-${id})`;
          d.appendChild(k);
        }
        const v = document.createElement('b');
        v.textContent = value;
        const s = document.createElement('span');
        s.textContent = name;
        d.append(v, s);
        tip.appendChild(d);
      };
      const when = [Math.floor(m / 12) && plural(Math.floor(m / 12), 'year'), m % 12 && plural(m % 12, 'month')].filter(Boolean).join(' ');
      row(m ? `In ${when}` : 'Today', '');
      for (const p of c.paths) row(eur0(p.months[m]), p.name, p.id);
      tip.hidden = false;
      const left = x(m) + 12 + tip.offsetWidth > W ? x(m) - 12 - tip.offsetWidth : x(m) + 12;
      tip.style.left = Math.max(0, left) + 'px';
    }
    function hide() {
      if (!tip) return;
      at = -1;
      tip.hidden = true;
      cross.setAttribute('visibility', 'hidden');
    }
    const follow = e => { if (x) show(Math.round(((e.clientX - host.getBoundingClientRect().left - M.l) / (W - M.l - M.r)) * n)); };
    host.addEventListener('pointermove', follow);
    host.addEventListener('pointerdown', follow);
    host.addEventListener('pointerleave', hide);
    host.addEventListener('blur', hide);
    host.addEventListener('focus', () => { if (at < 0 && host.matches(':focus-visible')) show(n); });
    host.addEventListener('keydown', e => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (d) { e.preventDefault(); show((at < 0 ? n : at) + d); }
      if (e.key === 'Escape') hide();
    });
    paint();
    new ResizeObserver(paint).observe(host);
  }

  function addStyle() {
    if (document.getElementById('rp-css')) return;
    const st = document.createElement('style');
    st.id = 'rp-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  function mount(el, r) {
    addStyle();
    el.innerHTML = html(r);
    draw(el.querySelector('.rp-chart'), r.chart);
  }
  function mountChart(el, c) {
    addStyle();
    el.innerHTML = `<div class="rp">${chartBlock(c)}</div>`;
    draw(el.querySelector('.rp-chart'), c);
  }

  // One HTML file that works on its own. `source` is the text of this file.
  function page(r, source) {
    const data = JSON.stringify(r).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title(r))}: card report</title>
<meta name="claude:search" content="A report on one One Piece trading card: a verdict, the reasons for and against it, what is still open, and a line chart of what its price could do over up to three years.">
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Barlow:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#151113);--ink:light-dark(#17120f,#f4efeb);--soft:light-dark(#655c56,#b6ada7);--panel:light-dark(#f5f1ee,#221c1f);--line:light-dark(#ddd5cf,#3d3438);--red:light-dark(#c0141f,#ff7070);--yes:light-dark(#08736c,#45c9bf);--maybe:light-dark(#8a5f00,#ffcf4d);--display:"Barlow Condensed","Arial Narrow",sans-serif}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Barlow,system-ui,sans-serif}
main{max-width:1000px;margin:0 auto;padding:clamp(20px,4vw,48px) 16px}
h2,h3{font-family:var(--display);line-height:1.05}a{color:inherit}
</style>
</head>
<body><main id="report"></main>
<script>${String(source).replace(/<\/script/gi, '<\\/script')}</script>
<script>Report.mount(document.getElementById('report'), ${data});</script>
</body>
</html>
`;
  }

  const Report = { build, mount, mountChart, priceChart, page, html, title, niceDay, eur0, TYPES };
  root.Report = Report;
  if (typeof module !== 'undefined' && module.exports) module.exports = Report;
})(typeof window !== 'undefined' ? window : globalThis);
