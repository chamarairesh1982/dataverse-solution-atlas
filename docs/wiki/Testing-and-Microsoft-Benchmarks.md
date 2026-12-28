# Testing Matrix & Official Microsoft CoE Benchmarks

**Dataverse Solution Atlas (`v1.3.0`)** is verified against both **7 real, official Microsoft Power Platform Managed & Unmanaged `.zip` solutions** (from [`microsoft/coe-starter-kit`](https://github.com/microsoft/coe-starter-kit), `CoEStarterKit-February2026` release — up to **28.9 MB**, **1,924 components**, and **3,240 citation-pinned edges** including recursive `.msapp` Canvas App parsing) and a **22-suite zero-dependency automated test matrix** (`tests/atlas.test.mjs`) covering all 20 rules, nested `.msapp` Power Fx, child flows, active layers, direct `.zip` CLI builds, and Fix Recipes.

[← Back to Wiki Home](Home.md)

---

## 1. Official Microsoft Power Platform CoE Starter Kit Benchmarks

Every `.zip` below was downloaded unmodified from Microsoft's official `microsoft/coe-starter-kit` (`CoEStarterKit-February2026`) GitHub release and parsed directly using the zero-dependency ZIP reader (`parseSolutionZipBuffer`) and full 19-rule + SARIF 2.1.0 + Markdown CAB pipeline on Node.js 22 (single core, no native addons).

| # | Official Microsoft Solution Package | Packaging | ZIP Size | Entries | Total Parse Time | Nodes | Edges | Findings / SARIF | Key Verified Detections |
| :-: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `admintaskanalysis_core_1.3.20230724.1_managed.zip` | Managed | 16 KB | — | **51 ms** | 40 | 41 | 1 / 1 | 1 Table, 33 Fields, 1 AppModule, 1 Business Rule (`ClientActivities`), 3 Connection Refs, 1 Security Role |
| 2 | `ALMAcceleratorSampleSolution_1.0.20231109.2.zip` *(from `Samples.zip`)* | Unmanaged | — | — | **18 ms** | 40 | 35 | 1 / 1 | 1 Table, 19 Fields, 6 Cloud Flows, 7 Env Vars, 3 Connection Refs, 1 Canvas App, 1 AppModule, 1 Plugin Step, 1 Security Role |
| 3 | `CenterofExcellencePipelineAccelerator_1.0.20231109.1.zip` | **Unmanaged** | — | — | **59 ms** | **247** | **297** | **6 / 6** | Exact baseline for Managed vs. Unmanaged parity test |
| 4 | `CenterofExcellencePipelineAccelerator_1.0.20231109.1_managed.zip` | **Managed** | — | — | **61 ms** | **247** | **297** | **6 / 6** | **100% 1:1 parity** with Unmanaged (#3): `diffAtlases(u, m)` → `unmanaged_to_managed` with **0 spurious diffs**; reverse → `managed_to_unmanaged_warning` |
| 5 | `CenterofExcellenceInnovationBacklog_3.1_managed.zip` | Managed | 1.56 MB | 34 | **87–126 ms** *(25 ms unzip)* | 455 | 535 | 18 / 18 | 15 Tables, 426 Fields (24 `Formulas/*.xaml` annotated cleanly on columns — zero false Business Rules), 2 Canvas Apps, 2 Cloud Flows, 8 Connection Refs, 1 Env Var, 1 Security Role (`18× SECURITY_ROLE_GLOBAL_DELETE`) |
| 6 | `CenterofExcellenceNurtureComponents_3.20.3_managed.zip` | Managed | 2.78 MB | 55 | **161 ms** *(37 ms unzip)* | 401 | 501 | 25 / 25 | 15 Tables, 350 Fields, 9 Canvas Apps, 8 Cloud Flows, 5 Connection Refs, 7 Env Vars, 2 AppModules, 1 Business Rule, 1 Ribbon Command, 3 Security Roles (`6× FLOW_UNMANAGED_CONNECTION_REF`, `15× SECURITY_ROLE_GLOBAL_DELETE`, `4× MISSING_PUBLISHER_PREFIX`) |
| 7 | `CenterofExcellenceCoreComponents_4.50.9_managed.zip` | Managed | **28.9 MB** *(28,296 KB)* | **534** | **1,260 ms** *(230 ms unzip)* | **1,914** | **2,633** | **113 / 113** | 46 Tables, 1,586 Fields, 114 Cloud Flows, 69 Canvas Apps, 59 Env Vars, 21 Connection Refs, 9 AppModules, 5 Business Rules, 1 BPF, 1 Ribbon Command, 3 Security Roles (`1× HARDCODED_ENVIRONMENT_URL`, `58× MISSING_PUBLISHER_PREFIX`, `54× SECURITY_ROLE_GLOBAL_DELETE`); `31,549` B Markdown CAB report |

### Deep Graph Enrichment (`v1.3.0` Nested `.msapp` + Child-Flow & Env-Var Tracing)

Recursively inflating embedded Microsoft `CanvasApps/*.msapp` archives and tracing Power Automate `workflowReferenceName` + `Display Name (schema_name)` expressions unlocked **+664 real dependency edges** across the three largest Microsoft CoE Managed solutions:

| Official Microsoft CoE Solution | Canvas App → Table | Canvas App → Flow | Flow → Env Var | Parent → Child Flow | Total Edges (`v1.3.0`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `CenterofExcellenceInnovationBacklog_3.1_managed.zip` | **30** | 0 | 0 | 0 | **565** |
| `CenterofExcellenceNurtureComponents_3.20.3_managed.zip` | **24** | 0 | **2** | **1** | **528** |
| `CenterofExcellenceCoreComponents_4.50.9_managed.zip` | **214** | **42** | **269** | **82** | **3,240** |

### Multi-Solution Microsoft CoE Portfolio Stress Test (`mergeAtlases`)

Merging the three largest Microsoft CoE Managed solutions (`Core 4.50.9` + `Nurture 3.20.3` + `InnovationBacklog 3.1`) into a single cross-solution portfolio graph:

| Portfolio Metric | Measured Result |
| --- | --- |
| **Merge Execution Time** | **13 ms** |
| **Merged Graph Size** | **2,744 nodes / 3,669 edges** |
| **Real Cross-Solution Layer Collisions Detected (Rule #19)** | **26 collisions** (e.g., `field:admin_pulsefeedback.*` columns shared across `CenterofExcellenceCoreComponents` and `CenterofExcellenceNurtureComponents`) |

### Engineering Hardening Driven Directly by Microsoft Fixtures (`v1.0.1`)
Testing against real Microsoft solutions surfaced and permanently resolved four production edge cases (now locked in regression tests):
1. **80× Faster Line Lookup:** Replaced `O(N)` string-split line lookup with an `O(log L)` binary-search newline offset index, dropping 27,000-line Microsoft monolithic `customizations.xml` parsing from ~10s to **~0.12s** (and the entire 28.9 MB Core solution to **1.26s**).
2. **`Formulas/*.xaml` Classification:** Power Fx calculated/rollup formula XAML files are now annotated directly onto their parent Dataverse `field` nodes instead of being misclassified as Business Rules.
3. **Real Microsoft `ClientActivities` Business Rules:** Detects `<mxswa:ActivityReference AssemblyQualifiedName="Microsoft.Crm.Workflow.Activities.ClientActivities...">` XAML Business Rules alongside standard workflow layouts.
4. **UTF-8 BOM Stripping & Monolithic Extraction:** Strips leading `\uFEFF` BOMs from Power Platform XML/JSON exports and extracts `<AppModule>`, `<CanvasApp>`, and `<RibbonDiffXml>` from monolithic `customizations.xml` files.

---

## 2. Automated Test Suite Matrix (25/25 Suites Passing)

Run the full automated test suite locally in under 2 seconds with zero setup:

```sh
node --test tests/atlas.test.mjs
```

| # | Test Suite (`tests/atlas.test.mjs`) | What It Verifies |
| :-: | --- | --- |
| 1 | Deterministic Atlas & SHA-256 Manifest | Verifies deterministic node/edge IDs, SHA-256 file hashes, and complete `file:line` receipts on `sample-solution/`. |
| 2 | ALM & Anti-Pattern Rules + Clean-File Precision | Confirms rule detections fire accurately and zero false positives occur on clean/commented C# & JS files. |
| 3 | Field Usage & Blast Radius Traversal | Verifies upstream/downstream tracing across plugins, flows, BPFs, Business Rules, PCF controls, Power Pages, and WebResources. |
| 4 | MCP JSON-RPC 2.0 over `stdio` | Exercises `initialize`, `tools/list`, and `tools/call` over `src/mcp-server.mjs`. |
| 5 | Local Streamable HTTP MCP + Web Explorer | Verifies `/healthz`, `/mcp`, CORS headers, and static Explorer asset delivery on `src/mcp-http.mjs`. |
| 6 | ALM Snapshot Diffing (`diffAtlases`) | Verifies added/removed nodes, edges, ALM score delta, and risk deltas between two solution versions. |
| 7 | Cloudflare Worker Remote MCP | Verifies `worker/mcp-worker.mjs` handles `/healthz`, CORS `OPTIONS`, `initialize`, `tools/list`, and `tools/call`. |
| 8 | Zero-Dependency Browser ZIP Reader & PR Markdown | Verifies native `DecompressionStream` / deflate `.zip` parsing and `scripts/pr-comment.mjs` formatting. |
| 9 | Monolithic `customizations.xml` ZIP Export | Verifies raw `make.powerapps.com` single-file XML ZIP packages parse cleanly without `pac solution unpack`. |
| 10 | OASIS SARIF 2.1.0 & Fix Recipes via MCP | Verifies SARIF schema compliance, rule/result mapping, and MCP tool #9 `get_fix_recipe`. |
| 11 | Multi-Solution Portfolio Merge & Collisions | Verifies `mergeAtlases` and Rule #19 `CROSS_SOLUTION_LAYER_COLLISION` detection across Managed/Unmanaged overlaps. |
| 12 | Custom Team Policy Engine | Verifies `dataverse-atlas.config.json` custom regex rules, severity overrides, active waivers, and `SUPPRESSION_EXPIRED`. |
| 13 | Live Dataverse Web API v9.2 Connector | Verifies `fetchLiveDataverseSolution` transforms mocked read-only Web API v9.2 payloads into a full verified atlas. |
| 14 | Microsoft CoE Managed vs. Unmanaged Parity | Locks in BOM stripping, `Formulas/*.xaml` column annotation, `ClientActivities` Business Rules, `<CanvasApp>`/`<AppModule>` extraction, and Managed ↔ Unmanaged diff transitions. |
| 15 | Negative & Edge-Case Resilience | Confirms corrupt ZIPs fail cleanly with descriptive errors, empty folders produce valid empty atlases, malformed Flow JSON doesn't crash the pipeline, and circular `A ↔ B` table lookups terminate cleanly during blast-radius traversal. |
| 16 | End-to-End CLI Command Matrix | Spawns `node src/cli.mjs` across `build`, portfolio `build`, `audit --fail-on critical` (verifying exit code `2`), `report` (`md`, `csv`, `sarif`), `fix`, `diff`, `impact`, and `mermaid`. |
| 17 | MCP Worker & HTTP Security Guardrails | Confirms rejection of HTTP `GET` (`405`), malformed JSON (`400` / `-32700`), oversized payloads (`413`), unknown JSON-RPC methods (`-32601`), and unknown MCP tools (`isError: true`). |
| 18 | Complete 19-Rule Fix Recipe Coverage | Iterates all 19 built-in rule IDs to verify every rule returns non-empty Before/After code patches and an AI Refactor Prompt. |
| 19 | All 19 Built-In Rules Positive & Negative Trigger Matrix | Triggers every single one of Rules #1–#19 on synthetic violations with exact `file:line` receipts AND verifies **0 false positives** (`100/100` ALM score) on a clean counterpart solution. |
| 20 | Managed/Unmanaged Transitions & Full Report Roundtrip | Verifies `unmanaged_to_managed`, `managed_to_unmanaged_warning`, and `unchanged` transitions alongside OASIS SARIF 2.1.0, CSV, and Markdown CAB report roundtrips. |
| 21 | Direct `.zip` CLI Single & Multi-Solution Portfolio Build | Spawns `node src/cli.mjs build --source ./SolA.zip` and `--source ./SolA.zip,./SolB.zip` directly without `pac solution unpack`, verifying single-ZIP build and cross-solution layer collision detection. |
| 22 | Phase 2 Deep Parsing: `.msapp` Power Fx/DataSources, Child Flows, Rule #20 Active Layers & `.dll` Transparency | Verifies nested `.msapp` Canvas App → Table/Field/Flow edges, `Display Name (schema_name)` Env Vars, `workflowReferenceName` child flows, Rule #20 `UNMANAGED_ACTIVE_LAYER_OVERRIDE` (static + live `msdyn_componentlayers`), Fix Recipe, and compiled `.dll` scope disclosure. |
| 23 | Phase 3 Ecosystem Distribution: XrmToolBox C# Plugin, VS Code Extension & Host Bridge | Validates `.NET 4.8` XrmToolBox `.csproj`/`.nuspec`/`AtlasPluginControl.cs`, VS Code extension manifest + syntax (`node --check`), and `web/app.js` `postMessage` Host Bridge. |
| 24 | `v1.5.0` Power Fx Rules (#21–#23) Positive & Negative Matrix | Triggers `POWER_FX_FORALL_PATCH_N_PLUS_ONE`, `POWER_FX_HARDCODED_ENVIRONMENT_URL`, and `POWER_FX_HARDCODED_GUID` on embedded `Controls/*.json` & `.fx.yaml`, verifies `powerfx` Fix Recipes, and confirms **0 false positives** on commented/clean formulas. |
| 25 | `v1.5.0` Compiled `.dll` Binary Scanner & Security Role Matrix | Verifies safe raw-byte PE/UTF-16LE scanning for `HttpClient`, `ColumnSet::set_AllColumns`, and hardcoded Dynamics URLs in Managed `.zip` `.dll`s, XrmToolBox `CompiledAssemblyAuditor.cs`, and the `Roles` Security Matrix UI. |

---

## 3. Reproduce Benchmarks on Any Official Microsoft Solution

Microsoft solution `.zip` files are intentionally **not** committed to this repository to keep the repo lightweight and respect third-party licensing. You can benchmark any official Microsoft CoE or customer `.zip` yourself in seconds:

1. Download any `.zip` from [`microsoft/coe-starter-kit/releases`](https://github.com/microsoft/coe-starter-kit/releases).
2. **Browser (Zero Install):** Open https://dataverse-solution-atlas.web.app/ and drag-and-drop one or multiple `.zip` files straight onto the canvas (100% browser-local — zero upload).
3. **CLI (Direct `.zip` — Zero `pac solution unpack` Needed!):**
   ```sh
   # Pass the raw Microsoft .zip directly to the CLI
   node src/cli.mjs build --source ./CenterofExcellenceCoreComponents_4.50.9_managed.zip --out ./coe-out
   node src/cli.mjs report --atlas ./coe-out/atlas.json --format sarif > ./coe-out/coe.sarif
   node src/cli.mjs report --atlas ./coe-out/atlas.json --format md    > ./coe-out/cab-audit.md
   ```

---

[← Back to Wiki Home](Home.md)
