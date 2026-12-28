/**
 * Shared JSON-RPC 2.0 MCP (2024-11-05) message dispatcher for both
 * stdio (`src/mcp-server.mjs`) and stateless Streamable HTTP (`src/mcp-http.mjs`).
 */
export const SERVER_INFO = {
  name: 'dataverse-solution-atlas-mcp',
  version: '0.2.0',
};
export const PROTOCOL_VERSION = '2024-11-05';

export function createJsonRpcDispatcher(engine) {
  return function dispatch(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && Object.hasOwn(msg, 'id') ? msg.id : null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const { id, method, params } = msg;
    if (id === undefined) {
      return null;
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: engine.listTools() },
      };
    }

    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments ?? {};
      try {
        const result = engine.callTool(name, args);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err.message }],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };
}
