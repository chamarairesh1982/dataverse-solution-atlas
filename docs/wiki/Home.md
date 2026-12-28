# Dataverse Solution Atlas Wiki

Welcome to the official documentation & usage handbook for **Dataverse Solution Atlas (`v1.5.0`)** — a zero-dependency Microsoft Dynamics 365 & Power Platform Solution Knowledge Graph, Blast-Radius Explorer, 23-Rule ALM & Power Fx Auditor, Security Role Privilege Matrix, XrmToolBox/VS Code Extension, and 9-Tool Read-Only MCP Server.

- **Live Browser Explorer (Zero Install, 100% Client-Side):** https://dataverse-solution-atlas.web.app/
- **Visual Studio Code Marketplace:** https://marketplace.visualstudio.com/items?itemName=ChamaraIresh.dataverse-solution-atlas-vscode (`code --install-extension ChamaraIresh.dataverse-solution-atlas-vscode`)
- **XrmToolBox Plugin (NuGet.org):** https://www.nuget.org/packages/DataverseSolutionAtlas.XrmToolBox *(XrmToolBox Tool Library registration in progress)*
- **Live Remote HTTP MCP (Cloudflare Workers):** `https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp`
- **GitHub Repository & Releases:** https://github.com/chamarairesh1982/dataverse-solution-atlas

---

## Wiki Pages

| Guide | What You Will Learn |
| --- | --- |
| **[1. Getting Started & Browser Explorer](Getting-Started-and-Browser-Guide.md)** | Drag-and-drop raw `make.powerapps.com` `.zip` exports or unpacked folders, isolate Blast Radius, inspect Before/After Fix Recipes, run Visual Diff, test Multi-Solution Portfolio collisions, and print A4 CAB reports. |
| **[2. CLI & Live Dataverse Connector Guide](CLI-and-Live-Dataverse-Guide.md)** | Full CLI reference (`build`, `fetch-live`, `audit`, `report`, `fix`, `diff`, `impact`, `mermaid`, `serve`, `mcp`), Managed vs. Unmanaged workflows, and multi-solution builds. |
| **[3. 23 Built-In Rules & Custom Team Policies](Rules-and-Custom-Policies.md)** | Complete catalog of all 23 ALM, performance, hardcoded-validation, Power Pages, Power Fx, layer-collision, and Active-Layer override rules plus `dataverse-atlas.config.json` custom rules, severity overrides, and expiring CAB waivers. |
| **[4. CI/CD: GitHub Actions (SARIF 2.1.0) & Azure DevOps](CI-CD-GitHub-Actions-and-Azure-DevOps.md)** | Drop-in GitHub Action (`action.yml`) with native inline PR Code Scanning annotations, PR diff comments, and Azure DevOps Power Platform ALM pipeline template. |
| **[5. MCP & AI Coding Agents Guide](MCP-and-AI-Agents-Guide.md)** | Grounding Claude Code, Codex, Antigravity, and Cursor with all 9 read-only MCP tools (stdio, local HTTP, Cloudflare Worker) and `SKILL.md`. |
| **[6. Testing Matrix & Official Microsoft CoE Benchmarks](Testing-and-Microsoft-Benchmarks.md)** | Published benchmark results across **7 official Microsoft CoE Starter Kit Managed & Unmanaged `.zip` solutions** (up to 28.9 MB / 1,924 nodes / 3,240 edges / 129 findings) and our **25-suite** automated test matrix. |
| **[7. XrmToolBox Plugin, VS Code Extension & npm Distribution](XrmToolBox-VSCode-and-npm-Distribution.md)** | Install from Visual Studio Code Marketplace & NuGet.org, sideload/build the native C# WebView2 XrmToolBox plugin, automate releases via passwordless OIDC Trusted Publishing, and integrate via the `postMessage` Host Bridge. |

---

## Core Design Principles

1. **Every Dependency & Risk Carries a Primary `file:line` Receipt:** Never guesses or invents relationships. Every edge visibly separates **`declared`** XML/JSON manifest declarations (solid line) from **`static_ref`** C#/JS/Liquid/Flow code matches (dashed line).
2. **100% Browser-Local Privacy:** Dropping a client's Dynamics 365 `.zip` onto https://dataverse-solution-atlas.web.app/ unzips and parses it purely inside browser memory using native `DecompressionStream` — **zero bytes ever leave your machine**.
3. **Zero External Runtime Dependencies:** Pure Node.js 22+ ESM and vanilla browser ES modules — no `npm install`, no Docker, no cloud database required.
