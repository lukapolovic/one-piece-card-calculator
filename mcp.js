#!/usr/bin/env node
/* MCP server for the One Piece card calculator, so AI assistants (Claude Code,
   Claude Desktop and other MCP clients) can call the checks as tools.
   Speaks JSON-RPC over stdin/stdout. No dependencies.
   It uses the same formulas and settings.json as the web app and REST API. */
'use strict';

const readline = require('readline');
const api = require('./api.js');
const { version } = require('./package.json');

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = `${api.ABOUT}
Find prices first (recent sold listings on eBay.de, the Cardmarket trend price), then call a tool. Compare only the same artwork, foil, language and grade (the card code alone is not enough), and pass on every warning in the answer. Use check_cards_batch for several cards at once, and make_card_report when the user wants an analysis, conclusion or price outlook for a card. Each answer has a verdict, a one-line summary and the figures behind it.`;

const write = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

function onMessage(msg) {
  if (Array.isArray(msg)) return msg.forEach(onMessage);
  if (!msg || typeof msg !== 'object') return fail(null, -32600, 'Invalid request');
  const { id, method, params = {} } = msg;
  const isRequest = id !== undefined && id !== null;
  if (!isRequest) return; // notifications such as notifications/initialized need no answer

  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'one-piece-card-calculator', version },
        instructions: INSTRUCTIONS
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: api.mcpTools() });
    case 'tools/call': {
      if (!api.isTool(params.name)) return fail(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const result = api.callTool(params.name, params.arguments || {});
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
      } catch (e) {
        if (e instanceof api.ApiError) return reply(id, { content: [{ type: 'text', text: e.message }], isError: true });
        console.error(e);
        return fail(id, -32603, 'Internal error');
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    return fail(null, -32700, 'Parse error');
  }
  try {
    onMessage(msg);
  } catch (e) {
    console.error(e);
  }
});
