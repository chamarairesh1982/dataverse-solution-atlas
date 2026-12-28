# 1. Getting Started & Browser Explorer Guide

Open **https://dataverse-solution-atlas.web.app/** in any modern browser (Edge, Chrome, Firefox, Safari) — no install, no account, and no backend uploads required.

---

## How to Load Your Own Dynamics 365 / Power Platform Solution

You have **four ways** to load a solution into the browser explorer:

1. **Drag & Drop a `.zip` directly from Power Apps Maker Portal (`make.powerapps.com`):**
   - Export any **Managed** or **Unmanaged** solution as a `.zip` from `make.powerapps.com`.
   - Drag and drop the `.zip` anywhere onto the browser window (or click **⬆ Open .zip / JSON**).
   - Works on both raw Maker Portal `.zip` exports (monolithic `customizations.xml`) and `pac solution pack` archives.
2. **Open an Unpacked Solution Folder (`📁 Folder`):**
   - If your team keeps solutions unpacked in Git via `pac solution unpack` or Azure DevOps `PowerPlatformUnpackSolution@2`, click **📁 Folder** and pick the unpacked root directory (including your C# `Plugins/` source!).
3. **Multi-Solution Portfolio Drop (2+ `.zip` or `.json` files at once):**
   - Select or drag **multiple `.zip` solutions** simultaneously (e.g., `CoreSchema.zip` + `SalesGovernance.zip`).
   - Dataverse Solution Atlas merges them into a **Portfolio Graph** and automatically flags **Cross-Solution Layer Collisions (`CROSS_SOLUTION_LAYER_COLLISION`)**.
   - Want to preview without your own files? Click **🧩 Portfolio (2)** in the topbar.
4. **Export `atlas.json` for Local AI/MCP (`⬇ JSON`):**
   - After dropping a `.zip` in the browser, click **⬇ JSON** to save the parsed `atlas.json` locally and connect it to your local stdio MCP server.

---

## Navigating the 4 Workspace Tabs

### 1. Graph Tab (5 Architectural Swimlanes)
- **Lanes (Left → Right):**
  1. **Client UI:** Web Resources JS, Ribbon Commands, PCF Controls, Business Rules, Model-Driven App Modules, Canvas Apps, Power Pages Liquid templates.
  2. **Dataverse Schema:** Tables & Columns (column nodes are collapsed by default with edges rolled up to parent tables so large orgs stay clean; check **Show column nodes in graph** to expand).
  3. **Event Pipeline:** Plugin Steps (`PreValidation` / `PreOperation` / `PostOperation`, `Sync` / `Async`) & Custom APIs.
  4. **Server & Automation:** C# `IPlugin` Classes, Power Automate Cloud Flows, Business Process Flows (BPFs).
  5. **Config & Security:** Environment Variables, Connection References, Dataverse Webhooks / Service Endpoints, Security Roles.
- **Blast-Radius Isolation:** Click any node (or press `/` to search) → inspect the right-hand **Citation-Pinned Dossier** → check **Isolate Blast Radius** (`1`, `2`, or `3` hops) to dim unrelated components and highlight every affected dependency with `file:line` receipts.

### 2. Risks Tab (ALM Ledger, Fix Recipes & CAB Exports)
- Filter by **Critical / High / Medium**.
- Click **View Before / After Fix Recipe** on any finding to see context-aware Dynamics 365 code fixes (including graph-derived minimal `ColumnSet` and `FilteringAttributes` lists).
- Click **✨ Copy AI Refactor Prompt** to paste a fully grounded prompt (with exact `file:line` receipt + component URN) into GitHub Copilot, Claude Code, or Antigravity.
- Export directly for Change Advisory Board (CAB) or GitHub Code Scanning: **⬇ CSV**, **⬇ Markdown**, **⬇ SARIF 2.1**, or **🖨 Print A4 CAB**.

### 3. Diff Tab (Version & Managed/Unmanaged Layer Comparison)
- Click **Compare Against .zip / JSON** to compare the currently loaded solution against a new build (or Unmanaged vs. Managed export).
- Shows **ALM Score Delta**, **Layer Transition** (`Unmanaged → Managed` or `Managed → Unmanaged ⚠`), added/removed components, newly introduced risks, resolved risks, and **Copy PR Markdown**.

### 4. Mermaid & MCP Tab
- Copy the auto-generated **Mermaid `flowchart LR`** directly into Azure DevOps Wiki, GitHub READMEs, or Confluence.
- Click **Run `solution_overview`** to test a live JSON-RPC 2.0 MCP call against the deployed Cloudflare Worker (`https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`) or your local `serve` server.

---

[← Back to Wiki Home](Home.md) · [Next: CLI & Live Dataverse Guide →](CLI-and-Live-Dataverse-Guide.md)
