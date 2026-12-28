# 2. CLI & Live Dataverse Connector Guide

**Requirement:** Node.js 22+ (`node --version`). Zero `npm install` needed.

```sh
git clone https://github.com/chamarairesh1982/dataverse-solution-atlas.git
cd dataverse-solution-atlas
```

---

## Command Reference

### 1. Build a Deterministic, SHA-256-Verified Atlas (`build`)
```sh
# Single unpacked solution
node src/cli.mjs build --source ./unpacked-solution --out ./out

# Multi-solution portfolio (comma-separated) with cross-solution layer collision detection
node src/cli.mjs build --source ./sol-core,./sol-sales,./sol-service --out ./portfolio-out

# With custom organization policy, severity overrides, and expiring CAB waivers
node src/cli.mjs build --source ./unpacked-solution --config ./dataverse-atlas.config.json --out ./out
```
*(If a `dataverse-atlas.config.json` exists inside the `--source` directory, it is automatically loaded.)*

### 2. Pull Directly From a Live Dataverse Environment (`fetch-live`)
Strictly **read-only `GET`** queries against Dataverse Web API v9.2 (`EntityDefinitions`, `sdkmessageprocessingsteps`, `workflows`, Base64 `webresourceset`, `customapis`, `environmentvariabledefinitions`, `connectionreferences`).

```sh
# Option A: Using DATAVERSE_TOKEN environment variable
export DATAVERSE_TOKEN="<bearer-jwt>"
node src/cli.mjs fetch-live --env https://yourorg.crm4.dynamics.com --solution MySolution --out ./live-out

# Option B: Using Azure CLI (`az login` already completed)
node src/cli.mjs fetch-live --env https://yourorg.crm4.dynamics.com --solution MySolution --use-az-cli --out ./live-out
```
*Note: Never commit tokens or live production data exports to public repositories.*

### 3. Enforce an ALM Quality Gate (`audit`)
```sh
# Print full citation-pinned report
node src/cli.mjs audit --atlas ./out/atlas.json

# Fail CI with exit code 2 if any Critical (or High / Medium) findings exist
node src/cli.mjs audit --atlas ./out/atlas.json --fail-on critical
```

### 4. Export Executive CAB Reports & SARIF 2.1.0 (`report`)
```sh
node src/cli.mjs report --atlas ./out/atlas.json --format md    > cab-audit.md
node src/cli.mjs report --atlas ./out/atlas.json --format csv   > alm-risks.csv
node src/cli.mjs report --atlas ./out/atlas.json --format sarif > dataverse-atlas.sarif
```

### 5. Generate Before/After Code Fix Recipes (`fix`)
```sh
# All recipes or filtered by rule/component
node src/cli.mjs fix --atlas ./out/atlas.json --rule COLUMNSET_ALL_COLUMNS
node src/cli.mjs fix --atlas ./out/atlas.json --component plugin_code:contoso.sales.plugins.accountsyncplugin
```

### 6. Diff Two Solution Versions or Unmanaged vs. Managed (`diff`)
```sh
node src/cli.mjs diff --base ./v1/atlas.json --target ./v2/atlas.json --fail-on-new-risk

# Generate a paste-ready Pull Request Markdown comment
node scripts/pr-comment.mjs --base ./v1/atlas.json --target ./v2/atlas.json > pr-comment.md
```

### 7. Blast-Radius Impact & Mermaid Architecture Diagrams (`impact`, `mermaid`)
```sh
node src/cli.mjs impact  --atlas ./out/atlas.json --component field:opportunity.discountpercentage --depth 3
node src/cli.mjs mermaid --atlas ./out/atlas.json --component table:opportunity
node src/cli.mjs mermaid --atlas ./out/atlas.json --include-fields > architecture.mmd
```

### 8. Run Local Interactive Explorer + Streamable HTTP MCP (`serve`)
```sh
node src/cli.mjs serve --atlas ./out/atlas.json --port 4180
# Web Explorer : http://127.0.0.1:4180/
# HTTP MCP     : http://127.0.0.1:4180/mcp
# Health Check : http://127.0.0.1:4180/healthz
```

---

[← Getting Started](Getting-Started-and-Browser-Guide.md) · [Next: Rules & Custom Policies →](Rules-and-Custom-Policies.md)
