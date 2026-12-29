/**
 * Citation-pinned Dynamics 365 & Power Platform ALM / Architecture Risk Auditor.
 * Every finding carries an exact file, 1-indexed line, code excerpt, severity,
 * and remediation guidance — zero black-box scoring.
 */
import { makeReceipt, slugify } from './xml-utils.mjs';

const SEVERITY_WEIGHT = {
  critical: 18,
  high: 10,
  medium: 5,
};

const GUID_RE = /["']\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?["']/gi;
const DYNAMICS_URL_RE = /https?:\/\/[a-z0-9-]+\.crm\d*\.dynamics\.com[^\s"'`)]*/gi;

function isInsideLineComment(content, index) {
  const lineStart = content.lastIndexOf('\n', index) + 1;
  const prefix = content.slice(lineStart, index);
  // Ignore // inside URLs like https://
  const strippedUrls = prefix.replace(/https?:\/\//gi, '        ');
  return strippedUrls.includes('//');
}

function findCodeMatches(content, regex) {
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  const matches = [];
  let m;
  while ((m = re.exec(content)) !== null) {
    if (!isInsideLineComment(content, m.index)) {
      matches.push(m);
    }
  }
  return matches;
}

export function auditParsedSolution(parsed) {
  const findings = [];
  let seq = 1;

  function addFinding({
    ruleId,
    title,
    severity,
    category,
    componentId,
    summary,
    remediation,
    receipt,
  }) {
    findings.push({
      id: `risk-${String(seq++).padStart(3, '0')}-${slugify(ruleId)}`,
      ruleId,
      title,
      severity,
      category,
      componentId,
      summary,
      remediation,
      receipt,
    });
  }

  // Rule 1: Unfiltered Update Plugin Step + Rule 26: Sync RetrieveMultiple + Rule 28: Missing AsyncAutoDelete
  for (const step of parsed.pluginStepMeta) {
    const msgLower = step.message.toLowerCase();
    if ((msgLower === 'update' || msgLower === 'updatemultiple') && step.filteringAttributes.length === 0) {
      addFinding({
        ruleId: 'UNFILTERED_UPDATE_PLUGIN',
        title: 'Update plugin step has no FilteringAttributes',
        severity: 'critical',
        category: 'performance',
        componentId: step.id,
        summary: `Step "${step.stepName}" fires on every Update of "${step.primaryEntity}" regardless of which column changed, risking recursive update loops and unnecessary Dataverse execution latency.`,
        remediation: 'Restrict FilteringAttributes in Plugin Registration Tool / solution XML to only the exact columns this plugin consumes.',
        receipt: makeReceipt(step.relPath, step.xml, step.filterLineOffset, 'declared'),
      });
    }

    // Rule 26: Synchronous Plugin on RetrieveMultiple
    if (msgLower === 'retrievemultiple' && step.modeCode === 0) {
      addFinding({
        ruleId: 'SYNC_PLUGIN_ON_RETRIEVE_MULTIPLE',
        title: `Synchronous plugin step registered on RetrieveMultiple (${step.primaryEntity})`,
        severity: 'critical',
        category: 'performance',
        componentId: step.id,
        summary: `Step "${step.stepName}" runs synchronously on every RetrieveMultiple query against "${step.primaryEntity}" (views, subgrids, lookups, OData calls), causing severe org-wide latency and throttling.`,
        remediation: 'Replace RetrieveMultiple plugins with Dataverse Security Roles, Column Security Profiles, Virtual Tables, or calculated/rollup columns.',
        receipt: makeReceipt(step.relPath, step.xml, step.stepOffset ?? step.filterLineOffset, 'declared'),
      });
    }

    // Rule 28: Async Plugin Step missing AsyncAutoDelete
    if (step.modeCode === 1 && step.asyncAutoDelete === false) {
      addFinding({
        ruleId: 'PLUGIN_STEP_MISSING_ASYNC_AUTO_DELETE',
        title: `Async plugin step "${step.stepName}" has AsyncAutoDelete disabled`,
        severity: 'medium',
        category: 'performance',
        componentId: step.id,
        summary: `Asynchronous step "${step.stepName}" leaves succeeded System Job (asyncoperation) rows in Dataverse indefinitely, bloating database storage capacity over time.`,
        remediation: 'Enable Delete AsyncOperation if StatusCode = Successful (<AsyncAutoDelete>1</AsyncAutoDelete>) in Plugin Registration Tool.',
        receipt: makeReceipt(step.relPath, step.xml, step.stepOffset ?? step.filterLineOffset, 'declared'),
      });
    }
  }

  // Inspect C# plugins, Power Automate Cloud Flows, and WebResource JS
  for (const src of parsed.rawSources) {
    const { relPath, kind, content } = src;

    if (kind === 'plugin_cs') {
      const matchingNode = [...parsed.nodes.values()].find(
        (n) => n.type === 'plugin_code' && n.metadata?.file === relPath
      );
      const componentId = matchingNode ? matchingNode.id : `file:${relPath}`;

      // Rule 2: new ColumnSet(true)
      for (const m of findCodeMatches(content, /new\s+ColumnSet\s*\(\s*true\s*\)/g)) {
        addFinding({
          ruleId: 'COLUMNSET_ALL_COLUMNS',
          title: 'new ColumnSet(true) retrieves every column from Dataverse',
          severity: 'high',
          category: 'performance',
          componentId,
          summary: 'Retrieving all columns inflates SQL payload size, degrades Dataverse throughput, and couples plugin execution to unrelated schema additions.',
          remediation: 'Replace new ColumnSet(true) with an explicit column list, e.g. new ColumnSet("creditlimit", "contoso_creditstatus").',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 3: Synchronous external HTTP call inside plugin
      for (const m of findCodeMatches(content, /\b(?:HttpClient|WebClient|HttpWebRequest)\b/g)) {
        const isSync = matchingNode?.metadata?.isSynchronousStep !== false;
        addFinding({
          ruleId: 'SYNC_HTTP_IN_PLUGIN',
          title: 'External HTTP client invoked inside synchronous Dataverse plugin',
          severity: isSync ? 'critical' : 'medium',
          category: 'performance',
          componentId,
          summary: 'Calling external HTTP endpoints inside a Dataverse plugin risks the 2-minute sandbox timeout, holds SQL transaction locks, and fails transactions on transient network outages.',
          remediation: 'Offload outbound HTTP integration to Azure Service Bus, Dataverse Webhook, or an asynchronous Power Automate flow using an Environment Variable.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 4: Hardcoded business validations (magic OptionSet ints / literal strings guarding InvalidPluginExecutionException)
      for (const m of findCodeMatches(content, /\.Value\s*(?:==|!=)\s*(1\d{8})\b/g)) {
        addFinding({
          ruleId: 'HARDCODED_VALIDATION',
          title: `Hardcoded OptionSet / business rule literal (${m[1]})`,
          severity: 'high',
          category: 'maintainability',
          componentId,
          summary: `Plugin compares a Dataverse OptionSet against raw integer literal ${m[1]} inline. Hardcoded CRM validations silently drift from configuration and require code redeployment whenever business policies change.`,
          remediation: 'Move policy thresholds and status mappings into a Dataverse configuration table, Environment Variable, or strongly-typed generated enum shared across solutions.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 5: Hardcoded GUID in C#
      for (const m of findCodeMatches(content, GUID_RE)) {
        addFinding({
          ruleId: 'HARDCODED_GUID',
          title: `Hardcoded Dataverse record GUID (${m[1]})`,
          severity: 'high',
          category: 'alm',
          componentId,
          summary: `Record GUID ${m[1]} is hardcoded in C#. Record IDs rarely match across Dev, Test, UAT, and Production environments unless explicitly migrated with identical GUIDs.`,
          remediation: 'Resolve records via Alternate Key, Environment Variable, or a lookup query by logical code rather than hardcoding GUIDs.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 6: Hardcoded Dynamics 365 environment URL in C#
      for (const m of findCodeMatches(content, DYNAMICS_URL_RE)) {
        addFinding({
          ruleId: 'HARDCODED_ENVIRONMENT_URL',
          title: 'Hardcoded Dynamics 365 environment URL in plugin code',
          severity: 'critical',
          category: 'alm',
          componentId,
          summary: `Found hardcoded environment URL "${m[0]}". Deploying this solution to Test or Production will still point traffic at the wrong Dataverse environment.`,
          remediation: 'Read the target URL from a Dataverse Environment Variable or Plugin Unsecure/Secure Configuration.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 12: QueryExpression without TopCount or PageInfo (unbounded RetrieveMultiple)
      for (const m of findCodeMatches(content, /new\s+QueryExpression\s*\(/g)) {
        const windowText = content.slice(m.index, m.index + 600);
        if (!/\b(?:TopCount|PageInfo)\b/.test(windowText)) {
          addFinding({
            ruleId: 'RETRIEVEMULTIPLE_NO_TOPCOUNT',
            title: 'QueryExpression has no TopCount or PageInfo bound',
            severity: 'high',
            category: 'performance',
            componentId,
            summary: 'Executing RetrieveMultiple without TopCount or explicit PageInfo risks returning up to 5,000 rows per call, degrading plugin latency and memory usage.',
            remediation: 'Set query.TopCount or query.PageInfo = new PagingInfo { Count = ..., PageNumber = 1 } and restrict ColumnSet explicitly.',
            receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
          });
        }
      }
    }

    if (kind === 'cloud_flow') {
      const matchingNode = [...parsed.nodes.values()].find(
        (n) => n.type === 'cloud_flow' && n.metadata?.file === relPath
      );
      const componentId = matchingNode ? matchingNode.id : `file:${relPath}`;

      // Rule 7: Unfiltered Dataverse update trigger in Power Automate
      const emptyFilterRe = /"subscriptionRequest\/filteringattributes"\s*:\s*""/gi;
      let m;
      while ((m = emptyFilterRe.exec(content)) !== null) {
        addFinding({
          ruleId: 'UNFILTERED_DATAVERSE_FLOW_TRIGGER',
          title: 'Power Automate Dataverse trigger has empty filteringattributes',
          severity: 'high',
          category: 'performance',
          componentId,
          summary: 'Cloud Flow fires on every column modification of the table, multiplying Power Platform API consumption and triggering unintended runs.',
          remediation: 'Specify the exact comma-separated logical column names in "Select columns" (filteringattributes) on the Dataverse trigger.',
          receipt: makeReceipt(relPath, content, m.index, 'declared'),
        });
      }

      // Rule 6b: Hardcoded Dynamics 365 environment URL in Flow
      DYNAMICS_URL_RE.lastIndex = 0;
      while ((m = DYNAMICS_URL_RE.exec(content)) !== null) {
        addFinding({
          ruleId: 'HARDCODED_ENVIRONMENT_URL',
          title: 'Hardcoded Dynamics 365 environment URL in Power Automate flow',
          severity: 'critical',
          category: 'alm',
          componentId,
          summary: `Flow HTTP action hardcodes "${m[0]}" instead of using an Environment Variable, breaking ALM promotion across Dev → UAT → Prod.`,
          remediation: "Replace the hardcoded host with a Dataverse Environment Variable expression such as @{parameters('contoso_ErpBaseUrl')}.",
          receipt: makeReceipt(relPath, content, m.index, 'declared'),
        });
      }
    }

    if (kind === 'web_resource') {
      const matchingNode = [...parsed.nodes.values()].find(
        (n) => n.type === 'web_resource' && n.metadata?.file === relPath
      );
      const componentId = matchingNode ? matchingNode.id : `file:${relPath}`;

      // Rule 8: Deprecated Xrm.Page client API (ignoring comments)
      const xrmMatches = findCodeMatches(content, /\bXrm\.Page\b/g);
      if (xrmMatches.length > 0) {
        addFinding({
          ruleId: 'DEPRECATED_XRM_PAGE',
          title: `Deprecated Xrm.Page client API (${xrmMatches.length} occurrences)`,
          severity: 'medium',
          category: 'deprecation',
          componentId,
          summary: 'Xrm.Page is officially deprecated in Dynamics 365 Unified Interface and breaks in multi-session / modern form contexts.',
          remediation: 'Pass executionContext to the event handler and replace Xrm.Page with executionContext.getFormContext().',
          receipt: makeReceipt(relPath, content, xrmMatches[0].index, 'static_ref'),
        });
      }

      // Rule 5b: Hardcoded GUID in WebResource JS
      for (const m of findCodeMatches(content, GUID_RE)) {
        addFinding({
          ruleId: 'HARDCODED_GUID',
          title: `Hardcoded Dataverse record GUID in form script (${m[1]})`,
          severity: 'high',
          category: 'alm',
          componentId,
          summary: `Form script hardcodes record GUID ${m[1]}, creating silent environment-specific branches across Dev/Test/Prod.`,
          remediation: 'Query configuration metadata or flag records using a boolean/choice column instead of checking a hardcoded GUID in JavaScript.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 6c: Hardcoded Dynamics URL in JS
      for (const m of findCodeMatches(content, DYNAMICS_URL_RE)) {
        addFinding({
          ruleId: 'HARDCODED_ENVIRONMENT_URL',
          title: 'Hardcoded Dynamics 365 environment URL in WebResource JS',
          severity: 'critical',
          category: 'alm',
          componentId,
          summary: `WebResource references hardcoded environment URL "${m[0]}".`,
          remediation: 'Use Xrm.Utility.getGlobalContext().getClientUrl() or an Environment Variable lookup instead.',
          receipt: makeReceipt(relPath, content, m.index, 'static_ref'),
        });
      }

      // Rule 24: Unsupported DOM manipulation in Dynamics 365 WebResource JS
      const domMatches = findCodeMatches(
        content,
        /\b(?:window\.parent\.document|parent\.document|top\.document|document\.(?:getElementById|querySelector|querySelectorAll|getElementsByClassName))\b/g
      );
      if (domMatches.length > 0) {
        addFinding({
          ruleId: 'UNSUPPORTED_DOM_MANIPULATION',
          title: `Unsupported DOM manipulation in form script (${domMatches[0][0]})`,
          severity: 'high',
          category: 'maintainability',
          componentId,
          summary: `WebResource accesses internal DOM elements via "${domMatches[0][0]}" (${domMatches.length} occurrence${domMatches.length === 1 ? '' : 's'}). Direct DOM manipulation is unsupported by Microsoft and breaks across Unified Interface wave updates.`,
          remediation: 'Replace DOM queries with supported Client API calls (formContext.getControl(), formContext.ui.tabs, PCF controls, or Custom Pages).',
          receipt: makeReceipt(relPath, content, domMatches[0].index, 'static_ref'),
        });
      }

      // Rule 25: Synchronous XMLHttpRequest in WebResource JS
      const syncXhrMatches = findCodeMatches(
        content,
        /\.open\s*\(\s*['"](?:GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*[^,\r\n]+,\s*false\s*\)/gi
      );
      if (syncXhrMatches.length > 0) {
        addFinding({
          ruleId: 'SYNC_XHR_IN_WEBRESOURCE',
          title: 'Synchronous XMLHttpRequest freezes Dynamics 365 UI thread',
          severity: 'high',
          category: 'performance',
          componentId,
          summary: `WebResource invokes synchronous XMLHttpRequest.open(..., false), blocking the browser main thread and degrading form load/save responsiveness.`,
          remediation: 'Migrate to async Xrm.WebApi.retrieveRecord() / fetch() with async/await (and async OnSave handlers where supported).',
          receipt: makeReceipt(relPath, content, syncXhrMatches[0].index, 'static_ref'),
        });
      }
    }

    if (kind === 'power_page') {
      const matchingNode = [...parsed.nodes.values()].find(
        (n) => n.type === 'power_page' && n.metadata?.file === relPath
      );
      const componentId = matchingNode ? matchingNode.id : `file:${relPath}`;

      // Rule 17: Power Pages FetchXML missing count/top limit
      const fetchRe = /<fetch\b([^>]*)>/gi;
      let fm;
      while ((fm = fetchRe.exec(content)) !== null) {
        if (!/\b(?:count|top)\s*=/i.test(fm[1] || '')) {
          addFinding({
            ruleId: 'POWER_PAGES_FETCHXML_NO_COUNT',
            title: 'Power Pages Liquid FetchXML query has no count or top limit',
            severity: 'high',
            category: 'performance',
            componentId,
            summary: 'Unbounded FetchXML inside a public Power Pages Web Template can pull up to 5,000 rows per page request, causing severe portal throttling.',
            remediation: 'Add explicit count="50" or top="50" pagination attributes to the <fetch> tag.',
            receipt: makeReceipt(relPath, content, fm.index, 'static_ref'),
          });
        }
      }

      // Rule 18: Power Pages Liquid unescaped request.params output (XSS risk)
      const liquidParamRe = /\{\{\s*request\.params\[[^\]]+\]\s*\}\}/gi;
      let lm;
      while ((lm = liquidParamRe.exec(content)) !== null) {
        addFinding({
          ruleId: 'POWER_PAGES_LIQUID_UNESCAPED_OUTPUT',
          title: 'Unescaped request.params output in Power Pages Liquid template (XSS risk)',
          severity: 'high',
          category: 'alm',
          componentId,
          summary: `Liquid expression "${lm[0]}" outputs query-string input directly into HTML without escaping.`,
          remediation: 'Apply the Liquid `| escape` filter, e.g. `{{ request.params["account"] | escape }}`.',
          receipt: makeReceipt(relPath, content, lm.index, 'static_ref'),
        });
      }
    }

    if (kind === 'power_fx') {
      const componentId = src.componentId || `file:${relPath}`;
      // Strip block /* ... */ and line // ... comments (preserving https:// and http:// URLs)
      const stripped = content
        .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .replace(/(https?:\/\/)|\/\/[^\n]*/gi, (m, proto) => (proto ? m : ' '.repeat(m.length)));

      // Rule 21: Power Fx ForAll(..., Patch(...)) N+1 network call anti-pattern
      const forAllRe = /\bForAll\s*\(/gi;
      let fam;
      while ((fam = forAllRe.exec(stripped)) !== null) {
        const windowTxt = stripped.slice(fam.index, fam.index + 500);
        if (/\b(?:Patch|UpdateIf|RemoveIf)\s*\(/i.test(windowTxt)) {
          addFinding({
            ruleId: 'POWER_FX_FORALL_PATCH_N_PLUS_ONE',
            title: 'Power Fx ForAll() wraps Patch/UpdateIf (N+1 Dataverse API throttling risk)',
            severity: 'high',
            category: 'performance',
            componentId,
            summary: `Canvas App formula executes Patch/UpdateIf inside ForAll() in "${relPath}". Each loop iteration sends a separate network call to Dataverse, causing severe latency and API throttling on large collections.`,
            remediation: 'Invert the pattern to batch writes in a single request: Patch(DataSource, ForAll(Collection, { ... })) or offload bulk mutations to a Power Automate flow / Custom API.',
            receipt: makeReceipt(relPath, content, fam.index, 'static_ref'),
          });
          break; // Report once per screen/file to avoid spam
        }
      }

      // Rule 22: Hardcoded Dynamics 365 environment URL inside Power Fx formula
      DYNAMICS_URL_RE.lastIndex = 0;
      let uMatch;
      while ((uMatch = DYNAMICS_URL_RE.exec(stripped)) !== null) {
        addFinding({
          ruleId: 'POWER_FX_HARDCODED_ENVIRONMENT_URL',
          title: 'Hardcoded Dynamics 365 environment URL in Canvas App Power Fx formula',
          severity: 'critical',
          category: 'alm',
          componentId,
          summary: `Canvas App formula hardcodes "${uMatch[0]}" in "${relPath}". Promoting this app to Test or Production will still launch or query the wrong Dataverse environment.`,
          remediation: 'Store the environment URL in a Dataverse Environment Variable and read it via the Environment Variable Values table (or Host/Param context).',
          receipt: makeReceipt(relPath, content, uMatch.index, 'static_ref'),
        });
      }

      // Rule 23: Hardcoded record GUID literal inside Power Fx formula
      GUID_RE.lastIndex = 0;
      let gMatch;
      while ((gMatch = GUID_RE.exec(stripped)) !== null) {
        const guidVal = gMatch[1].toLowerCase();
        if (guidVal === '00000000-0000-0000-0000-000000000000') continue;
        addFinding({
          ruleId: 'POWER_FX_HARDCODED_GUID',
          title: `Hardcoded Dataverse record GUID (${guidVal}) in Canvas App Power Fx`,
          severity: 'high',
          category: 'alm',
          componentId,
          summary: `Power Fx formula hardcodes record GUID "${guidVal}" in "${relPath}", which breaks when migrating between Dev, Test, and Production unless records share identical GUIDs.`,
          remediation: 'Look up configuration/reference records by a unique logical key or Environment Variable instead of hardcoding a record GUID.',
          receipt: makeReceipt(relPath, content, gMatch.index, 'static_ref'),
        });
        break; // Cap per screen/file
      }
    }

    if (kind === 'service_endpoint') {
      const matchingNode = [...parsed.nodes.values()].find(
        (n) => n.type === 'service_endpoint' && n.metadata?.file === relPath
      );
      const componentId = matchingNode ? matchingNode.id : `file:${relPath}`;
      for (const m of findCodeMatches(content, DYNAMICS_URL_RE)) {
        addFinding({
          ruleId: 'HARDCODED_ENVIRONMENT_URL',
          title: 'Hardcoded Dynamics 365 Dev URL in Service Endpoint / Webhook',
          severity: 'critical',
          category: 'alm',
          componentId,
          summary: `Service Endpoint hardcodes "${m[0]}", which will misroute webhook traffic after promoting across environments.`,
          remediation: 'Parameterize Service Endpoint URLs in your deployment settings JSON / Azure DevOps release pipeline.',
          receipt: makeReceipt(relPath, content, m.index, 'declared'),
        });
      }
    }
  }

  // Rule 9: RibbonDiffXml references missing $webresource library
  for (const orphan of parsed.ribbonOrphans || []) {
    addFinding({
      ruleId: 'RIBBON_ORPHAN_WEBRESOURCE',
      title: `Ribbon command references missing WebResource (${orphan.missingLibrary})`,
      severity: 'high',
      category: 'alm',
      componentId: orphan.componentId,
      summary: `Ribbon CommandDefinition "${orphan.commandId}" invokes $webresource:${orphan.missingLibrary}, which is not packaged in this unpacked solution and will fail at runtime or block solution import.`,
      remediation: 'Add the missing JavaScript WebResource to the solution or remove the orphaned RibbonDiffXml CommandDefinition.',
      receipt: orphan.receipt,
    });
  }

  // Rule 10: Custom API missing backing PluginType in solution
  for (const issue of parsed.customApiIssues || []) {
    addFinding({
      ruleId: 'CUSTOM_API_MISSING_PLUGIN_TYPE',
      title: `Custom API "${issue.uniqueName}" has no mapped plugin implementation in solution`,
      severity: 'medium',
      category: 'maintainability',
      componentId: issue.apiId,
      summary: issue.pluginTypeName
        ? `Custom API "${issue.uniqueName}" declares PluginType "${issue.pluginTypeName}", but no matching C# IPlugin class was found in the unpacked source tree.`
        : `Custom API "${issue.uniqueName}" has an empty <plugintypename> declaration.`,
      remediation: 'Register and package the backing IPlugin assembly/source with the Custom API or document that it intentionally acts as a trigger-only event API.',
      receipt: issue.receipt,
    });
  }

  // Rule 11: Power Automate self-trigger infinite loop risk
  for (const lp of parsed.flowLoopCandidates || []) {
    addFinding({
      ruleId: 'FLOW_INFINITE_LOOP_RISK',
      title: `Cloud Flow "${lp.flowName}" updates the same table it triggers on (${lp.table})`,
      severity: 'critical',
      category: 'performance',
      componentId: lp.flowId,
      summary: `Trigger "${lp.triggerName}" fires on Update of "${lp.table}" with no filteringattributes or trigger condition while action "${lp.actionName}" writes back to "${lp.table}", risking an infinite Power Automate loop.`,
      remediation: 'Add explicit Select Columns (filteringattributes) and/or a Trigger Condition checking that the updated state has not already been applied.',
      receipt: lp.receipt,
    });
  }

  // Rule 13: Security Role grants Global-scope Delete privilege
  for (const priv of parsed.globalDeletePrivileges || []) {
    addFinding({
      ruleId: 'SECURITY_ROLE_GLOBAL_DELETE',
      title: `Security Role "${priv.roleName}" grants Organization-wide Delete on ${priv.table}`,
      severity: 'medium',
      category: 'alm',
      componentId: priv.roleId,
      summary: `Privilege ${priv.privilegeName} is set to Global (Organization) depth, allowing any holder of this role to delete all "${priv.table}" records across every business unit.`,
      remediation: 'Apply least-privilege depth (User or Business Unit) or replace Delete with Deactivate/StateCode governance.',
      receipt: priv.receipt,
    });
  }

  // Rule 14: Publisher prefix mismatch (e.g. leftover default new_ prefix)
  for (const pm of parsed.prefixMismatches || []) {
    addFinding({
      ruleId: 'MISSING_PUBLISHER_PREFIX',
      title: `${pm.kindLabel} "${pm.logicalName}" uses "${pm.foundPrefix}" instead of publisher prefix "${pm.expectedPrefix}"`,
      severity: 'medium',
      category: 'alm',
      componentId: pm.componentId,
      summary: `Component "${pm.logicalName}" does not match the Solution.xml publisher customization prefix ("${pm.expectedPrefix}"), indicating a default-publisher leak or cross-solution dependency.`,
      remediation: `Recreate the ${pm.kindLabel} under the "${pm.expectedPrefix}" publisher before promoting to Test/Production.`,
      receipt: pm.receipt,
    });
  }

  // Rule 15: Business Rule and Client JS WebResource both target the same column
  for (const cf of parsed.businessRuleConflicts || []) {
    addFinding({
      ruleId: 'BUSINESS_RULE_JS_CONFLICT',
      title: `Business Rule "${cf.ruleName}" overlaps with client JS on ${cf.fieldId.replace(/^field:/, '')}`,
      severity: 'medium',
      category: 'maintainability',
      componentId: cf.componentId,
      summary: `Both Business Rule "${cf.ruleName}" and WebResource(s) (${cf.webResources.join(', ')}) manipulate "${cf.fieldId.replace(/^field:/, '')}", creating race conditions on form load/change.`,
      remediation: 'Consolidate client-side UI logic for this column into either a single Business Rule or a single modern formContext script.',
      receipt: cf.receipt,
    });
  }

  // Rule 16: Cloud Flow references Connection Reference not packaged in the solution
  for (const mcr of parsed.missingConnectionRefs || []) {
    addFinding({
      ruleId: 'FLOW_UNMANAGED_CONNECTION_REF',
      title: `Cloud Flow "${mcr.flowName}" references unpackaged Connection Reference (${mcr.missingRef})`,
      severity: 'high',
      category: 'alm',
      componentId: mcr.flowId,
      summary: `Flow binds to connectionReferenceLogicalName "${mcr.missingRef}", which is missing from this solution's connectionreferences/ definitions and will cause missing-dependency import failures in Test/Prod.`,
      remediation: 'Add the Connection Reference component into the Power Platform solution and include it in deploymentSettings.json.',
      receipt: mcr.receipt,
    });
  }

  // Rule 27: Classic XAML Workflow or Legacy Dialog deprecation
  for (const cwf of parsed.classicWorkflows || []) {
    addFinding({
      ruleId: 'CLASSIC_WORKFLOW_OR_DIALOG_DEPRECATION',
      title: `Deprecated ${cwf.categoryLabel}: "${cwf.name}"`,
      severity: 'medium',
      category: 'deprecation',
      componentId: cwf.componentId,
      summary: `"${cwf.name}" uses the deprecated classic Dataverse workflow/dialog engine. Microsoft recommends migrating classic workflows and dialogs to Power Automate Cloud Flows, Low-Code Plugins, or Custom Pages.`,
      remediation: 'Rebuild async logic as a Power Automate Cloud Flow (with explicit filteringattributes) or synchronous logic as a C# / Low-Code Plugin.',
      receipt: cwf.receipt,
    });
  }

  // Rule 29: Disabled / Draft Automation packaged in solution
  const seenDisabled = new Set();
  for (const da of parsed.disabledAutomations || []) {
    const dk = `${da.kind}|${da.name.toLowerCase()}`;
    if (seenDisabled.has(dk)) continue;
    seenDisabled.add(dk);
    addFinding({
      ruleId: 'DISABLED_AUTOMATION_IN_SOLUTION',
      title: `Disabled / Draft ${da.kind} packaged in solution ("${da.name}")`,
      severity: 'medium',
      category: 'alm',
      componentId: da.componentId,
      summary: `${da.kind} "${da.name}" is packaged in state "${da.stateLabel}". Shipping turned-off or draft automation introduces dead code and unpredictable activation state in Managed Test/Prod environments.`,
      remediation: 'Either activate the automation before export or remove it from the release solution.',
      receipt: da.receipt,
    });
  }

  // Rule 20: Unmanaged Active Layer Override on Managed Component (msdyn_componentlayer)
  for (const ov of parsed.activeLayerOverrides || []) {
    addFinding({
      ruleId: 'UNMANAGED_ACTIVE_LAYER_OVERRIDE',
      title: `Unmanaged Active Layer override detected on ${ov.componentType} "${ov.componentName}"`,
      severity: 'critical',
      category: 'alm',
      componentId: ov.componentId,
      summary: `An unmanaged "Active" customization layer sits on top of managed ${ov.componentType} "${ov.componentName}". Future managed solution upgrades will be silently masked by this active layer until it is removed.`,
      remediation: 'Inspect Solution Layers in make.powerapps.com (or call Dataverse RemoveActiveCustomizations Web API) to remove the unmanaged Active layer and fold legitimate changes back into Dev.',
      receipt: ov.receipt,
    });
  }

  // Compiled Plugin Assembly (.dll) binary audit findings (from XrmToolBox C# CompiledAssemblyAuditor or zip-reader)
  const seenDllKeys = new Set();
  for (const df of parsed.compiledDllFindings || []) {
    const dedupeKey = `${df.ruleId}|${df.assembly}|${df.excerpt || ''}`;
    if (seenDllKeys.has(dedupeKey)) continue;
    seenDllKeys.add(dedupeKey);
    addFinding({
      ruleId: df.ruleId,
      title: df.title || `${df.ruleId} detected in compiled DLL (${df.assembly})`,
      severity: df.severity || 'high',
      category: df.category || 'alm',
      componentId: df.componentId || `file:${df.assembly}`,
      summary: df.summary || `Static binary inspection of compiled assembly "${df.assembly}" flagged ${df.ruleId}.`,
      remediation: df.remediation || 'Inspect plugin source code and remove the anti-pattern before deploying.',
      receipt: df.receipt,
    });
  }

  // Deterministic ordering: critical -> high -> medium, then file + line
  const sevRank = { critical: 0, high: 1, medium: 2 };
  findings.sort(
    (a, b) =>
      (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) ||
      a.receipt.file.localeCompare(b.receipt.file) ||
      a.receipt.line - b.receipt.line
  );

  const counts = {
    total: findings.length,
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
  };

  const penalty = findings.reduce((acc, f) => acc + (SEVERITY_WEIGHT[f.severity] || 5), 0);
  const almReadinessScore = Math.max(0, 100 - penalty);

  return {
    findings,
    summary: {
      ...counts,
      almReadinessScore,
      formula: 'max(0, 100 - (critical * 18 + high * 10 + medium * 5))',
      grade:
        almReadinessScore >= 85
          ? 'Ready'
          : almReadinessScore >= 60
            ? 'Needs Hardening'
            : 'Blocked for Prod ALM',
    },
  };
}
