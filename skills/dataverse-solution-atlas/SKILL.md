---
name: dataverse-solution-atlas
description: Ground Dynamics 365 & Dataverse code reviews, schema edits, and ALM audits using the read-only Dataverse Solution Atlas MCP server. Always check blast radius, field usage, and hardcoded validation risks before modifying tables, plugins, flows, or web resources.
---

# Dataverse Solution Atlas Skill

Use the `dataverse-solution-atlas-mcp` tools before proposing or making any change to a Dynamics 365 / Power Platform solution.

## Grounding Rules

1. **Check blast radius first:** Before renaming, removing, or changing the type/options of a Dataverse table or column, call `trace_field_usage` and `analyze_blast_radius`.
2. **Cite primary receipts:** Always report the exact `file:line` receipt and distinguish `declared` XML/JSON metadata from `static_ref` C#/JS/Flow code matches.
3. **Never invent runtime state:** This MCP analyzes unpacked solution files statically. Explicitly state when runtime Dataverse records, unmanaged hotfix layers, or compiled assemblies without C# source are outside static scope.
4. **Run ALM checks before PR/release:** Call `check_alm_readiness` and `list_risk_findings` to surface hardcoded GUIDs, hardcoded `.crm*.dynamics.com` URLs, unfiltered Update plugin steps, `new ColumnSet(true)`, hardcoded OptionSet validations, and deprecated `Xrm.Page` calls.
