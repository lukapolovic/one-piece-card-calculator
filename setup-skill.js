#!/usr/bin/env node
/* Packs the Claude skill in skill/ together with the calculator's formulas.

   node setup-skill.js                make dist/one-piece-card-report.skill, to upload in the Claude app
   node setup-skill.js --claude-code  also install it for Claude Code, in all your projects

   Run it again after changing the calculator, so the skill uses the same rules. */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const api = require('./api.js');

const NAME = 'one-piece-card-report';
const SOURCE = path.join(__dirname, 'skill', NAME);
const DIST = path.join(__dirname, 'dist');
const BUILT = path.join(DIST, NAME);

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

function build() {
  fs.rmSync(BUILT, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  fs.cpSync(SOURCE, BUILT, { recursive: true });
  const lib = path.join(BUILT, 'scripts', 'lib');
  fs.mkdirSync(lib, { recursive: true });
  for (const f of ['calc.js', 'report.js', 'api.js', 'soldcomps.js']) fs.copyFileSync(path.join(__dirname, f), path.join(lib, f));
  fs.mkdirSync(path.join(BUILT, 'references'), { recursive: true });
  fs.writeFileSync(path.join(BUILT, 'references', 'fields.md'), fieldsPage());
}

function pack() {
  const file = path.join(DIST, `${NAME}.skill`);
  const zip = path.join(DIST, `${NAME}.zip`);
  fs.rmSync(zip, { force: true });
  let r = spawnSync('zip', ['-qr', zip, NAME], { cwd: DIST });
  if (r.error) r = spawnSync('tar', ['-a', '-cf', zip, NAME], { cwd: DIST }); // Windows has tar, which writes zip files
  if (r.error || r.status !== 0) {
    console.error(`Could not make the zip file. Zip this folder yourself: ${BUILT}`);
    return 1;
  }
  fs.renameSync(zip, file);
  console.log(`Skill for the Claude app: ${file}\nUpload it in Claude where you manage your skills.`);
  return 0;
}

function claudeCode() {
  const target = path.join(os.homedir(), '.claude', 'skills', NAME);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(BUILT, target, { recursive: true });
  console.log(`\nInstalled for Claude Code: ${target}\nStart a new session, then ask about a card or type /${NAME}.`);
}

build();
process.exitCode = pack();
if (process.argv[2] === '--claude-code') claudeCode();
