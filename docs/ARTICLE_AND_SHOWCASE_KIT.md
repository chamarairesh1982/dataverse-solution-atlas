# Launch & Cross-Link Kit (Medium, Blogger, LinkedIn, Reddit & GitHub Pins)

Use this kit to announce **Dataverse Solution Atlas (`v1.5.1`)** across LinkedIn, Medium, Blogger, `r/PowerPlatform`, `r/Dynamics365`, and your GitHub profile.

---

## 1. Live Official Links (All Channels)
- **Live Browser Explorer (100% Client-Side, Zero Upload):** https://dataverse-solution-atlas.web.app/
- **Visual Studio Code Marketplace:** https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode (`code --install-extension ChamaraIresh.dataverse-solution-atlas-vscode`)
- **XrmToolBox Plugin (NuGet.org):** https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox
- **Public Read-Only HTTP MCP (Cloudflare Workers):** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`
- **GitHub Repository & 8-Page Usage Wiki:** https://github.com/chamarairesh1982/dataverse-solution-atlas

---

## 2. GitHub Profile Pinning Checklist (30 seconds)
1. Open https://github.com/chamarairesh1982 and click **Customize your pins**.
2. Pin **`chamarairesh1982/dataverse-solution-atlas`** first (Enterprise Dynamics 365 / Dataverse / Power Platform ALM / XrmToolBox / VS Code / MCP).
3. Add `https://dataverse-solution-atlas.web.app/` to your profile website or pinned showcase.

---

## 3. Medium / Blogger Companion Article Outline

**Suggested Title:**
> *Auditing Microsoft's 28.9 MB CoE Starter Kit in 4 Seconds Browser-Locally: Building a Citation-First Dynamics 365 Knowledge Graph, XrmToolBox Plugin, VS Code Extension & MCP Server*

**Suggested Subtitle:**
> *How I mapped 18 Dataverse & Power Platform component types (including nested Canvas App `.msapp` Power Fx), 23 ALM/security rules, a Security Role Privilege Matrix, and compiled `.dll` checks with zero dependencies.*

**Key Proof Points (Verified Against Official Microsoft `coe-starter-kit` Managed & Unmanaged `.zip` Releases):**
- **`CenterofExcellenceCoreComponents_4.50.9_managed.zip` (28.9 MB, 534 entries):** Parsed in **4.36s** into **1,924 nodes**, **3,240 citation-pinned edges** (including **214 Canvas App → Table**, **42 Canvas App → Flow**, **269 Flow → Env Var**, and **82 Parent → Child Flow** edges extracted from 69 embedded `.msapp` archives), **603 Security Role privileges**, and **129 ALM/Power Fx findings** (including **15 real `ForAll-Patch` N+1 loops** and **1 hardcoded GUID** inside Microsoft's own Canvas Apps).
- **3-Solution CoE Portfolio Merge (`Core` + `Nurture` + `InnovationBacklog`):** Merged **2,744 nodes / 3,669 edges** in **13 ms**, catching **26 real cross-solution layer collisions**.
- **Managed vs. Unmanaged Parity:** `CenterofExcellencePipelineAccelerator` Managed vs. Unmanaged parsed with exact 1:1 parity (`247` nodes, `297` edges, `6` risks) and clean `unmanaged_to_managed` / `managed_to_unmanaged_warning` diff detection.

---

## 4. Ready-to-Post LinkedIn / Reddit (`r/PowerPlatform`, `r/Dynamics365`) Launch Post

> In enterprise Dynamics 365 & Power Platform projects, changing one column or promoting a managed layer can quietly break a C# plugin, a Power Automate flow, a Canvas App Power Fx formula, a Business Rule, a Ribbon button, and a Security Role all at once.
>
> So I built **Dataverse Solution Atlas** — a free, MIT open-source, zero-dependency platform that turns any exported `make.powerapps.com` `.zip` (Managed or Unmanaged), unpacked folder, or live Dataverse environment into:
>
> - **Interactive 5-Lane Blast-Radius Graph (18 Component Types):** Tables, Columns, Plugins, Custom APIs, Cloud Flows (including Child Flows & Env Vars), BPFs, Business Rules, Model-Driven Apps, **nested `.msapp` Canvas App DataSources & Power Fx**, Power Pages Liquid, RibbonDiffXml, PCF Controls, WebResources, Connection Refs, Webhooks, and Security Roles — every edge backed by an exact `file:line` receipt.
> - **23 Deterministic ALM, Security & Power Fx Rules + Custom Team Policies:** Catches `ColumnSet(true)`, unfiltered `Update` plugins, sync `HttpClient`, Power Automate infinite loops, **`ForAll(...Patch(...))` N+1 Canvas App loops**, hardcoded Dev URLs/GUIDs, Power Pages Liquid XSS, **Multi-Solution Layer Collisions**, **Live Active Unmanaged Layer Overrides (`msdyn_componentlayer`)**, and **safe static binary auditing of compiled `PluginAssemblies/*.dll`**.
> - **Interactive Security Role Privilege Matrix + Privilege Drift Diff:** Inspect Create/Read/Write/Delete/Append/Assign/Share depths across every role, flag Org-Wide Global Delete grants, catch privilege escalations in PR diffs, and export CSV/SARIF 2.1.0/A4 CAB reports.
> - **9-Tool Read-Only MCP Server:** Ground Claude Code, Codex, Antigravity, or Cursor on real Dataverse blast radius and Before/After Fix Recipes before editing CRM code.
>
> Benchmarked against Microsoft's own **28.9 MB CoE Core Managed `.zip`**: **1,924 components, 3,240 citation-pinned edges (214 Canvas→Table, 42 Canvas→Flow, 269 Flow→EnvVar, 82 Child-Flow), 603 Security Role privileges, and 129 findings** — parsed **100% locally in your browser** (zero uploads!).
>
> Try it everywhere:
> - Web Explorer (drag & drop `.zip` locally): https://dataverse-solution-atlas.web.app/
> - VS Code Extension: https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode
> - XrmToolBox Plugin (NuGet): https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox
> - Remote HTTP MCP: https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp
> - GitHub + 8-Page Wiki (MIT): https://github.com/chamarairesh1982/dataverse-solution-atlas
>
> #Dynamics365 #Dataverse #PowerPlatform #XrmToolBox #VSCode #ALM #PowerFx #MCP #OpenSource
