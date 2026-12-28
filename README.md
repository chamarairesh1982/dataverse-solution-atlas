# Dataverse Solution Atlas

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/ChamaraIresh.dataverse-solution-atlas-vscode?label=VS%20Code%20Marketplace&logo=visualstudiocode&color=0284c7)](https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode)
[![NuGet XrmToolBox](https://img.shields.io/nuget/v/DataverseSolutionAtlas.XrmToolBox?label=XrmToolBox%20NuGet&logo=nuget&color=004880)](https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox)
[![CI](https://github.com/chamarairesh1982/dataverse-solution-atlas/actions/workflows/ci.yml/badge.svg)](https://github.com/chamarairesh1982/dataverse-solution-atlas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-34d399.svg)](LICENSE)

**Citation-first Microsoft Dynamics 365 & Power Platform Solution Knowledge Graph, Blast-Radius Explorer, 23-Rule ALM & Power Fx Risk Auditor, Security Role Privilege Matrix, XrmToolBox & VS Code Extension, and Read-Only MCP Server.**

- **Live Web Explorer (Firebase Hosting):** https://dataverse-solution-atlas.web.app/
- **Visual Studio Code Extension (Marketplace):** https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode (`code --install-extension ChamaraIresh.dataverse-solution-atlas-vscode`)
- **XrmToolBox Plugin (NuGet.org):** https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox *(XrmToolBox Tool Library registration in progress)*
- **Public Remote HTTP MCP (Cloudflare Workers):** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp` ([Health Check](https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/healthz))
- **Documentation Wiki & Usage Handbook:** [`docs/wiki/Home.md`](docs/wiki/Home.md) — Browser Guide, CLI & Live Connector, 20 Rules & Custom Policies, CI/CD (SARIF & Azure DevOps), MCP & AI Agents, Microsoft CoE Benchmarks, and XrmToolBox / VS Code Distribution
- **Repository & Releases:** https://github.com/chamarairesh1982/dataverse-solution-atlas ([Latest Release](https://github.com/chamarairesh1982/dataverse-solution-atlas/releases/latest))
- **Browser-Local Privacy:** Open the hosted explorer to inspect the built-in `ContosoSalesGovernance` sample, or **drag and drop any exported `MySolution.zip`** (or multiple `.zip` files for portfolio collision checks), pick an unpacked solution folder (`📁 Folder`), or load `atlas.json` **100% client-side in your browser** (native `DecompressionStream` — zero server upload).

Zero external runtime dependencies (Node.js 22+). Parses any unpacked Dataverse solution (`pac solution unpack` / SolutionPackager layout) or exported Solution `.zip` into a deterministic, SHA-256-verified dependency graph where **every edge and every risk finding carries an exact `file:line` receipt**, visibly separating **declared metadata** from **static code references**.

---

## What It Detects & Maps (v1.5.0)

- **18 Component Types & 5 Architectural Swimlanes:** Dataverse Tables, Columns/Fields (with Lookup edges & `Formulas/*.xaml` calculated formula annotations), Plugin Steps, Custom APIs, C# Plugin Classes, Power Automate Cloud Flows, Business Process Flows (BPFs), Business Rules (including Microsoft `ClientActivities` XAML), Model-Driven App Modules, Canvas Apps, Power Pages Liquid Web Templates, RibbonDiffXml Commands, PCF Controls, WebResource JS, Environment Variables, Connection References, Dataverse Webhooks / Service Endpoints, and Security Roles.
- **Direct `.zip` & Unpacked Folder Support (Browser + CLI + GitHub Action):** Drop raw `make.powerapps.com` `.zip` exports (single or multi-solution portfolio) 100% browser-locally, run `node src/cli.mjs build --source ./MySolution.zip` directly with zero `pac solution unpack`, OR pull live read-only org metadata via `node src/cli.mjs fetch-live --env https://<org>.crm4.dynamics.com --solution <UniqueName>`.
- **Custom Team Policies & Expiring Suppressions:** Drop a `dataverse-atlas.config.json` (see [`dataverse-atlas.config.example.json`](dataverse-atlas.config.example.json)) to add custom org regex rules, override severities, and record expiring CAB waivers (`SUPPRESSION_EXPIRED`).
- **Multi-Solution Portfolio & Layer-Conflict Mapping:** Drop **multiple `.zip` solutions** in the browser (or pass `--source solA,solB` in CLI) to merge solutions and catch `CROSS_SOLUTION_LAYER_COLLISION` overlaps (Rule #19) before managed-layer conflicts break Test/Production.
- **Before/After Code Fix Recipes + 1-Click AI Refactor Prompts:** Every finding includes tailored Before/After code patches and a grounded AI Refactor Prompt (accessible in the browser **Risks** tab, via `node src/cli.mjs fix`, and via **MCP tool #9 `get_fix_recipe`**).
- **SARIF 2.1.0 Native GitHub Code Scanning + CAB Exports:** Export **SARIF 2.1.0** (`--format sarif` / `upload-sarif: 'true'` in [`action.yml`](action.yml)) for native inline PR annotations in GitHub, alongside Markdown CAB checklists, CSV ledgers, Printable A4 sheets, and [`templates/azure-pipelines-alm-gate.yml`](templates/azure-pipelines-alm-gate.yml).
- **Nested Canvas App `.msapp` + Child-Flow & Env-Var Tracing (v1.3.0):** Recursively unpacks embedded `CanvasApps/*.msapp` bundles (100% browser-local & CLI) to map **Canvas App → Dataverse Table**, **Canvas App → Cloud Flow**, and **Power Fx column** edges, plus Cloud Flow `workflowReferenceName` child-flow calls and `Display Name (schema_name)` Environment Variable references — unlocking **+607 real edges** on Microsoft CoE Core (`214` Canvas→Table, `42` Canvas→Flow, `269` Flow→EnvVar, `82` Child-Flow).
- **Interactive Security Role Privilege Matrix & Compiled `.dll` Binary Auditing (v1.5.0):** Inspect Create/Read/Write/Delete/Append/AppendTo/Assign/Share privilege depths across every Security Role (with Global Delete filtering and CSV export) AND audit compiled `PluginAssemblies/*.dll` PE/UTF-16LE metadata safely without C# source (in XrmToolBox C# `CompiledAssemblyAuditor`, Browser, and CLI).
- **23 Citation-Pinned Dynamics 365 & Power Platform ALM / Security / Power Fx Rules:**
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
  20. `UNMANAGED_ACTIVE_LAYER_OVERRIDE` *(Critical)* — Unmanaged `Active` customization layer (`msdyn_componentlayer`) overrides a Managed component in Test/Prod, silently masking future managed upgrades
  21. `POWER_FX_FORALL_PATCH_N_PLUS_ONE` *(High)* — Canvas App Power Fx executes `Patch`/`UpdateIf`/`RemoveIf` inside `ForAll()` (N+1 Dataverse API throttling loop)
  22. `POWER_FX_HARDCODED_ENVIRONMENT_URL` *(Critical)* — Hardcoded `.crm*.dynamics.com` environment URL inside Canvas App Power Fx formulas
  23. `POWER_FX_HARDCODED_GUID` *(High)* — Hardcoded Dataverse record GUID literal inside Canvas App Power Fx formulas
- **XrmToolBox Plugin (C# WebView2) & VS Code Extension (v1.4.0):** Native C# `.NET 4.8` XrmToolBox plugin ([`integrations/xrmtoolbox/`](integrations/xrmtoolbox/README.md)) connecting directly to your authenticated Dataverse org (`ExportSolutionRequest` + live `msdyn_componentlayer` Active Layer checks) AND offline VS Code Explorer extension ([`integrations/vscode-extension/`](integrations/vscode-extension/README.md)), both sharing the exact same Web Explorer via `postMessage`.
- **Zero-Dependency Read-Only MCP (9 Tools):** Local stdio (`src/mcp-server.mjs`), local Streamable HTTP (`src/mcp-http.mjs`), Cloudflare Worker remote HTTP (`worker/mcp-worker.mjs`), and reusable [`SKILL.md`](skills/dataverse-solution-atlas/SKILL.md).

---

## Documentation Wiki & Published Microsoft CoE Benchmarks

Read the complete 6-part handbook in **[`docs/wiki/Home.md`](docs/wiki/Home.md)**:

1. **[Getting Started & Browser Explorer](docs/wiki/Getting-Started-and-Browser-Guide.md)** — Drag-and-drop `.zip`, Blast Radius, Fix Recipes, Visual Diff, Portfolio Mode, and A4 Print.
2. **[CLI & Live Dataverse Connector Guide](docs/wiki/CLI-and-Live-Dataverse-Guide.md)** — Full CLI reference (`build`, `fetch-live`, `audit`, `report`, `fix`, `diff`, `impact`, `mermaid`, `serve`, `mcp`).
3. **[19 Built-In Rules & Custom Team Policies](docs/wiki/Rules-and-Custom-Policies.md)** — Full rule catalog + `dataverse-atlas.config.json` custom regex rules, overrides, and expiring CAB waivers.
4. **[CI/CD: GitHub Actions (SARIF 2.1.0) & Azure DevOps](docs/wiki/CI-CD-GitHub-Actions-and-Azure-DevOps.md)** — Inline PR Code Scanning annotations, PR diff comments, and Azure DevOps pipeline template.
5. **[MCP & AI Coding Agents Guide](docs/wiki/MCP-and-AI-Agents-Guide.md)** — All 9 read-only MCP tools for Claude Code, Codex, Antigravity, and Cursor.
6. **[Testing Matrix & Official Microsoft CoE Benchmarks](docs/wiki/Testing-and-Microsoft-Benchmarks.md)** — **25/25 automated test suites** (all 23 rules, Power Fx `.msapp` auditing, compiled `.dll` binary scanning, Security Role Matrix, XrmToolBox & VS Code integration) + benchmarks across **7 official Microsoft `coe-starter-kit` Managed & Unmanaged `.zip` solutions**:
7. **[XrmToolBox Plugin, VS Code Extension & npm Distribution](docs/wiki/XrmToolBox-VSCode-and-npm-Distribution.md)** — Build/sideload the C# WebView2 XrmToolBox plugin, package the VS Code extension, and publish to npm / NuGet.org.

| Official Microsoft CoE Solution (`CoEStarterKit-February2026`) | Packaging | Size | Parse Time | Nodes | Edges | Risks / SARIF |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `admintaskanalysis_core_1.3.20230724.1_managed.zip` | Managed | 16 KB | **51 ms** | 40 | 41 | 1 |
| `ALMAcceleratorSampleSolution_1.0.20231109.2.zip` | Unmanaged | — | **18 ms** | 40 | 35 | 1 |
| `CenterofExcellencePipelineAccelerator_1.0.20231109.1.zip` *(+ `_managed.zip`)* | Unmanaged & Managed | — | **59–61 ms** | 247 | 297 | 6 *(1:1 parity)* |
| `CenterofExcellenceInnovationBacklog_3.1_managed.zip` | Managed | 1.56 MB | **87–126 ms** | 455 | 535 | 18 |
| `CenterofExcellenceNurtureComponents_3.20.3_managed.zip` | Managed | 2.78 MB | **161 ms** | 401 | 501 | 25 |
| `CenterofExcellenceCoreComponents_4.50.9_managed.zip` | Managed | **28.9 MB** | **4.36 s** *(incl. 69 `.msapp` + Power Fx)* | **1,924** | **3,240** *(+607 edges)* | **129** *(incl. 16 Power Fx)* |
| **3-Solution CoE Portfolio Merge** *(Core + Nurture + InnovationBacklog)* | Managed Portfolio | 33.2 MB | **13 ms** *(merge)* | **2,744** | **3,669** | **26 layer collisions** |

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
