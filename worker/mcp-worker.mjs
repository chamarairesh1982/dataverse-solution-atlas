/**
 * Stateless Read-Only Streamable HTTP MCP Endpoint for Dataverse Solution Atlas
 * (Cloudflare Workers V8 isolate — zero external dependencies).
 *
 * Deploy: cd worker && npx wrangler deploy
 */
import atlasData from '../data/atlas.json' with { type: 'json' };
import { createAtlasEngineFromData } from '../src/engine-core.mjs';
import { createJsonRpcDispatcher, PROTOCOL_VERSION, SERVER_INFO } from '../src/protocol.mjs';

const MAX_BODY_BYTES = 128 * 1024;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id',
  'X-Content-Type-Options': 'nosniff',
};

const engine = createAtlasEngineFromData(atlasData);
const dispatch = createJsonRpcDispatcher(engine);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/')) {
      return jsonResponse({
        ok: true,
        server: SERVER_INFO,
        protocolVersion: PROTOCOL_VERSION,
        solution: engine.atlas.solution.uniqueName,
        version: engine.atlas.solution.version,
        nodes: engine.atlas.stats.nodeCount,
        edges: engine.atlas.stats.edgeCount,
        risks: engine.atlas.stats.riskSummary.total,
        explorerUrl: 'https://dataverse-solution-atlas.web.app/',
        endpoints: { mcp: '/mcp', healthz: '/healthz' },
      });
    }

    if (url.pathname === '/mcp') {
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Use POST with JSON-RPC 2.0 payload on /mcp.' }, 405);
      }

      const contentLength = Number(request.headers.get('content-length') || 0);
      if (contentLength > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Request payload exceeds 128 KiB limit.' }, 413);
      }

      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
        return jsonResponse({ error: 'Request payload exceeds 128 KiB limit.' }, 413);
      }

      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return jsonResponse(
          { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
          400
        );
      }

      const startedAt = Date.now();
      const reply = dispatch(parsed);
      console.log(
        JSON.stringify({
          event: 'mcp_request',
          method: parsed?.method ?? 'unknown',
          tool: parsed?.params?.name ?? null,
          durationMs: Date.now() - startedAt,
        })
      );

      if (reply === null) {
        return new Response(null, { status: 202, headers: CORS_HEADERS });
      }
      return jsonResponse(reply, 200);
    }

    return jsonResponse({ error: 'Not found. Use GET /healthz or POST /mcp.' }, 404);
  },
};
