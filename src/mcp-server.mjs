#!/usr/bin/env node
/**
 * Zero-dependency read-only MCP stdio server (JSON-RPC 2.0, MCP 2024-11-05).
 */
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createAtlasEngine } from './engine.mjs';
import { createJsonRpcDispatcher } from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ATLAS = path.resolve(__dirname, '../data/atlas.json');

export function startStdioServer({ input = process.stdin, output = process.stdout, atlasPath = DEFAULT_ATLAS } = {}) {
  const engine = createAtlasEngine(atlasPath);
  const dispatch = createJsonRpcDispatcher(engine);

  function send(msg) {
    output.write(JSON.stringify(msg) + '\n');
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const response = dispatch(parsed);
    if (response !== null) {
      send(response);
    }
  });
  return rl;
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('mcp-server.mjs')
) {
  const atlasIdx = process.argv.indexOf('--atlas');
  const atlasPath = atlasIdx >= 0 && process.argv[atlasIdx + 1] ? process.argv[atlasIdx + 1] : DEFAULT_ATLAS;
  try {
    startStdioServer({ atlasPath });
  } catch (err) {
    console.error('dataverse-solution-atlas-mcp:', err.message);
    process.exitCode = 1;
  }
}
