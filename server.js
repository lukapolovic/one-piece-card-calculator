#!/usr/bin/env node
/* Local web server for the One Piece card calculator.
   Serves the app at http://127.0.0.1:8787 and a JSON API under /api.
   No dependencies: needs only Node.js 18 or newer.

   node server.js            start
   node server.js --open     start and open the app in your browser
   PORT=9000 node server.js  use another port */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const api = require('./api.js');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const LOCAL_NAMES = ['localhost', '127.0.0.1', '[::1]', '::1'];
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/calc.js': ['calc.js', 'text/javascript; charset=utf-8'],
  '/report.js': ['report.js', 'text/javascript; charset=utf-8']
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2) + '\n';
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new api.ApiError('Body is too large (1 MB at most)', 413));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const t = Buffer.concat(chunks).toString('utf8').trim();
      if (!t) return resolve({});
      try {
        resolve(JSON.parse(t));
      } catch (e) {
        reject(new api.ApiError('Body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// GET /api/raw?trend=30&ask=22.5 -> {trend: "30", ask: "22.5"}. Repeated keys become lists.
function queryInput(u) {
  const o = {};
  for (const k of new Set(u.searchParams.keys())) {
    const all = u.searchParams.getAll(k);
    o[k] = all.length > 1 ? all : all[0];
  }
  if (typeof o.settings === 'string') {
    try {
      o.settings = JSON.parse(o.settings);
    } catch (e) {
      throw new api.ApiError('"settings" in the address must be JSON, e.g. settings={"account":"business"}');
    }
  }
  return o;
}

// Only answer to local names, so a web page can't reach the API through DNS tricks.
function hostAllowed(req) {
  if (!LOCAL_NAMES.includes(HOST)) return true;
  const h = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return LOCAL_NAMES.includes(h);
}

// A lookup costs SoldComps credits, so only this app or a program on this computer may start one.
// Browsers say where a request comes from in Sec-Fetch-Site; curl and AI tools send none.
function ownPageOnly(req) {
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

// Other websites open in your browser must not be able to save reports or change settings.
function originAllowed(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || !req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch (e) {
    return false;
  }
}

async function handle(req, res) {
  if (!hostAllowed(req)) return send(res, 403, { error: 'Use http://127.0.0.1 or http://localhost' });
  if (!originAllowed(req)) return send(res, 403, { error: 'Requests from other websites are not allowed' });
  const u = new URL(req.url, `http://${req.headers.host || HOST}`);
  const p = u.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;

  if (FILES[p]) {
    if (m !== 'GET' && m !== 'HEAD') return send(res, 405, { error: 'Use GET' });
    const [file, type] = FILES[p];
    return send(res, 200, m === 'HEAD' ? '' : fs.readFileSync(path.join(__dirname, file)), type);
  }
  if (p === '/favicon.ico') return send(res, 204, '');
  if (p === '/openapi.json') return send(res, 200, api.openapi(`http://${req.headers.host || `${HOST}:${PORT}`}`));
  if (p === '/api') return send(res, 200, api.index());
  if (p === '/api/health') return send(res, 200, { ok: true });

  if (p === '/api/settings') {
    if (m === 'GET') return send(res, 200, api.settingsInfo());
    if (m === 'PUT') return send(res, 200, api.saveSettings(await readBody(req), true));
    if (m === 'PATCH') return send(res, 200, api.saveSettings(await readBody(req), false));
    if (m === 'DELETE') return send(res, 200, api.resetSettings());
    return send(res, 405, { error: 'Use GET, PUT, PATCH or DELETE' });
  }

  if (p === '/api/batch') {
    if (m !== 'POST') return send(res, 405, { error: 'Use POST with {"items": [...]}' });
    return send(res, 200, api.batch(await readBody(req)));
  }

  if (p === '/api/report') {
    if (m !== 'POST') return send(res, 405, { error: 'Use POST with {"check": "hold", "card": {...}}' });
    const body = await readBody(req);
    return send(res, 200, api.report(body, body.save === true));
  }
  if (p === '/api/reports') return send(res, 200, { reports: api.listReports() });
  if (p === '/api/sold/status') return send(res, 200, await api.soldStatus());
  const setRoute = /^\/api\/sets\/([A-Za-z0-9-]{2,8})\/(filter|research|analyze|status|summary)$/.exec(p);
  if (setRoute) {
    const [, set, step] = setRoute;
    if (step === 'status') return send(res, 200, await api.setScan('set_scan_status', { set }));
    if (m !== 'POST') return send(res, 405, { error: `Use POST for /api/sets/${set}/${step}` });
    // Analysing can spend SoldComps credits and the others write files: only this app or a program on this computer.
    if (!ownPageOnly(req)) return send(res, 403, { error: 'Set scans can only start from this app or a program on this computer' });
    const body = Object.assign({}, await readBody(req), { set });
    const tool = { filter: 'filter_set', research: 'save_set_research', analyze: 'analyze_set', summary: 'make_set_summary' }[step];
    return send(res, 200, await api.setScan(tool, body));
  }
  if (p === '/api/sold') {
    if (!ownPageOnly(req)) return send(res, 403, { error: 'Lookups can only start from this app or a program on this computer' });
    if (m !== 'GET' && m !== 'POST') return send(res, 405, { error: 'Use GET with ?code=OP06-119&version=sa or POST with JSON' });
    return send(res, 200, await api.soldPrices(m === 'GET' ? queryInput(u) : await readBody(req)));
  }
  if (p.startsWith('/reports/')) {
    const page = api.readReport(p.slice('/reports/'.length));
    return page ? send(res, 200, page, 'text/html; charset=utf-8') : send(res, 404, { error: 'No such report' });
  }

  const check = /^\/api\/(raw|slab|hold|grade)$/.exec(p);
  if (check) {
    if (m === 'GET') return send(res, 200, api.evaluate(check[1], queryInput(u)));
    if (m === 'POST') return send(res, 200, api.evaluate(check[1], await readBody(req)));
    return send(res, 405, { error: 'Use GET with query parameters or POST with JSON' });
  }

  return send(res, 404, { error: 'Not found. See /api for what is available.' });
}

function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch(e => {
      if (e instanceof api.ApiError) return send(res, e.status, { error: e.message });
      console.error(e);
      send(res, 500, { error: 'Something went wrong on the server. See the terminal for details.' });
    });
  });
}

// Open the app in the default browser on macOS, Windows or Linux.
function openBrowser(url) {
  const { spawn } = require('child_process');
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

if (require.main === module) {
  const server = createServer();
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is in use. Is the calculator already running? Or set the PORT environment variable to another port, e.g. 8788`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    const url = `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`;
    console.log(`One Piece card calculator is running.\n  App:  ${url}\n  API:  ${url}/api\n  Spec: ${url}/openapi.json\nPress Ctrl+C to stop.`);
    if (process.argv.includes('--open')) openBrowser(url);
  });
}

module.exports = { createServer };
