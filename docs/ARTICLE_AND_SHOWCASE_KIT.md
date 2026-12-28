# Launch & Cross-Link Kit (Medium, Blogger, LinkedIn & GitHub Pins)

Use this kit to connect **Dataverse Solution Atlas** directly to your existing Microsoft Dynamics 365, Power Platform ALM, and MCP writing.

---

## 1. GitHub Profile Pinning Checklist (30 seconds)

GitHub's public API does not allow changing profile pins programmatically, so update them in the UI:

1. Open https://github.com/chamarairesh1982 and click **Customize your pins**.
2. **Unpin** older/description-less repos (such as `tipitaka-knowledge-grap` or `ReviewPortal-API`).
3. **Pin** these high-signal repos to show both sides of your engineering work cleanly:
   - `chamarairesh1982/dataverse-solution-atlas` *(Enterprise Dynamics 365 / Dataverse / ALM / MCP)*
   - `chamarairesh1982/lanka-atlas` *(Trilingual citation-first atlas + PWA + Cloudflare MCP)*
   - `chamarairesh1982/mahavamsa-graph` *(Citation-first historical lineage graph)*
   - `chamarairesh1982/ml-cybersecurity` *(MSc Cybersecurity & ML)*
4. Add a short **Blog / Website** link in GitHub Profile Settings (e.g., `https://medium.com/@chamarairesh` or `https://dataverse-solution-atlas.web.app/`).

---

## 2. Medium / Blogger Companion Article Draft

**Suggested Title:**
> *Why Hardcoded CRM Validations Break Dynamics 365 Solutions — And How I Built a Citation-First Knowledge Graph + MCP Server to Catch Them Before Prod*

**Suggested Subtitle:**
> *Turning `pac solution unpack` XML, C# plugins, Power Automate flows, BPFs, Custom APIs, and PCF controls into a zero-dependency Blast-Radius Atlas for developers and AI agents.*

**Links to embed near the top:**
- Live Interactive Explorer (100% browser-local privacy): https://dataverse-solution-atlas.web.app/
- Public Read-Only Streamable HTTP MCP (Cloudflare Workers): `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`
- Open-Source GitHub Repo (MIT, zero dependencies): https://github.com/chamarairesh1982/dataverse-solution-atlas

**Suggested Article Structure (tie directly to your existing posts):**

1. **The Real Problem in Enterprise Dynamics 365 & Power Platform**
   - Reference your earlier article *"How Hardcoded CRM Validations Quietly Destroy Systems"* and your ALM guides.
   - In a mature Dataverse org, modifying one column like `opportunity.discountpercentage` can silently break:
     - a synchronous PreValidation C# plugin with a hardcoded OptionSet integer (`100000002`),
     - a Power Automate Cloud Flow whose Dataverse trigger has empty `filteringattributes`,
     - a Business Process Flow stage,
     - a bound PCF Control (`ControlManifest.xml`),
     - a RibbonDiffXml command pointing to `$webresource:...`, and
     - a legacy `Xrm.Page` form script with a hardcoded Dev GUID.
   - The official Power Platform Solution Checker helps, but it doesn't give you a **connected cross-artifact blast-radius graph** or a **read-only MCP server** that prevents AI coding assistants from hallucinating CRM dependencies.

2. **The Design Principle: Every Edge Needs a `file:line` Receipt**
   - Explain why you separated **`declared` metadata** (`Entity.xml`, `SdkMessageProcessingSteps/*.xml`, `Workflows/*.json`, `Workflows/*.xaml`, `customapi.xml`, `RibbonDiff.xml`, `ControlManifest.xml`) from **`static_ref` code references** (C# `GetAttributeValue`, `ColumnSet`, `Xrm.WebApi`, Flow expressions).
   - Highlight the **19 built-in automated ALM & security checks + Custom Team Policy Engine** (`UNFILTERED_UPDATE_PLUGIN`, `SYNC_HTTP_IN_PLUGIN`, `HARDCODED_ENVIRONMENT_URL`, `FLOW_INFINITE_LOOP_RISK`, `COLUMNSET_ALL_COLUMNS`, `RETRIEVEMULTIPLE_NO_TOPCOUNT`, `HARDCODED_VALIDATION`, `HARDCODED_GUID`, `UNFILTERED_DATAVERSE_FLOW_TRIGGER`, `RIBBON_ORPHAN_WEBRESOURCE`, `FLOW_UNMANAGED_CONNECTION_REF`, `POWER_PAGES_FETCHXML_NO_COUNT`, `POWER_PAGES_LIQUID_UNESCAPED_OUTPUT`, `DEPRECATED_XRM_PAGE`, `CUSTOM_API_MISSING_PLUGIN_TYPE`, `SECURITY_ROLE_GLOBAL_DELETE`, `MISSING_PUBLISHER_PREFIX`, `BUSINESS_RULE_JS_CONFLICT`, `CROSS_SOLUTION_LAYER_COLLISION`) plus `dataverse-atlas.config.json` expiring CAB waivers.

3. **Zero-Upload Browser `.zip` Drop + Live Dataverse Connector + SARIF 2.1.0 CI/CD Gates**
   - Drop any raw `make.powerapps.com` `.zip` export (or multiple `.zip`s for Multi-Solution Portfolio layer-collision mapping!) directly onto https://dataverse-solution-atlas.web.app/ — parsed 100% client-side via native `DecompressionStream` with zero uploads.
   - Or run the CLI offline (`node src/cli.mjs build --source ./unpacked`) or live against Dataverse Web API v9.2 (`node src/cli.mjs fetch-live --env https://<org>.crm4.dynamics.com --solution MySolution`), export **SARIF 2.1.0** for native GitHub inline PR annotations, or drop `templates/azure-pipelines-alm-gate.yml` into Azure DevOps.

4. **Grounding AI Coding Agents with 9 Read-Only MCP Tools & Before/After Fix Recipes**
   - Connect back to your Blogger MCP + Dataverse writing.
   - Highlight the live public Cloudflare Worker MCP (`https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`), the 9 read-only tools (including `get_fix_recipe` with graph-derived `ColumnSet` / `FilteringAttributes` patches and 1-click AI Refactor Prompts), and the 1-line `claude mcp add` local stdio setup.

---

## 3. Short LinkedIn / X Launch Post

> In Dynamics 365 & Power Platform, touching one column like `opportunity.discountpercentage` can quietly break a C# plugin, a Power Automate trigger, a BPF stage, a PCF control, a Ribbon command, and a legacy `Xrm.Page` script all at once.
>
> So I built **Dataverse Solution Atlas v1.0** — a zero-dependency open-source tool (Node.js 22+) that turns any exported `make.powerapps.com` `.zip`, unpacked solution folder, or live Dataverse org into:
> - A 5-lane **Dependency & Blast-Radius Graph** across **17 component types** where every edge cites an exact `file:line` receipt
> - A **19-rule ALM & Security Auditor** (catching `ColumnSet(true)`, unfiltered `Update` plugins, Power Automate infinite loops, Power Pages Liquid XSS, hardcoded Dev URLs, orphan Ribbon scripts & **Multi-Solution Layer Collisions**) + custom team policies
> - **Before/After Code Fix Recipes**, **OASIS SARIF 2.1.0** (native GitHub inline PR annotations), **Azure DevOps ALM Gate** template, and printable **A4 CAB Sign-Off Reports**
> - A **9-Tool Read-Only MCP Server** (stdio + live Cloudflare Worker HTTP) so Claude Code / Codex / Antigravity verify blast radius before touching CRM code
>
> Drag & drop your own `.zip` right in the browser (100% client-side, zero uploads):
> https://dataverse-solution-atlas.web.app/
>
> Live Remote HTTP MCP:
> https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp
>
> Open-source MIT repo (v1.0.0):
> https://github.com/chamarairesh1982/dataverse-solution-atlas
>
> #Dynamics365 #Dataverse #PowerPlatform #ALM #MCP #OpenSource
