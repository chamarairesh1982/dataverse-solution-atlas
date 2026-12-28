# Dataverse Solution Atlas

**Citation-first Microsoft Dynamics 365 & Power Platform Solution Knowledge Graph, Blast-Radius Explorer, ALM Risk Auditor, and Read-Only MCP Server.**

- **Live Explorer (Firebase Hosting):** https://dataverse-solution-atlas.web.app/
- **Public Remote HTTP MCP (Cloudflare Workers):** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp` ([Health Check](https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/healthz))
- **Repository:** https://github.com/chamarairesh1982/dataverse-solution-atlas
- **Browser-Local Privacy (v0.3):** Open the hosted explorer to inspect the built-in `ContosoSalesGovernance` sample, or **drag and drop any exported `MySolution.zip`**, pick an unpacked solution folder (`📁 Folder`), or load `atlas.json` **100% client-side in your browser** (native `DecompressionStream` — zero server upload).

Zero external runtime dependencies (Node.js 22+). Parses any unpacked Dataverse solution (`pac solution unpack` / SolutionPackager layout) or exported Solution `.zip` into a deterministic, SHA-256-verified dependency graph where **every edge and every risk finding carries an exact `file:line` receipt**, visibly separating **declared metadata** from **static code references**.

---

## What It Detects & Maps (v1.0.0)

- **17 Component Types & 5 Architectural Swimlanes:** Dataverse Tables, Columns/Fields (with Lookup edges), Plugin Steps, Custom APIs, C# Plugin Classes, Power Automate Cloud Flows, Business Process Flows (BPFs), Business Rules, Model-Driven App Modules, Power Pages Liquid Web Templates, RibbonDiffXml Commands, PCF Controls, WebResource JS, Environment Variables, Connection References, Dataverse Webhooks / Service Endpoints, and Security Roles.
- **Offline `.zip` / Folder Drop + Live Dataverse Web API v9.2 Connector:** Drop raw `make.powerapps.com` `.zip` exports or unpacked folders 100% browser-locally, OR pull live read-only org metadata via `node src/cli.mjs fetch-live --env https://<org>.crm4.dynamics.com --solution <UniqueName>`.
- **Custom Team Policies & Expiring Suppressions:** Drop a `dataverse-atlas.config.json` (see [`dataverse-atlas.config.example.json`](dataverse-atlas.config.example.json)) to add custom org regex rules, override severities, and record expiring CAB waivers (`SUPPRESSION_EXPIRED`).
- **Multi-Solution Portfolio & Layer-Conflict Mapping:** Drop **multiple `.zip` solutions** in the browser (or pass `--source solA,solB` in CLI) to merge solutions and catch `CROSS_SOLUTION_LAYER_COLLISION` overlaps (Rule #19) before managed-layer conflicts break Test/Production.
- **Before/After Code Fix Recipes + 1-Click AI Refactor Prompts:** Every finding includes tailored Before/After code patches and a grounded AI Refactor Prompt (accessible in the browser **Risks** tab, via `node src/cli.mjs fix`, and via **MCP tool #9 `get_fix_recipe`**).
- **SARIF 2.1.0 Native GitHub Code Scanning + CAB Exports:** Export **SARIF 2.1.0** (`--format sarif` / `upload-sarif: 'true'` in [`action.yml`](action.yml)) for native inline PR annotations in GitHub, alongside Markdown CAB checklists, CSV ledgers, Printable A4 sheets, and [`templates/azure-pipelines-alm-gate.yml`](templates/azure-pipelines-alm-gate.yml).
- **19 Citation-Pinned Dynamics 365 & Power Platform ALM / Security Rules:**
  1. `UNFILTERED_UPDATE_PLUGIN` *(Critical)* — `Update` plugin step with empty/missing `FilteringAttributes`
  2. `SYNC_HTTP_IN_PLUGIN` *(Critical)* — `HttpClient` / `WebClient` inside a synchronous plugin
  3. `HARDCODED_ENVIRONMENT_URL` *(Critical)* — Hardcoded `.crm*.dynamics.com` URL in C#, JS, Power Automate Flow, or Service Endpoint Webhook
  4. `FLOW_INFINITE_LOOP_RISK` *(Critical)* — Power Automate Cloud Flow triggers on `Update` of a table and writes back to the same table without filtering attributes or trigger conditions
  5. `COLUMNSET_ALL_COLUMNS` *(High)* — `new ColumnSet(true)` in C# plugin
  6. `RETRIEVEMULTIPLE_NO_TOPCOUNT` *(High)* — `QueryExpression` without `TopCount` or `PageInfo`
  7. `HARDCODED_VALIDATION` *(High)* — Raw OptionSet magic integers (`10000000x`) hardcoded in plugin validation logic
  8. `HARDCODED_GUID` *(High)* — Raw record GUID literals embedded in C# or Form JS
  9. `UNFILTERED_DATAVERSE_FLOW_TRIGGER` *(High)* — Power Automate Dataverse trigger missing `filteringattributes`
  10. `RIBBON_ORPHAN_WEBRESOURCE` *(High)* — `RibbonDiffXml` command invoking a `$webresource:` JS file missing from the solution
  11. `FLOW_UNMANAGED_CONNECTION_REF` *(High)* — Cloud Flow binds to a Connection Reference missing from the solution package
  12. `POWER_PAGES_FETCHXML_NO_COUNT` *(High)* — Power Pages Liquid `{% fetchxml %}` query missing `count`/`top` limit
  13. `POWER_PAGES_LIQUID_UNESCAPED_OUTPUT` *(High)* — Power Pages Liquid template outputs `request.params[...]` without `| escape` (XSS risk)
  14. `DEPRECATED_XRM_PAGE` *(Medium)* — Legacy `Xrm.Page` client API in WebResource JS (ignoring comments)
  15. `CUSTOM_API_MISSING_PLUGIN_TYPE` *(Medium)* — Custom API declared without a mapped `IPlugin` implementation in the solution
  16. `SECURITY_ROLE_GLOBAL_DELETE` *(Medium)* — Security Role grants Organization-wide (`Global`) Delete privilege
  17. `MISSING_PUBLISHER_PREFIX` *(Medium)* — Custom table, column, Connection Reference, or Environment Variable doesn't match the Solution publisher prefix (e.g., leftover `new_`)
  18. `BUSINESS_RULE_JS_CONFLICT` *(Medium)* — Business Rule and client JS WebResource both target the same column
  19. `CROSS_SOLUTION_LAYER_COLLISION` *(High / Medium)* — Two or more solutions modify the same Dataverse component across managed/unmanaged layers
- **Zero-Dependency Read-Only MCP (9 Tools):** Local stdio (`src/mcp-server.mjs`), local Streamable HTTP (`src/mcp-http.mjs`), Cloudflare Worker remote HTTP (`worker/mcp-worker.mjs`), and reusable [`SKILL.md`](skills/dataverse-solution-atlas/SKILL.md).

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

# 6. Deploy the optional Cloudflare Worker Remote HTTP MCP endpoint
cd worker
npx wrangler deploy
```

### Drop-In GitHub Action & Azure DevOps ALM Gate

Add Dataverse Solution Atlas directly to any Dynamics 365 repository:

```yaml
- uses: chamarairesh1982/dataverse-solution-atlas@main
  with:
    solution-path: ./unpacked-solution
    fail-on: critical
```

For **Azure DevOps** teams using Microsoft Power Platform Build Tools, copy [`templates/azure-pipelines-alm-gate.yml`](templates/azure-pipelines-alm-gate.yml).

### Automated GitHub Actions CI, PR Previews & Auto-Deploy

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs build verification, automated tests, and the CLI ALM audit on every push and PR. To enable automatic live deploys on `main` and automatic Firebase PR preview channels, configure the GitHub repository secret `FIREBASE_SERVICE_ACCOUNT_DATAVERSE_SOLUTION_ATLAS`:

```sh
npx -y firebase-tools@latest init hosting:github
```

See [`docs/ARTICLE_AND_SHOWCASE_KIT.md`](docs/ARTICLE_AND_SHOWCASE_KIT.md) for the companion Medium/Blogger write-up draft and GitHub profile pinning guide.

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

### Supported Read-Only MCP Tools (9)

| Tool | Purpose |
| --- | --- |
| `solution_overview` | Verified counts, evidence breakdown (`declared` vs `static_ref`), ALM score, and scope boundary disclosure. |
| `search_components` | Search tables, columns, plugins, flows, BPFs, Custom APIs, Power Pages, PCF controls, connection refs, and security roles. |
| `get_component_dossier` | Full metadata, inbound/outbound `file:line` receipts, and risk findings for any component or `dataverse:` URN. |
| `analyze_blast_radius` | Multi-hop upstream & downstream impact analysis with related risk findings. |
| `list_risk_findings` | Filterable ALM/performance/hardcoded-validation risk ledger with remediations. |
| `trace_field_usage` | Trace every plugin step, C# plugin, Cloud Flow, BPF, Power Page, PCF control, and JS WebResource referencing a Dataverse column. |
| `export_mermaid_diagram` | Generate a Mermaid `flowchart LR` (whole solution or scoped to a component's blast radius). |
| `check_alm_readiness` | Evaluate Dev → Test → Prod promotion blockers with transparent score formula. |
| `get_fix_recipe` | Return context-aware Before/After Dynamics 365 code fix recipes and a grounded AI refactor prompt for any finding or rule. |
