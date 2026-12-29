/**
 * Context-aware Before / After Dynamics 365 & Power Platform code fix recipes
 * and grounded AI Refactor Prompts (zero external dependencies, runtime-agnostic).
 */

function getPluginReadFields(atlas, componentId) {
  const fields = new Set();
  for (const e of atlas?.edges || []) {
    if (e.from === componentId && e.to.startsWith('field:')) {
      fields.add(e.to.slice(6).split('.')[1]);
    }
  }
  return [...fields].sort();
}

export function buildFixRecipe(finding, atlas) {
  const excerpt = finding.receipt?.excerpt || '';
  const file = finding.receipt?.file || 'unknown';
  const line = finding.receipt?.line || 1;
  const comp = (atlas?.nodes || []).find((n) => n.id === finding.componentId);
  const readFields = getPluginReadFields(atlas, finding.componentId);

  let language = 'text';
  let before = excerpt;
  let after = finding.remediation;

  switch (finding.ruleId) {
    case 'COLUMNSET_ALL_COLUMNS': {
      language = 'csharp';
      const cols = readFields.length ? readFields.map((c) => `"${c}"`).join(', ') : '"creditlimit", "contoso_creditstatus"';
      after = `var entity = service.Retrieve("account", target.Id, new ColumnSet(${cols}));`;
      break;
    }
    case 'UNFILTERED_UPDATE_PLUGIN': {
      language = 'xml';
      const stepEdge = (atlas?.edges || []).find((e) => e.from === finding.componentId && e.relation === 'executes_code');
      const codeFields = stepEdge ? getPluginReadFields(atlas, stepEdge.to) : [];
      const attrList = codeFields.length ? codeFields.join(',') : 'creditlimit,contoso_creditstatus';
      before = '<FilteringAttributes></FilteringAttributes>';
      after = `<FilteringAttributes>${attrList}</FilteringAttributes>`;
      break;
    }
    case 'DEPRECATED_XRM_PAGE': {
      language = 'javascript';
      before = 'var discountAttr = Xrm.Page.getAttribute("discountpercentage");';
      after = 'var formContext = executionContext.getFormContext();\nvar discountAttr = formContext.getAttribute("discountpercentage");';
      break;
    }
    case 'HARDCODED_ENVIRONMENT_URL': {
      language = file.endsWith('.json') ? 'json' : file.endsWith('.cs') ? 'csharp' : 'javascript';
      if (file.endsWith('.json')) {
        after = '"uri": "@{parameters(\'contoso_ErpBaseUrl\')}/api/endpoint"';
      } else if (file.endsWith('.cs')) {
        after = '// Pass environment URL via Plugin Unsecure Configuration or Environment Variable query\nvar endpointUrl = _unsecureConfig.ErpBaseUrl;';
      } else {
        after = 'var clientUrl = Xrm.Utility.getGlobalContext().getClientUrl();';
      }
      break;
    }
    case 'HARDCODED_GUID': {
      language = file.endsWith('.cs') ? 'csharp' : 'javascript';
      after = file.endsWith('.cs')
        ? '// Resolve record via Alternate Key or Environment Variable instead of a literal GUID\nvar queueRef = new EntityReference("queue", "contoso_code", "FINANCE_ESCALATION");'
        : '// Check a semantic boolean/choice column or configuration row instead of a hardcoded record GUID\nvar isVip = formContext.getAttribute("contoso_isvip")?.getValue() === true;';
      break;
    }
    case 'HARDCODED_VALIDATION': {
      language = 'csharp';
      after = '// Replace magic integer literal with strongly-typed enum + Dataverse config table threshold\nif (discount.HasValue && discount.Value > policy.MaxAutoDiscount && approvalState?.Value != (int)ApprovalState.Approved)\n{\n    throw new InvalidPluginExecutionException(policy.ApprovalRequiredMessage);\n}';
      break;
    }
    case 'SYNC_HTTP_IN_PLUGIN': {
      language = 'csharp';
      after = '// Remove synchronous HttpClient; emit an Azure Service Bus / Dataverse Webhook event or trigger an async Cloud Flow\n// Option: register a ServiceEndpoint step (Mode = Asynchronous) on FilteringAttributes';
      break;
    }
    case 'RETRIEVEMULTIPLE_NO_TOPCOUNT': {
      language = 'csharp';
      after = 'var query = new QueryExpression("opportunity") {\n    ColumnSet = new ColumnSet("estimatedvalue"),\n    TopCount = 50\n};';
      break;
    }
    case 'UNFILTERED_DATAVERSE_FLOW_TRIGGER': {
      language = 'json';
      after = '"subscriptionRequest/filteringattributes": "discountpercentage,estimatedvalue"';
      break;
    }
    case 'FLOW_INFINITE_LOOP_RISK': {
      language = 'json';
      after = '"parameters": {\n  "subscriptionRequest/filteringattributes": "discountpercentage"\n},\n"conditions": [\n  "@not(equals(triggerOutputs()?[\'body/contoso_approvalstate\'], 100000001))"\n]';
      break;
    }
    case 'FLOW_UNMANAGED_CONNECTION_REF': {
      language = 'xml';
      after = '<!-- Package connectionreference.xml inside solution/connectionreferences/ and bind in deploymentSettings.json -->\n<connectionreference connectionreferencelogicalname="contoso_sharedcommondataserviceforapps_12ab3" />';
      break;
    }
    case 'POWER_PAGES_FETCHXML_NO_COUNT': {
      language = 'xml';
      before = '<fetch>';
      after = '<fetch count="50" distinct="true">';
      break;
    }
    case 'POWER_PAGES_LIQUID_UNESCAPED_OUTPUT': {
      language = 'html';
      after = "{{ request.params['account'] | escape }}";
      break;
    }
    case 'RIBBON_ORPHAN_WEBRESOURCE': {
      language = 'xml';
      after = '<!-- Add the missing WebResource to the solution or remove the orphaned CommandDefinition -->';
      break;
    }
    case 'CUSTOM_API_MISSING_PLUGIN_TYPE': {
      language = 'xml';
      after = '<plugintypeid>\n  <plugintypename>Contoso.Sales.Plugins.RecalculateCreditApiPlugin</plugintypename>\n</plugintypeid>';
      break;
    }
    case 'SECURITY_ROLE_GLOBAL_DELETE': {
      language = 'xml';
      after = '<!-- Reduce Delete privilege depth from Global to Basic (User) or Local (Business Unit) -->\n<RolePrivilege name="prvDeleteopportunity" level="Basic" />';
      break;
    }
    case 'MISSING_PUBLISHER_PREFIX': {
      language = 'xml';
      const prefix = atlas?.solution?.customizationPrefix || 'contoso';
      after = `<!-- Recreate schema component using publisher prefix "${prefix}_" before Dev -> Test promotion -->`;
      break;
    }
    case 'BUSINESS_RULE_JS_CONFLICT': {
      language = 'text';
      after = 'Consolidate client logic for this column into either the Business Rule OR the modern formContext JS handler (not both).';
      break;
    }
    case 'CROSS_SOLUTION_LAYER_COLLISION': {
      language = 'text';
      after = 'Assign single-solution ownership (Core Schema solution owns tables/columns; feature solutions include subcomponents with IncludeEntityMetadata=false).';
      break;
    }
    case 'UNMANAGED_ACTIVE_LAYER_OVERRIDE': {
      language = 'http';
      after = 'POST /api/data/v9.2/RemoveActiveCustomizations\n{\n  "SolutionComponentName": "Entity",\n  "ComponentId": "<component-guid>"\n}\n// Or open Solution Layers in make.powerapps.com -> "Remove active customizations"';
      break;
    }
    case 'POWER_FX_FORALL_PATCH_N_PLUS_ONE': {
      language = 'powerfx';
      after = '// Batch all writes in ONE Dataverse request instead of N+1 calls:\nPatch(\n    Accounts,\n    ForAll(\n        colUpdates As item,\n        { Account: item.Account, \'Credit Limit\': item.NewLimit }\n    )\n)';
      break;
    }
    case 'POWER_FX_HARDCODED_ENVIRONMENT_URL': {
      language = 'powerfx';
      after = '// Read target URL from a Dataverse Environment Variable:\nSet(\n    varAppBaseUrl,\n    LookUp(\'Environment Variable Values\', \'Environment Variable Definition\'.\'Schema Name\' = "contoso_AppBaseUrl").Value\n);\nLaunch(varAppBaseUrl & "/main.aspx")';
      break;
    }
    case 'POWER_FX_HARDCODED_GUID': {
      language = 'powerfx';
      after = '// Resolve reference record by stable logical code instead of a hardcoded GUID:\nSet(varDefaultConfig, LookUp(Configurations, \'Config Code\' = "DEFAULT_APPROVAL"))';
      break;
    }
    case 'UNSUPPORTED_DOM_MANIPULATION': {
      language = 'javascript';
      before = 'window.parent.document.getElementById("header_crmFormSelector").style.display = "none";';
      after = '// Use supported Client API or PCF control instead of internal DOM manipulation:\nvar formContext = executionContext.getFormContext();\nformContext.getControl("contoso_field")?.setVisible(false);';
      break;
    }
    case 'SYNC_XHR_IN_WEBRESOURCE': {
      language = 'javascript';
      before = 'var req = new XMLHttpRequest();\nreq.open("GET", url, false);\nreq.send();';
      after = '// Use async Xrm.WebApi with explicit $select instead of blocking the UI thread:\nconst account = await Xrm.WebApi.retrieveRecord("account", accountId, "?$select=creditlimit,name");';
      break;
    }
    case 'SYNC_PLUGIN_ON_RETRIEVE_MULTIPLE': {
      language = 'xml';
      after = '<!-- Avoid synchronous RetrieveMultiple plugins; enforce row visibility with Security Roles, Column Security Profiles, or a filtered View / Virtual Table. -->';
      break;
    }
    case 'CLASSIC_WORKFLOW_OR_DIALOG_DEPRECATION': {
      language = 'text';
      after = 'Migrate Classic Workflow/Dialog -> Power Automate Cloud Flow (async, with explicit filteringattributes) or C# / Low-Code Plugin (if transactional synchronous execution is required).';
      break;
    }
    case 'PLUGIN_STEP_MISSING_ASYNC_AUTO_DELETE': {
      language = 'xml';
      before = '<AsyncAutoDelete>0</AsyncAutoDelete>';
      after = '<AsyncAutoDelete>1</AsyncAutoDelete>';
      break;
    }
    case 'DISABLED_AUTOMATION_IN_SOLUTION': {
      language = 'text';
      after = 'Turn on and validate the Cloud Flow / Plugin Step / Business Rule before exporting, or remove unused draft automations from the release solution.';
      break;
    }
    default:
      break;
  }

  const aiRefactorPrompt = [
    `Refactor the Dynamics 365 / Dataverse finding [${finding.severity.toUpperCase()}] ${finding.ruleId} in solution "${atlas?.solution?.uniqueName || 'Solution'}".`,
    `Exact receipt: ${file}:${line}`,
    `Component: ${comp ? `${comp.displayName} (${comp.urn})` : finding.componentId}`,
    `Current code/XML: ${excerpt}`,
    `Problem: ${finding.summary}`,
    `Target remediation: ${finding.remediation}`,
    `Suggested patch pattern:\n${after}`,
    `Constraints: preserve existing Dataverse schema names and verify blast radius before editing.`,
  ].join('\n');

  return {
    findingId: finding.id,
    ruleId: finding.ruleId,
    severity: finding.severity,
    componentId: finding.componentId,
    receipt: finding.receipt,
    language,
    before,
    after,
    aiRefactorPrompt,
  };
}
