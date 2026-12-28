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
   - Highlight the **10 automated ALM & anti-pattern checks** (`UNFILTERED_UPDATE_PLUGIN`, `SYNC_HTTP_IN_PLUGIN`, `HARDCODED_ENVIRONMENT_URL`, `COLUMNSET_ALL_COLUMNS`, `HARDCODED_VALIDATION`, `HARDCODED_GUID`, `UNFILTERED_DATAVERSE_FLOW_TRIGGER`, `DEPRECATED_XRM_PAGE`, `RIBBON_ORPHAN_WEBRESOURCE`, `CUSTOM_API_MISSING_PLUGIN_TYPE`).

3. **Zero-Upload Privacy + CI/CD Diff Gates**
   - Show the 3-command local workflow:
     ```sh
     pac solution unpack --zipfile ./MySolution.zip --folder ./unpacked
     node src/cli.mjs build --source ./unpacked --out ./out
     node src/cli.mjs audit --atlas ./out/atlas.json --fail-on critical
     ```
   - Mention the new **`diff` command** (`node src/cli.mjs diff --base v1.json --target v2.json --fail-on-new-risk`) for PR gates, plus the **⬆ Load atlas.json** button on https://dataverse-solution-atlas.web.app/ so engineers can explore client solutions visually with **zero server uploads**.

4. **Grounding AI Coding Agents with Read-Only MCP**
   - Connect back to your Blogger MCP + Dataverse writing.
   - Show the 1-line `claude mcp add` command and the 8 read-only MCP tools (`trace_field_usage`, `analyze_blast_radius`, `check_alm_readiness`, `export_mermaid_diagram`, etc.), plus the optional Cloudflare Worker (`worker/mcp-worker.mjs`) for remote Streamable HTTP MCP.

---

## 3. Short LinkedIn / X Launch Post

> In Dynamics 365 & Power Platform, touching one column like `opportunity.discountpercentage` can quietly break a C# plugin, a Power Automate trigger, a BPF stage, a PCF control, a Ribbon command, and a legacy `Xrm.Page` script all at once.
>
> So I built **Dataverse Solution Atlas** — a zero-dependency open-source tool (Node.js 22+) that turns any `pac solution unpack` folder into:
> - A 5-lane **Dependency & Blast-Radius Graph** where every edge cites an exact `file:line` receipt
> - A **10-rule ALM & Hardcoded-Validation Auditor** (catching `ColumnSet(true)`, unfiltered `Update` plugins, hardcoded GUIDs, hardcoded `.crm*.dynamics.com` URLs, orphan Ribbon `$webresource:` scripts & more)
> - A **Snapshot Diff CLI** for PR gates (`--fail-on-new-risk`)
> - A **Read-Only MCP Server** (stdio + Cloudflare Worker HTTP) so Claude Code / Codex / Antigravity check blast radius before touching CRM code
>
> Try the live interactive explorer (or load your own `atlas.json` 100% browser-locally with zero uploads):
> https://dataverse-solution-atlas.web.app/
>
> Open-source MIT repo:
> https://github.com/chamarairesh1982/dataverse-solution-atlas
>
> #Dynamics365 #Dataverse #PowerPlatform #ALM #MCP #OpenSource
