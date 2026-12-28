# 3. 23 Built-In Rules & Custom Team Policies

## ALM Readiness Score Formula

Scoring is 100% transparent and deterministic (never a black box):

```text
ALM Score = max(0, 100 - (critical * 18 + high * 10 + medium * 5))
```

| Score Range | Grade | Recommended ALM Action |
| --- | --- | --- |
| **85–100** | `Ready` | Safe to promote to Test / UAT / Production |
| **60–84** | `Needs Hardening` | Review medium/high items or document CAB waivers |
| **0–59** | `Blocked for Prod ALM` | Fix Critical/High blockers before release |

---

## Complete 23-Rule Reference

| # | Rule ID | Severity | Category | What It Catches |
| ---: | --- | :--- | :--- | --- |
| 1 | `UNFILTERED_UPDATE_PLUGIN` | **Critical** | Performance | `Update` plugin step with empty/missing `<FilteringAttributes>` (recursion & latency hazard) |
| 2 | `SYNC_HTTP_IN_PLUGIN` | **Critical** | Performance | `HttpClient` / `WebClient` / `HttpWebRequest` inside a synchronous plugin (2-min sandbox timeout & SQL lock risk) |
| 3 | `HARDCODED_ENVIRONMENT_URL` | **Critical** | ALM | Hardcoded `.crm*.dynamics.com` URL in C#, JS, Power Automate Flow, or Dataverse Webhook Service Endpoint |
| 4 | `FLOW_INFINITE_LOOP_RISK` | **Critical** | Performance | Cloud Flow triggers on `Update` of table `X` and writes back to `X` without filtering attributes or trigger condition |
| 5 | `COLUMNSET_ALL_COLUMNS` | **High** | Performance | `new ColumnSet(true)` in C# plugin (ignores comments) |
| 6 | `RETRIEVEMULTIPLE_NO_TOPCOUNT` | **High** | Performance | `new QueryExpression(...)` without `TopCount` or `PageInfo` bound |
| 7 | `HARDCODED_VALIDATION` | **High** | Maintainability | Raw magic OptionSet integers (`10000000x`) hardcoded in C# validation logic |
| 8 | `HARDCODED_GUID` | **High** | ALM | Raw record GUID literals embedded in C# or Form JS instead of Alternate Keys / Env Vars |
| 9 | `UNFILTERED_DATAVERSE_FLOW_TRIGGER` | **High** | Performance | Power Automate Dataverse `Update` trigger with empty `filteringattributes` |
| 10 | `RIBBON_ORPHAN_WEBRESOURCE` | **High** | ALM | `RibbonDiffXml` command referencing a `$webresource:` JS library missing from the solution |
| 11 | `FLOW_UNMANAGED_CONNECTION_REF` | **High** | ALM | Cloud Flow binds to a `connectionReferenceLogicalName` not packaged in the solution |
| 12 | `POWER_PAGES_FETCHXML_NO_COUNT` | **High** | Performance | Power Pages Liquid `{% fetchxml %}` missing `count` or `top` attribute |
| 13 | `POWER_PAGES_LIQUID_UNESCAPED_OUTPUT` | **High** | Security/ALM | Power Pages Liquid outputs `{{ request.params[...] }}` without `| escape` (XSS risk) |
| 14 | `DEPRECATED_XRM_PAGE` | **Medium** | Deprecation | Legacy `Xrm.Page` client API in JS WebResources (skips comments) |
| 15 | `CUSTOM_API_MISSING_PLUGIN_TYPE` | **Medium** | Maintainability | Custom API declared without a matching `IPlugin` implementation in the solution |
| 16 | `SECURITY_ROLE_GLOBAL_DELETE` | **Medium** | ALM/Security | Security Role grants Organization-wide (`Global`) `prvDelete*` privilege |
| 17 | `MISSING_PUBLISHER_PREFIX` | **Medium** | ALM | Custom table, column, Connection Ref, or Env Var does not match `Solution.xml` `<CustomizationPrefix>` (e.g., `new_`) |
| 18 | `BUSINESS_RULE_JS_CONFLICT` | **Medium** | Maintainability | Both a Business Rule and a client JS WebResource manipulate the same Dataverse column |
| 19 | `CROSS_SOLUTION_LAYER_COLLISION` | **High / Med** | ALM | Two or more solutions modify the same component across Managed/Unmanaged layers (Portfolio mode) |
| 20 | `UNMANAGED_ACTIVE_LAYER_OVERRIDE` | **Critical** | ALM | Unmanaged `Active` customization layer (`msdyn_componentlayer`) overrides a Managed component in Test/Prod, silently masking future managed upgrades |
| 21 | `POWER_FX_FORALL_PATCH_N_PLUS_ONE` | **High** | Performance | Canvas App Power Fx executes `Patch`/`UpdateIf`/`RemoveIf` inside `ForAll()` (N+1 Dataverse API throttling loop) |
| 22 | `POWER_FX_HARDCODED_ENVIRONMENT_URL` | **Critical** | ALM | Hardcoded `.crm*.dynamics.com` environment URL inside Canvas App Power Fx (`Controls/*.json` or `Src/*.fx.yaml`) |
| 23 | `POWER_FX_HARDCODED_GUID` | **High** | ALM | Hardcoded Dataverse record GUID literal inside Canvas App Power Fx formulas |

*(Plus `SUPPRESSION_EXPIRED` when a configured CAB waiver passes its `expires` date.)*

---

## Custom Team Policy Config (`dataverse-atlas.config.json`)

Copy [`dataverse-atlas.config.example.json`](../../dataverse-atlas.config.example.json) into your solution root (or pass `--config`):

```json
{
  "severityOverrides": {
    "MISSING_PUBLISHER_PREFIX": "high",
    "SECURITY_ROLE_GLOBAL_DELETE": "off"
  },
  "suppressions": [
    {
      "ruleId": "DEPRECATED_XRM_PAGE",
      "file": "WebResources/contoso_opportunity_form.js",
      "reason": "Scheduled for Q1 2027 Unified Interface migration (Ticket CRM-412)",
      "expires": "2027-03-31"
    }
  ],
  "customRules": [
    {
      "id": "ORG_FORBIDDEN_CONSOLE_LOG",
      "title": "Leftover console.log statement in WebResource JS",
      "severity": "medium",
      "category": "maintainability",
      "appliesTo": ["web_resource"],
      "pattern": "\\bconsole\\.log\\s*\\(",
      "remediation": "Remove debug console.log calls before deploying to Test/Prod."
    }
  ]
}
```

- Active suppressions are recorded in `atlas.suppressedRisks[]` for full CAB auditability.
- Once `expires` is in the past, the original finding automatically reactivates AND a `SUPPRESSION_EXPIRED` warning is raised so legacy waivers never silently linger.

---

[← CLI & Live Dataverse Guide](CLI-and-Live-Dataverse-Guide.md) · [Next: CI/CD (GitHub Actions & Azure DevOps) →](CI-CD-GitHub-Actions-and-Azure-DevOps.md)
