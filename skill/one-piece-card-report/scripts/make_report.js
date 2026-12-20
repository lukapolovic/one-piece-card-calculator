#!/usr/bin/env node
/* Makes one card report as a standalone HTML file.
   node make_report.js input.json report.html
   input.json: {"check": "raw|slab|hold|grade", "card": {...}, "research": [...], "comment": "..."}
   Prints the report's content, without the chart's monthly points, as JSON. */
'use strict';

const fs = require('fs');
const path = require('path');

// Packed skill: the calculator is in lib/. In the calculator's own folder: two levels up.
const lib = path.join(__dirname, 'lib');
const packed = fs.existsSync(lib);
if (packed && !process.env.CARD_CALC_SETTINGS) process.env.CARD_CALC_SETTINGS = path.join(lib, 'settings.json');
const api = require(packed ? path.join(lib, 'api.js') : path.join(__dirname, '..', '..', '..', 'api.js'));

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('Use: node make_report.js input.json report.html');
  process.exit(1);
}
try {
  const body = JSON.parse(fs.readFileSync(input, 'utf8'));
  const content = api.report(body, false);
  fs.writeFileSync(output, api.reportPage(api.buildReport(body)));
  content.file = path.resolve(output);
  console.log(JSON.stringify(content, null, 2));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
