#!/usr/bin/env node
/* Packs the Claude skills in skill/ together with the calculator's formulas.

   node setup-skill.js                make dist/<name>.skill for each skill, to upload in the Claude app
   node setup-skill.js --claude-code  also install them for Claude Code, in all your projects

   Run it again after changing the calculator, so the skills use the same rules. */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const api = require('./api.js');

const NAMES = ['one-piece-workflow', 'one-piece-set-filter', 'one-piece-card-report', 'one-piece-set-summary'];
const CARD_REPORT = 'one-piece-card-report'; // has its own script and the list of fields; the others get scan.js
const LIB = ['calc.js', 'report.js', 'api.js', 'soldcomps.js', 'web.js', 'sets.js', 'tcggraph.js', 'pdf.js', 'scan.js'];
const DIST = path.join(__dirname, 'dist');

// The field list comes from the same descriptions the AI tools use.
function fieldsPage() {
  const tools = api.mcpTools();
  const parts = [['raw', 'check_raw_card'], ['slab', 'check_slab_flip'], ['hold', 'check_slab_hold'], ['grade', 'check_grading']].map(([check, tool]) => {
    const { inputSchema } = tools.find(t => t.name === tool);
    const rows = Object.entries(inputSchema.properties).map(([k, p]) =>
      `| \`${k}\` | ${inputSchema.required.includes(k) ? 'yes' : ''} | ${p.enum ? `One of ${p.enum.map(e => `\`${e}\``).join(', ')}. ` : ''}${p.description || p.type} |`);
    return `## ${check}\n\n| Field | Needed | What it is |\n|---|---|---|\n${rows.join('\n')}\n`;
  });
  return `# Fields for \`card\`\n\nAll money is in EUR. Leave out what you do not know.\n\n${parts.join('\n')}`;
}

function build(name) {
  const built = path.join(DIST, name);
  fs.rmSync(built, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  fs.cpSync(path.join(__dirname, 'skill', name), built, { recursive: true });
  const lib = path.join(built, 'scripts', 'lib');
  fs.mkdirSync(lib, { recursive: true });
  for (const f of LIB) fs.copyFileSync(path.join(__dirname, f), path.join(lib, f));
  if (name !== CARD_REPORT) {
    fs.copyFileSync(path.join(__dirname, 'skill', 'shared', 'scan.js'), path.join(built, 'scripts', 'scan.js'));
    return;
  }
  fs.mkdirSync(path.join(built, 'references'), { recursive: true });
  fs.writeFileSync(path.join(built, 'references', 'fields.md'), fieldsPage());
}

function pack(name) {
  const file = path.join(DIST, `${name}.skill`);
  const zip = path.join(DIST, `${name}.zip`);
  fs.rmSync(zip, { force: true });
  let r = spawnSync('zip', ['-qr', zip, name], { cwd: DIST });
  if (r.error) r = spawnSync('tar', ['-a', '-cf', zip, name], { cwd: DIST }); // Windows has tar, which writes zip files
  if (r.error || r.status !== 0) {
    console.error(`Could not make the zip file. Zip this folder yourself: ${path.join(DIST, name)}`);
    return false;
  }
  fs.renameSync(zip, file);
  console.log(`  ${file}`);
  return true;
}

function claudeCode(name) {
  const target = path.join(os.homedir(), '.claude', 'skills', name);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.join(DIST, name), target, { recursive: true });
  console.log(`  ${target}`);
}

NAMES.forEach(build);
console.log('Skills for the Claude app. Upload each one in Claude where you manage your skills:');
if (!NAMES.map(pack).every(Boolean)) process.exitCode = 1;
if (process.argv[2] === '--claude-code') {
  console.log('\nInstalled for Claude Code:');
  NAMES.forEach(claudeCode);
  console.log('Start a new session, then ask about a card, or say "scan OP-06".');
}
