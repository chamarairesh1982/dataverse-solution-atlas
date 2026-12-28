# Dataverse Solution Atlas

**Citation-first Microsoft Dynamics 365 & Power Platform Solution Knowledge Graph, Blast-Radius Explorer, ALM Risk Auditor, and Read-Only MCP Server.**

- **Live Explorer (Firebase Hosting):** https://dataverse-solution-atlas.web.app/
- **Repository:** https://github.com/chamarairesh1982/dataverse-solution-atlas
- **Browser-Local Privacy:** Open the hosted explorer to inspect the built-in `ContosoSalesGovernance` sample or click **⬆ Load atlas.json** to explore your own locally generated `atlas.json` 100% client-side (zero files uploaded to any server).

Zero external runtime dependencies (Node.js 22+). Parses any unpacked Dataverse solution (`pac solution unpack` / SolutionPackager layout) into a deterministic, SHA-256-verified dependency graph where **every edge and every risk finding carries an exact `file:line` receipt**, visibly separating **declared metadata** (`Entity.xml`, `SdkMessageProcessingSteps/*.xml`, `Workflows/*.json`, `Roles/*.xml`, Environment Variables) from **static code references** (C# `IPlugin` source and JavaScript WebResources).

---

## What It Detects & Maps

- **8 Component Types & Swimlanes:** Dataverse Tables, Columns/Fields (with Lookup edges), Plugin Steps (Stage/Mode/FilteringAttributes), C# Plugin Classes, Power Automate Cloud Flows, WebResource JS, Environment Variables, and Security Roles.
- **Blast-Radius Impact Analysis:** Click any table, column, plugin, or flow to isolate upstream & downstream dependencies (1–3 hops) with exact code excerpts.
- **8 Citation-Pinned Dynamics 365 ALM & Anti-Pattern Rules:**
  1. `UNFILTERED_UPDATE_PLUGIN` *(Critical)* — `Update` plugin step with empty/missing `FilteringAttributes`
  2. `SYNC_HTTP_IN_PLUGIN` *(Critical)* — `HttpClient` / `WebClient` inside a synchronous plugin
  3. `HARDCODED_ENVIRONMENT_URL` *(Critical)* — Hardcoded `.crm*.dynamics.com` URL in C#, JS, or Power Automate Flow
  4. `COLUMNSET_ALL_COLUMNS` *(High)* — `new ColumnSet(true)` in C# plugin
  5. `HARDCODED_VALIDATION` *(High)* — Raw OptionSet magic integers (`10000000x`) hardcoded in plugin validation logic
  6. `HARDCODED_GUID` *(High)* — Raw record GUID literals embedded in C# or Form JS
  7. `UNFILTERED_DATAVERSE_FLOW_TRIGGER` *(High)* — Power Automate Dataverse trigger missing `filteringattributes`
  8. `DEPRECATED_XRM_PAGE` *(Medium)* — Legacy `Xrm.Page` client API in WebResource JS
- **Zero-Dependency Read-Only MCP (8 Tools):** Local stdio + Stateless Streamable HTTP (`POST /mcp`, `GET /healthz`) + reusable [`SKILL.md`](skills/dataverse-solution-atlas/SKILL.md).

---

## Quick Start (Included Sample Dynamics 365 Solution)

```sh
# 1. Build deterministic SHA-256-verified atlas.json from sample-solution/
npm run build

# 2. Run the ALM & Hardcoded-Validation CLI audit
npm run audit

# 3. Launch the Interactive Browser Explorer + Streamable HTTP MCP server
npm run serve
# -> Web Explorer : http://127.0.0.1:4180/
# -> HTTP MCP     : http://127.0.0.1:4180/mcp
# -> Health Check : http://127.0.0.1:4180/healthz

# 4. Run full automated verification test suite
npm test

# 5. Build static bundle & deploy to Firebase Hosting
node scripts/build-web.mjs
npx -y firebase-tools@latest deploy --only hosting --project dataverse-solution-atlas
```

## Run on Your Own Unpacked Dynamics 365 Solution

```sh
pac solution unpack --zipfile ./MySolution.zip --folder ./unpacked-solution
node src/cli.mjs build --source ./unpacked-solution --out ./my-atlas-out
node src/cli.mjs audit --atlas ./my-atlas-out/atlas.json --fail-on critical
node src/cli.mjs impact --atlas ./my-atlas-out/atlas.json --component opportunity.discountpercentage
node src/cli.mjs serve --atlas ./my-atlas-out/atlas.json --port 4180
```

## Connect to Claude Code / Codex / Antigravity (MCP)

```sh
claude mcp add --transport stdio dataverse-atlas -- node "/absolute/path/to/dataverse-solution-atlas/src/mcp-server.mjs" --atlas "/absolute/path/to/dataverse-solution-atlas/data/atlas.json"
```

### Supported Read-Only MCP Tools (8)

| Tool | Purpose |
| --- | --- |
| `solution_overview` | Verified counts, evidence breakdown (`declared` vs `static_ref`), ALM score, and scope boundary disclosure. |
| `search_components` | Search tables, columns, plugins, flows, web resources, env vars, and security roles. |
| `get_component_dossier` | Full metadata, inbound/outbound `file:line` receipts, and risk findings for any component or `dataverse:` URN. |
| `analyze_blast_radius` | Multi-hop upstream & downstream impact analysis with related risk findings. |
| `list_risk_findings` | Filterable ALM/performance/hardcoded-validation risk ledger with remediations. |
| `trace_field_usage` | Trace every plugin step, C# plugin, Cloud Flow, and JS WebResource referencing a Dataverse column. |
| `export_mermaid_diagram` | Generate a Mermaid `flowchart LR` (whole solution or scoped to a component's blast radius). |
| `check_alm_readiness` | Evaluate Dev → Test → Prod promotion blockers with transparent score formula. |
