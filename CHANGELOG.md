# Changelog

All notable releases of **Dataverse Solution Atlas** are documented here.

## [1.0.1] — 2026-12-28

Real-world validation against 5 official Microsoft CoE Starter Kit Managed & Unmanaged `.zip` solutions (`microsoft/coe-starter-kit`, February 2026 release):
- **~80× faster parsing on large `customizations.xml` exports:** Binary-search `O(log L)` line-offset cache in `src/parser/xml-utils.mjs` cuts 27,000-line Microsoft solution parsing from ~10s to ~126ms.
- **Accurate Microsoft XAML classification:** Distinguishes `Formulas/<entity>-<field>.xaml` calculated/rollup fields from BPFs and recognizes Microsoft's `Microsoft.Crm.Workflow.ClientActivities` XAML Business Rules.
- **Full monolithic `customizations.xml` extraction:** Added `<AppModule>`, `<CanvasApp>` (component type #18), and `<RibbonDiffXml>` parsing directly inside raw Maker Portal `.zip` exports + UTF-8 BOM stripping.

## [1.0.0] — 2026-12-28

First production release of the zero-dependency Dynamics 365 & Power Platform Solution Knowledge Graph, ALM/Security Auditor, and Read-Only MCP Server.

### Highlights
- **17 Dynamics 365 & Power Platform Component Types:** Tables, Columns/Fields (with Lookup edges), Plugin Steps, Custom APIs, C# Plugin Classes, Power Automate Cloud Flows, Business Process Flows (BPFs), Business Rules, Model-Driven App Modules, Power Pages Liquid Web Templates, RibbonDiffXml Commands, PCF Controls, WebResource JS, Environment Variables, Connection References, Dataverse Webhooks / Service Endpoints, and Security Roles.
- **19 Built-In Static ALM & Security Rules + Custom Team Policy Engine:** Includes `dataverse-atlas.config.json` support for custom regex rules, severity overrides, and auditable suppressions with automatic expiration warnings (`SUPPRESSION_EXPIRED`).
- **Offline + Live Ingestion:**
  - Drag-and-drop raw `make.powerapps.com` `.zip` exports or unpacked folders 100% browser-locally (`DecompressionStream` — zero server upload).
  - Multi-Solution Portfolio merging with `CROSS_SOLUTION_LAYER_COLLISION` detection.
  - Optional read-only **Live Dataverse Web API v9.2 Connector** (`node src/cli.mjs fetch-live --env ... --solution ...`).
- **Enterprise CI/CD & Reporting:**
  - OASIS **SARIF 2.1.0** export + GitHub Code Scanning upload in composite `action.yml`.
  - Azure DevOps ALM Gate pipeline template (`templates/azure-pipelines-alm-gate.yml`).
  - Executive CAB Sign-Off Markdown checklists, CSV ledgers, Printable A4 sheets, and PR Markdown diff commenter.
- **9 Read-Only MCP Tools + Context-Aware Fix Recipes:**
  - Runs locally via stdio, locally via HTTP, and live at `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp` (Cloudflare Workers).
  - Includes `get_fix_recipe` with graph-derived Before/After code snippets and 1-click AI Refactor Prompts.
