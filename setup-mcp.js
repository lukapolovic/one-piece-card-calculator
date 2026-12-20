#!/usr/bin/env node
/* Connects the calculator to AI apps that speak MCP. It works out the paths on this
   computer itself, so the same steps work anywhere.

   node setup-mcp.js                   show the settings to paste into any MCP app
   node setup-mcp.js --claude-code     add it to Claude Code, for all your projects
   node setup-mcp.js --claude-desktop  add it to Claude Desktop's config file

   Run it again after moving this folder or changing your Node.js version. */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NAME = 'one-piece-cards';
const NODE = process.execPath;
const MCP = path.join(__dirname, 'mcp.js');
const entry = { command: NODE, args: [MCP] };

function desktopConfigPath() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Claude', 'claude_desktop_config.json');
}

function claudeCode() {
  const run = args => spawnSync('claude', args, { encoding: 'utf8', shell: process.platform === 'win32' });
  const add = () => run(['mcp', 'add', '--scope', 'user', NAME, '--', NODE, MCP]);
  let r = add();
  if (r.error) {
    console.error('The "claude" command was not found. Install Claude Code first, or use: node setup-mcp.js');
    return 1;
  }
  if (r.status !== 0 && /already exists/i.test(r.stdout + r.stderr)) {
    run(['mcp', 'remove', NAME, '-s', 'user']);
    r = add();
  }
  process.stdout.write(r.stdout);
  process.stderr.write(r.stderr);
  if (r.status === 0) console.log(`\nDone. Start a new Claude Code session to use the "${NAME}" tools.`);
  return r.status || 0;
}

function claudeDesktop() {
  const file = desktopConfigPath();
  let config = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      console.error(`${file} is not valid JSON, so it was left as it is. Fix it, or add this by hand:\n`);
      show();
      return 1;
    }
    fs.copyFileSync(file, file + '.bak');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  config.mcpServers = Object.assign({}, config.mcpServers, { [NAME]: entry });
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  console.log(`Added "${NAME}" to ${file}${fs.existsSync(file + '.bak') ? ' (the old file is kept as .bak)' : ''}.\nQuit and reopen Claude Desktop to use it.`);
  return 0;
}

function show() {
  console.log(`Paths on this computer:
  Node.js:    ${NODE}
  MCP server: ${MCP}

Claude Code (or run: npm run setup:claude-code):
  claude mcp add --scope user ${NAME} -- "${NODE}" "${MCP}"

Claude Desktop and most other MCP apps (or run: npm run setup:claude-desktop):
${JSON.stringify({ mcpServers: { [NAME]: entry } }, null, 2)}

Claude Desktop's config file on this computer: ${desktopConfigPath()}`);
  return 0;
}

const arg = process.argv[2];
process.exitCode = arg === '--claude-code' ? claudeCode() : arg === '--claude-desktop' ? claudeDesktop() : show();
