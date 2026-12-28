#!/usr/bin/env node
/**
 * Zero-dependency stateless Streamable HTTP MCP server (`/mcp`, `/healthz`)
 * + Interactive Web Explorer static server (`/`).
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAtlasEngine } from './engine.mjs';
import { createJsonRpcDispatcher, PROTOCOL_VERSION, SERVER_INFO } from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ATLAS = path.resolve(__dirname, '../data/atlas.json');
const DEFAULT_WEB_DIR = path.resolve(__dirname, '../web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export function createHttpServer({
  atlasPath = DEFAULT_ATLAS,
  webDir = DEFAULT_WEB_DIR,
  serveWeb = true,
} = {}) {
  const engine = createAtlasEngine(atlasPath);
  const dispatch = createJsonRpcDispatcher(engine);
  const absAtlas = path.resolve(atlasPath);
  const absWeb = path.resolve(webDir);

  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'GET' && url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          server: SERVER_INFO,
          protocolVersion: PROTOCOL_VERSION,
          solution: engine.atlas.solution.uniqueName,
          nodes: engine.atlas.stats.nodeCount,
          edges: engine.atlas.stats.edgeCount,
          risks: engine.atlas.stats.riskSummary.total,
        })
      );
      return;
    }

    if (url.pathname === '/mcp') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        });
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Use POST for JSON-RPC 2.0 MCP calls.' }));
        return;
      }

      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 512 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Request payload too large.' }));
          req.destroy();
        }
      });
      req.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
          return;
        }
        const reply = dispatch(parsed);
        if (reply === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify(reply));
      });
      return;
    }

    if (serveWeb && req.method === 'GET') {
      if (url.pathname === '/data/atlas.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
        fs.createReadStream(absAtlas).pipe(res);
        return;
      }
      if (url.pathname === '/data/companion-atlas.json') {
        const compPath = path.join(path.dirname(absAtlas), 'companion-atlas.json');
        if (fs.existsSync(compPath)) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
          fs.createReadStream(compPath).pipe(res);
          return;
        }
      }

      if (url.pathname.startsWith('/lib/')) {
        const modName = url.pathname.slice('/lib/'.length);
        const parserDir = path.resolve(__dirname, 'parser');
        const targetMod = path.resolve(parserDir, modName);
        if (targetMod.startsWith(parserDir) && fs.existsSync(targetMod) && fs.statSync(targetMod).isFile()) {
          res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
          fs.createReadStream(targetMod).pipe(res);
          return;
        }
      }

      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const target = path.resolve(absWeb, rel);
      if (!target.startsWith(absWeb) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(target).pipe(res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('mcp-http.mjs')
) {
  const atlasIdx = process.argv.indexOf('--atlas');
  const portIdx = process.argv.indexOf('--port');
  const atlasPath = atlasIdx >= 0 && process.argv[atlasIdx + 1] ? process.argv[atlasIdx + 1] : DEFAULT_ATLAS;
  const port = Number(portIdx >= 0 && process.argv[portIdx + 1] ? process.argv[portIdx + 1] : process.env.PORT || 8788);
  const host = process.env.MCP_HOST || '127.0.0.1';

  const server = createHttpServer({ atlasPath, serveWeb: true });
  server.listen(port, host, () => {
    console.log(`Dataverse Solution Atlas listening on http://${host}:${port}/`);
    console.log(`  Web Explorer : http://${host}:${port}/`);
    console.log(`  MCP Endpoint : http://${host}:${port}/mcp`);
    console.log(`  Health Check : http://${host}:${port}/healthz`);
  });
}
