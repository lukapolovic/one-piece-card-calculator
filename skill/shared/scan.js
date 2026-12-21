#!/usr/bin/env node
/* The set scan as commands, for when the one-piece-cards tools are not loaded.
   node scan.js filter   OP-06 [--min-raw 15]
   node scan.js research OP-06 research.json
   node scan.js analyze  OP-06 [--lookups none|needed] [--ids OP06-118_p1,OP06-119_p1]
   node scan.js status   OP-06
   node scan.js summary  OP-06
   Files go to scans/ in the folder you run it from. "needed" uses the user's SoldComps credits: ask first. */
'use strict';

const path = require('path');

const lib = path.join(__dirname, 'lib');
const here = process.cwd();
// Read when the calculator loads, so set before require. The key itself is only ever read by soldcomps.js.
const defaults = {
  CARD_CALC_SCANS: path.join(here, 'scans'),
  CARD_CALC_CACHE: path.join(here, 'cache'),
  CARD_CALC_ENV: path.join(here, '.env'),
  CARD_CALC_SETTINGS: path.join(lib, 'settings.json')
};
for (const [k, v] of Object.entries(defaults)) if (!process.env[k]) process.env[k] = v;

require(path.join(lib, 'scan.js')).cli(process.argv.slice(2)).then(code => { process.exitCode = code; });
