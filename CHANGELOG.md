# Changelog

All notable releases of **Dataverse Solution Atlas** are documented here.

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
