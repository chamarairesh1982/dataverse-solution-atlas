# MCP & AI Coding Agents Guide

Ground **Claude Code**, **OpenAI Codex**, **Antigravity**, **Cursor**, and any Model Context Protocol (MCP) client with **citation-pinned Dynamics 365 / Dataverse metadata** — zero hallucinated schema names, exact `file:line` receipts, and instant Before/After fix recipes.

[← Back to Wiki Home](Home.md)

---

## 1. Three Ways to Connect the Read-Only MCP Server

### Option A — Public Remote HTTP MCP (Zero Setup, Try Instantly)
Hosted on Cloudflare Workers using the built-in `ContosoSalesGovernance` sample solution:

- **MCP Endpoint:** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`
- **Health Check:** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/healthz`

Test directly with `curl`:

```sh
curl -s -X POST https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

### Option B — Local `stdio` MCP (Recommended for Your Own Solutions)
Build your own `atlas.json` once (from an unpacked folder, `.zip`, or `fetch-live`), then register the `stdio` server with your AI coding client.

**Claude Code:**
```sh
claude mcp add --transport stdio dataverse-atlas -- \
  node "/absolute/path/to/dataverse-solution-atlas/src/mcp-server.mjs" \
  --atlas "/absolute/path/to/my-atlas-out/atlas.json"
```

**Generic MCP JSON Config (Cursor / Antigravity / Claude Desktop):**
```json
{
  "mcpServers": {
    "dataverse-atlas": {
      "command": "node",
      "args": [
        "/absolute/path/to/dataverse-solution-atlas/src/mcp-server.mjs",
        "--atlas",
        "/absolute/path/to/my-atlas-out/atlas.json"
      ]
    }
  }
}
```

### Option C — Local Streamable HTTP MCP + Web Explorer Together
```sh
node src/cli.mjs serve --atlas ./my-atlas-out/atlas.json --port 4180
# -> Web Explorer : http://127.0.0.1:4180/
# -> HTTP MCP     : http://127.0.0.1:4180/mcp
# -> Health Check : http://127.0.0.1:4180/healthz
```

### Self-Hosting Your Own Private Cloudflare Worker MCP
If your team wants a private remote MCP endpoint backed by your own `atlas.json`:
1. Build your `atlas.json` into `data/atlas.json` and run `node scripts/build-web.mjs`.
2. Deploy from `worker/` with Wrangler (`npx wrangler deploy`) behind Cloudflare Access / Zero Trust.

---

## 2. All 9 Read-Only MCP Tools

Every tool is strictly read-only, deterministic, and returns primary `file:line` receipts distinguishing **`declared`** XML/JSON metadata from **`static_ref`** code matches.

| # | Tool Name | Purpose & Key Arguments |
| :-: | --- | --- |
| 1 | `solution_overview` | Solution metadata, component & edge counts, `declared` vs. `static_ref` breakdown, ALM Readiness Score, and static scope boundary notice. |
| 2 | `search_components` | Search across all 18 component types by name, URN, or type (`query`, optional `type`, `limit`). |
| 3 | `get_component_dossier` | Full metadata, inbound/outbound `file:line` receipts, and associated risk findings for a component name or `dataverse:...` URN (`component`). |
| 4 | `analyze_blast_radius` | Multi-hop upstream & downstream dependency graph (`component`, optional `depth`, `direction`: `both` \| `upstream` \| `downstream`). |
| 5 | `list_risk_findings` | Filterable ALM/security risk ledger (`severity`, `ruleId`, `component`, `limit`) with exact file/line receipts and remediations. |
| 6 | `trace_field_usage` | Trace every plugin step, C# plugin, Cloud Flow, BPF, Business Rule, Power Page, PCF control, and JS WebResource touching a table column (`field`, e.g., `opportunity.discountpercentage`). |
| 7 | `export_mermaid_diagram` | Generate a Mermaid `flowchart LR` for the full solution or scoped to a single component's blast radius (`component`, `depth`). |
| 8 | `check_alm_readiness` | Evaluate Dev → Test → Prod promotion blockers with the transparent ALM Readiness Score formula (`failOn`). |
| 9 | `get_fix_recipe` | Return tailored **Before / After** Dynamics 365 code patches (C#, JS, Flow JSON, Liquid, XML) and a grounded **AI Refactor Prompt** for any `findingId` or `ruleId`. |

---

## 3. Built-In Agent Skill (`SKILL.md`)

Install or copy [`skills/dataverse-solution-atlas/SKILL.md`](../../skills/dataverse-solution-atlas/SKILL.md) into your agent's skills directory so the AI automatically follows four strict grounding rules:

1. **Check blast radius first** (`trace_field_usage` + `analyze_blast_radius`) before proposing any table/column rename, deletion, or type change.
2. **Cite primary `file:line` receipts** and explicitly distinguish `declared` metadata from `static_ref` code matches.
3. **Never invent runtime state** — disclose static scope boundaries (runtime records, unmanaged hotfixes, compiled `.dll` assemblies without C# source).
4. **Run ALM checks before PR/release** (`check_alm_readiness` + `list_risk_findings` + `get_fix_recipe`).

---

## 4. Built-In MCP Protocol Guardrails

Both the local HTTP server (`src/mcp-http.mjs`) and the Cloudflare Worker (`worker/mcp-worker.mjs`) enforce:
- **HTTP Method Validation:** Rejects non-POST/OPTIONS requests to `/mcp` with `405 Method Not Allowed`.
- **Payload Size Caps:** Rejects oversized JSON-RPC payloads with `413 Payload Too Large`.
- **Strict JSON-RPC 2.0 Errors:** Returns `-32700` on malformed JSON, `-32601` on unknown methods, and `isError: true` with clear diagnostics on unknown tool names or missing components.
- **No Secret Leakage:** Read-only metadata inspection only; never executes external commands or mutates Dataverse environments.

---

## 5. High-Value AI Prompt Recipes

Try asking your connected AI coding agent:
- *"Before I remove `new_approvaltier` from `opportunity`, call `trace_field_usage` and `analyze_blast_radius` and list every C# plugin, Cloud Flow, Business Rule, and JS WebResource with exact `file:line` receipts."*
- *"Run `check_alm_readiness` on this solution. For every Critical or High finding, call `get_fix_recipe` and draft the exact refactored C# / Flow JSON patch."*
- *"Generate a Mermaid blast-radius diagram for `opportunity.discountpercentage` so I can paste it into our CAB change ticket."*

---

**Next:** [Testing Matrix & Official Microsoft CoE Benchmarks →](Testing-and-Microsoft-Benchmarks.md)
