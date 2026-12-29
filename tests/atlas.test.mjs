import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { buildSolutionAtlas, writeSolutionAtlas } from '../src/parser/build-graph.mjs';
import { buildSolutionAtlasFromFiles } from '../src/parser/build-graph-core.mjs';
import { extractZipTextFiles } from '../src/parser/zip-reader.mjs';
import { diffAtlases } from '../src/parser/diff-atlas.mjs';
import { mergeSolutionAtlases } from '../src/parser/merge-atlases.mjs';
import { buildFixRecipe } from '../src/parser/fix-recipes.mjs';
import { exportAuditCsv, exportAuditMarkdown, exportAuditSarif } from '../src/parser/report-export.mjs';
import { exportExecutiveHtmlReport } from '../src/parser/html-report.mjs';
import {
  computeHealthScore,
  detectCircularDependencies,
  formatSolutionSplitMarkdown,
  formatWhatIfMarkdown,
  recommendSolutionSplit,
  simulateWhatIfChange,
} from '../src/parser/architecture-advisor.mjs';
import { postAdoPrComment } from '../integrations/azure-devops/post-ado-pr-comment.mjs';
import { applyPolicyConfig } from '../src/parser/policy-engine.mjs';
import { parseSolutionDirectory } from '../src/parser/parse-solution.mjs';
import { fetchLiveDataverseSolution } from '../src/live/fetch-dataverse.mjs';
import { formatPrCommentMarkdown } from '../scripts/pr-comment.mjs';
import { createAtlasEngine } from '../src/engine.mjs';
import { startStdioServer } from '../src/mcp-server.mjs';
import { createHttpServer } from '../src/mcp-http.mjs';
import worker from '../worker/mcp-worker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SAMPLE_DIR = path.join(ROOT, 'sample-solution');

test('builds deterministic atlas with SHA-256 manifest and complete receipts', () => {
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-atlas-1-'));
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-atlas-2-'));

  const r1 = writeSolutionAtlas(SAMPLE_DIR, tmp1);
  const r2 = writeSolutionAtlas(SAMPLE_DIR, tmp2);

  assert.equal(r1.manifest.atlas.sha256, r2.manifest.atlas.sha256, 'Atlas build must be deterministic');

  const rawBytes = fs.readFileSync(r1.atlasPath);
  const computed = crypto.createHash('sha256').update(rawBytes).digest('hex');
  assert.equal(computed, r1.manifest.atlas.sha256);

  assert.equal(r1.atlas.solution.uniqueName, 'ContosoSalesGovernance');
  assert.ok(r1.atlas.stats.typeCounts.table >= 3);
  assert.equal(r1.atlas.stats.typeCounts.plugin_step, 3);
  assert.equal(r1.atlas.stats.typeCounts.plugin_code, 4);
  assert.equal(r1.atlas.stats.typeCounts.cloud_flow, 2);
  assert.equal(r1.atlas.stats.typeCounts.bpf, 1);
  assert.equal(r1.atlas.stats.typeCounts.custom_api, 2);
  assert.equal(r1.atlas.stats.typeCounts.ribbon_command, 2);
  assert.equal(r1.atlas.stats.typeCounts.pcf_control, 1);
  assert.equal(r1.atlas.stats.typeCounts.business_rule, 1);
  assert.equal(r1.atlas.stats.typeCounts.app_module, 1);
  assert.equal(r1.atlas.stats.typeCounts.power_page, 1);
  assert.equal(r1.atlas.stats.typeCounts.connection_reference, 1);
  assert.equal(r1.atlas.stats.typeCounts.service_endpoint, 1);
  assert.equal(r1.atlas.stats.typeCounts.web_resource, 2);
  assert.equal(r1.atlas.stats.typeCounts.env_var, 1);
  assert.equal(r1.atlas.stats.typeCounts.security_role, 1);

  for (const edge of r1.atlas.edges) {
    assert.ok(edge.receipt.file.length > 0, `Missing receipt file on edge ${edge.id}`);
    assert.ok(Number.isInteger(edge.receipt.line) && edge.receipt.line >= 1);
    assert.ok(edge.receipt.excerpt.length > 0);
    assert.ok(['declared', 'static_ref'].includes(edge.evidenceType));
  }

  fs.rmSync(tmp1, { recursive: true, force: true });
  fs.rmSync(tmp2, { recursive: true, force: true });
});

test('detects all 8 Dynamics 365 ALM and anti-pattern rules without false positives on clean files', () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const rulesFound = new Set(atlas.risks.map((r) => r.ruleId));

  const expectedRules = [
    'UNFILTERED_UPDATE_PLUGIN',
    'COLUMNSET_ALL_COLUMNS',
    'SYNC_HTTP_IN_PLUGIN',
    'HARDCODED_VALIDATION',
    'HARDCODED_GUID',
    'HARDCODED_ENVIRONMENT_URL',
    'UNFILTERED_DATAVERSE_FLOW_TRIGGER',
    'DEPRECATED_XRM_PAGE',
    'RIBBON_ORPHAN_WEBRESOURCE',
    'CUSTOM_API_MISSING_PLUGIN_TYPE',
    'FLOW_INFINITE_LOOP_RISK',
    'RETRIEVEMULTIPLE_NO_TOPCOUNT',
    'SECURITY_ROLE_GLOBAL_DELETE',
    'MISSING_PUBLISHER_PREFIX',
    'BUSINESS_RULE_JS_CONFLICT',
    'FLOW_UNMANAGED_CONNECTION_REF',
    'POWER_PAGES_FETCHXML_NO_COUNT',
    'POWER_PAGES_LIQUID_UNESCAPED_OUTPUT',
  ];

  for (const rule of expectedRules) {
    assert.ok(rulesFound.has(rule), `Expected rule ${rule} to trigger on sample-solution`);
  }

  // Ensure comment lines do not trigger DEPRECATED_XRM_PAGE
  const xrmRisk = atlas.risks.find((r) => r.ruleId === 'DEPRECATED_XRM_PAGE');
  assert.ok(xrmRisk);
  assert.ok(!xrmRisk.receipt.excerpt.startsWith('//'), 'Xrm.Page receipt must cite executable code, not a comment');
  assert.ok(xrmRisk.title.includes('(4 occurrences)'), 'Should count only real code occurrences of Xrm.Page');

  // Clean components should have zero risk findings
  const cleanFlowRisks = atlas.risks.filter((r) => r.componentId === 'cloud_flow:accountcreditsyncflow');
  const cleanJsRisks = atlas.risks.filter((r) => r.componentId === 'web_resource:contoso_approval_ribbon.js');
  const cleanPluginRisks = atlas.risks.filter((r) => r.componentId === 'plugin_code:contoso.sales.plugins.approvaldecisionhandler');
  assert.equal(cleanFlowRisks.length, 0, 'AccountCreditSyncFlow should be clean');
  assert.equal(cleanJsRisks.length, 0, 'contoso_approval_ribbon.js should be clean');
  assert.equal(cleanPluginRisks.length, 0, 'ApprovalDecisionHandler should be clean');
});

test('traces field usage and blast radius accurately across plugins, flows, and web resources', () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const engine = createAtlasEngine(atlas);

  const trace = engine.callTool('trace_field_usage', { field: 'opportunity.discountpercentage' });
  assert.equal(trace.found, true);
  const usages = trace.traces[0].usages;
  const types = new Set(usages.map((u) => u.componentType));
  assert.ok(types.has('plugin_step'), 'Should detect filtering attribute on plugin step');
  assert.ok(types.has('plugin_code'), 'Should detect C# plugin GetAttributeValue');
  assert.ok(types.has('cloud_flow'), 'Should detect Power Automate expression reference');
  assert.ok(types.has('bpf'), 'Should detect Business Process Flow stage field');
  assert.ok(types.has('pcf_control'), 'Should detect PCF bound column');
  assert.ok(types.has('business_rule'), 'Should detect Business Rule target column');
  assert.ok(types.has('power_page'), 'Should detect Power Pages FetchXML column');
  assert.ok(types.has('web_resource'), 'Should detect form JS getAttribute');

  const blast = engine.callTool('analyze_blast_radius', {
    component: 'field:opportunity.discountpercentage',
    maxDepth: 2,
  });
  assert.equal(blast.found, true);
  assert.ok(blast.impactedCount >= 7);
  // Should not spill into unrelated columns via contains_field
  assert.ok(
    !blast.impactedNodes.some((n) => n.id === 'field:account.new_legacyflag'),
    'Field blast radius should not spill into unrelated columns'
  );

  // Honest scope refusal on missing component
  const missing = engine.callTool('get_component_dossier', { component: 'table:nonexistent_xyz' });
  assert.equal(missing.found, false);
});

test('serves MCP JSON-RPC 2.0 over stdio cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-mcp-stdio-'));
  const { atlasPath } = writeSolutionAtlas(SAMPLE_DIR, tmp);

  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  output.on('data', (chunk) => {
    for (const line of chunk.toString('utf8').split('\n')) {
      if (line.trim()) lines.push(JSON.parse(line));
    }
  });

  const rl = startStdioServer({ input, output, atlasPath });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) + '\n');
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  input.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'check_alm_readiness', arguments: {} },
    }) + '\n'
  );
  input.end();

  await new Promise((resolve) => rl.once('close', resolve));

  assert.equal(lines.length, 3);
  assert.equal(lines[0].result.protocolVersion, '2024-11-05');
  assert.equal(lines[1].result.tools.length, 11);
  assert.ok(lines[1].result.tools.every((t) => t.annotations?.readOnlyHint === true));
  const almResult = JSON.parse(lines[2].result.content[0].text);
  assert.equal(almResult.solution, 'ContosoSalesGovernance');
  assert.ok(almResult.blockerCount >= 4);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('serves HTTP MCP (/mcp, /healthz) and Web Explorer assets cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-mcp-http-'));
  const { atlasPath } = writeSolutionAtlas(SAMPLE_DIR, tmp);

  const server = createHttpServer({ atlasPath, serveWeb: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/healthz`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.solution, 'ContosoSalesGovernance');

    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(html.includes('Dataverse Solution Atlas'));

    const atlasRes = await fetch(`${base}/data/atlas.json`).then((r) => r.json());
    assert.equal(atlasRes.solution.uniqueName, 'ContosoSalesGovernance');

    const mcpReply = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'export_mermaid_diagram', arguments: { focusComponent: 'table:opportunity' } },
      }),
    }).then((r) => r.json());

    const mermaidPayload = JSON.parse(mcpReply.result.content[0].text);
    assert.ok(mermaidPayload.mermaid.startsWith('flowchart LR'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('diffs two atlas snapshots accurately for ALM PR gates', () => {
  const base = buildSolutionAtlas(SAMPLE_DIR);
  const target = structuredClone(base);
  target.solution.version = '1.5.0.0';
  target.solution.managed = true;
  // Simulate resolving the first critical risk and adding a new Env Var
  const resolved = target.risks.shift();
  target.stats.riskSummary.almReadinessScore = 25;
  target.nodes.push({
    id: 'env_var:contoso_discountthreshold',
    urn: 'dataverse:env_var/contoso_discountthreshold',
    type: 'env_var',
    name: 'contoso_DiscountThreshold',
    displayName: 'Discount Threshold',
    layer: 'config',
    metrics: { inDegree: 0, outDegree: 0, riskCount: 0, directImpactCount: 0 },
  });

  const diff = diffAtlases(base, target);
  assert.equal(diff.managedTransition, 'unmanaged_to_managed');
  assert.equal(diff.counts.addedNodes, 1);
  assert.equal(diff.counts.resolvedRisks, 1);
  assert.equal(diff.resolvedRisks[0].ruleId, resolved.ruleId);
  assert.equal(diff.almScoreDelta, 25);
});

test('Cloudflare Worker remote MCP handles healthz, CORS, initialize, tools/list, and tools/call', async () => {
  const optRes = await worker.fetch(new Request('https://example.workers.dev/mcp', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

  const healthRes = await worker.fetch(new Request('https://example.workers.dev/healthz'));
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.solution, 'ContosoSalesGovernance');

  const mcpRes = await worker.fetch(
    new Request('https://example.workers.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'search_components', arguments: { type: 'custom_api' } },
      }),
    })
  );
  assert.equal(mcpRes.status, 200);
  const mcpJson = await mcpRes.json();
  const payload = JSON.parse(mcpJson.result.content[0].text);
  assert.equal(payload.count, 2);
});

function createTestZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, text] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(text, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, compBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

test('zero-dependency browser ZIP reader parses deflated Solution.zip and formats PR Markdown', async () => {
  const zipBuf = createTestZip([
    ['Other/Solution.xml', fs.readFileSync(path.join(SAMPLE_DIR, 'Other/Solution.xml'), 'utf8')],
    ['Entities/account/Entity.xml', fs.readFileSync(path.join(SAMPLE_DIR, 'Entities/account/Entity.xml'), 'utf8')],
    ['Roles/ContosoSalesApprover.xml', fs.readFileSync(path.join(SAMPLE_DIR, 'Roles/ContosoSalesApprover.xml'), 'utf8')],
  ]);
  const extracted = await extractZipTextFiles(zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.byteLength));
  const atlas = buildSolutionAtlasFromFiles(extracted, 'TestZip');

  assert.equal(atlas.solution.uniqueName, 'ContosoSalesGovernance');
  assert.ok(atlas.nodes.some((n) => n.id === 'table:account'));
  assert.ok(atlas.risks.some((r) => r.ruleId === 'MISSING_PUBLISHER_PREFIX'));

  const diff = diffAtlases(atlas, atlas);
  const md = formatPrCommentMarkdown(diff);
  assert.ok(md.includes('Dataverse Solution Atlas'));
  assert.ok(md.includes('ALM Readiness Score'));

  // Test CSV and Executive CAB Markdown exports
  const fullAtlas = buildSolutionAtlas(SAMPLE_DIR);
  const csv = exportAuditCsv(fullAtlas);
  assert.ok(csv.startsWith('Severity,RuleId,Category,'));
  assert.ok(csv.includes('POWER_PAGES_LIQUID_UNESCAPED_OUTPUT'));
  const cabMd = exportAuditMarkdown(fullAtlas);
  assert.ok(cabMd.includes('Executive ALM Audit & CAB Sign-Off Report'));
  assert.ok(cabMd.includes('FLOW_UNMANAGED_CONNECTION_REF'));
});

test('parses raw make.powerapps.com monolithic customizations.xml ZIP export directly', async () => {
  const monolithXml = `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml>
  <Entities>
    <Entity>
      <Name LocalizedName="Case">incident</Name>
      <EntityInfo><entity Name="incident"><attributes>
        <attribute PhysicalName="title"><Type>nvarchar</Type><LogicalName>title</LogicalName></attribute>
      </attributes></entity></EntityInfo>
    </Entity>
  </Entities>
  <SdkMessageProcessingSteps>
    <SdkMessageProcessingStep Name="CaseUpdatePlugin: Update of incident">
      <PluginTypeName>Contoso.CaseUpdatePlugin</PluginTypeName>
      <PrimaryEntity>incident</PrimaryEntity>
      <SdkMessageName>Update</SdkMessageName>
      <Stage>40</Stage>
      <Mode>0</Mode>
      <FilteringAttributes></FilteringAttributes>
    </SdkMessageProcessingStep>
  </SdkMessageProcessingSteps>
  <Roles>
    <Role name="Case Manager"><RolePrivileges><RolePrivilege name="prvDeleteincident" level="Global" /></RolePrivileges></Role>
  </Roles>
  <connectionreferences>
    <connectionreference connectionreferencelogicalname="contoso_dataverse_ref">
      <connectionreferencedisplayname>Dataverse Ref</connectionreferencedisplayname>
    </connectionreference>
  </connectionreferences>
</ImportExportXml>`;

  const zipBuf = createTestZip([
    ['solution.xml', fs.readFileSync(path.join(SAMPLE_DIR, 'Other/Solution.xml'), 'utf8')],
    ['customizations.xml', monolithXml],
  ]);
  const extracted = await extractZipTextFiles(zipBuf.buffer.slice(zipBuf.byteOffset, zipBuf.byteOffset + zipBuf.byteLength));
  const atlas = buildSolutionAtlasFromFiles(extracted, 'MakerPortalExport');

  assert.ok(atlas.nodes.some((n) => n.id === 'table:incident'));
  assert.ok(atlas.nodes.some((n) => n.type === 'plugin_step'));
  assert.ok(atlas.nodes.some((n) => n.type === 'security_role'));
  assert.ok(atlas.nodes.some((n) => n.type === 'connection_reference'));
  assert.ok(atlas.risks.some((r) => r.ruleId === 'UNFILTERED_UPDATE_PLUGIN'));
  assert.ok(atlas.risks.some((r) => r.ruleId === 'SECURITY_ROLE_GLOBAL_DELETE'));
});

test('exports valid OASIS SARIF 2.1.0 and builds context-aware Before/After Fix Recipes via MCP', () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const sarif = JSON.parse(exportAuditSarif(atlas));
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].tool.driver.name, 'Dataverse Solution Atlas');
  assert.equal(sarif.runs[0].results.length, atlas.risks.length);
  assert.ok(sarif.runs[0].tool.driver.rules.length >= 15);
  assert.ok(sarif.runs[0].results.every((res) => res.locations[0].physicalLocation.region.startLine >= 1));

  const engine = createAtlasEngine(atlas);
  const fixRes = engine.callTool('get_fix_recipe', { ruleId: 'COLUMNSET_ALL_COLUMNS' });
  assert.equal(fixRes.count, 1);
  assert.equal(fixRes.recipes[0].language, 'csharp');
  assert.ok(fixRes.recipes[0].after.includes('new ColumnSet('));
  assert.ok(fixRes.recipes[0].aiRefactorPrompt.includes('Plugins/AccountSyncPlugin.cs:'));

  const directRecipe = buildFixRecipe(atlas.risks[0], atlas);
  assert.ok(directRecipe.aiRefactorPrompt.length > 50);
});

test('merges multiple Dynamics 365 solutions and flags cross-solution managed layer collisions', () => {
  const sales = buildSolutionAtlas(SAMPLE_DIR);
  const service = buildSolutionAtlas(path.join(ROOT, 'sample-solution-service'));
  const portfolio = mergeSolutionAtlases([sales, service]);

  assert.equal(portfolio.portfolio.solutionCount, 2);
  assert.ok(portfolio.portfolio.collisionCount >= 2, 'Should detect overlapping account + contoso_opportunity_form.js');
  const jsCollision = portfolio.portfolio.collisions.find((c) => c.componentId === 'web_resource:contoso_opportunity_form.js');
  assert.ok(jsCollision, 'Should flag high-risk WebResource layer collision');
  assert.equal(jsCollision.severity, 'high');
  assert.ok(portfolio.risks.some((r) => r.ruleId === 'CROSS_SOLUTION_LAYER_COLLISION'));
});

test('applies custom team policy rules, severity overrides, and expiring suppressions', () => {
  const parsed = parseSolutionDirectory(SAMPLE_DIR);
  const baseAtlas = buildSolutionAtlas(SAMPLE_DIR);
  const configured = applyPolicyConfig(
    baseAtlas,
    parsed.rawSources,
    {
      severityOverrides: {
        MISSING_PUBLISHER_PREFIX: 'critical',
        SECURITY_ROLE_GLOBAL_DELETE: 'off',
      },
      suppressions: [
        {
          ruleId: 'DEPRECATED_XRM_PAGE',
          file: 'WebResources/contoso_opportunity_form.js',
          reason: 'Scheduled Unified Interface migration',
          expires: '2027-06-30',
        },
        {
          ruleId: 'COLUMNSET_ALL_COLUMNS',
          file: 'Plugins/AccountSyncPlugin.cs',
          reason: 'Old legacy waiver',
          expires: '2025-01-01',
        },
      ],
      customRules: [
        {
          id: 'ORG_CUSTOM_VIP_CHECK',
          title: 'Hardcoded VIP variable naming pattern',
          severity: 'high',
          category: 'maintainability',
          appliesTo: ['web_resource'],
          pattern: 'VIP_ACCOUNT_ID',
          remediation: 'Move VIP flag to Dataverse metadata.',
        },
      ],
    },
    new Date('2026-12-28T00:00:00Z')
  );

  assert.equal(configured.policyApplied.suppressedCount, 1);
  assert.equal(configured.policyApplied.expiredSuppressionCount, 1);
  assert.ok(!configured.risks.some((r) => r.ruleId === 'DEPRECATED_XRM_PAGE'), 'Active suppression should move finding to suppressedRisks');
  assert.ok(!configured.risks.some((r) => r.ruleId === 'SECURITY_ROLE_GLOBAL_DELETE'), 'Off override should remove rule');
  assert.equal(configured.risks.find((r) => r.ruleId === 'MISSING_PUBLISHER_PREFIX')?.severity, 'critical');
  assert.ok(configured.risks.some((r) => r.ruleId === 'SUPPRESSION_EXPIRED'), 'Expired suppression must trigger warning');
  assert.ok(configured.risks.some((r) => r.ruleId === 'ORG_CUSTOM_VIP_CHECK'), 'Custom regex rule should trigger');
});

test('fetchLiveDataverseSolution pulls read-only Web API v9.2 metadata into a full atlas', async () => {
  const mockServer = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer test-token-123');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const url = req.url || '';
    if (url.includes('/solutions?')) {
      res.end(
        JSON.stringify({
          value: [
            {
              solutionid: '11111111-1111-1111-1111-111111111111',
              uniquename: 'LiveContosoCore',
              friendlyname: 'Live Contoso Core',
              version: '2.1.0.0',
              ismanaged: true,
              publisherid: { uniquename: 'contoso', customizationprefix: 'contoso' },
            },
          ],
        })
      );
      return;
    }
    if (url.includes('/EntityDefinitions?')) {
      res.end(
        JSON.stringify({
          value: [
            {
              LogicalName: 'account',
              DisplayName: { UserLocalizedLabel: { Label: 'Account' } },
              Attributes: [
                { LogicalName: 'creditlimit', AttributeType: 'Money', DisplayName: { UserLocalizedLabel: { Label: 'Credit Limit' } } },
              ],
            },
          ],
        })
      );
      return;
    }
    if (url.includes('/sdkmessageprocessingsteps?')) {
      res.end(
        JSON.stringify({
          value: [
            {
              name: 'LivePlugin: Update of account',
              stage: 40,
              mode: 0,
              filteringattributes: '',
              sdkmessageid: { name: 'Update' },
              plugintypeid: { typename: 'Contoso.LiveAccountPlugin' },
              sdkmessagefilterid: { primaryobjecttypecode: 'account' },
            },
          ],
        })
      );
      return;
    }
    if (url.includes('/webresourceset?')) {
      const js = Buffer.from('function onLoad(){ Xrm.Page.getAttribute("creditlimit"); }', 'utf8').toString('base64');
      res.end(JSON.stringify({ value: [{ name: 'contoso_live.js', webresourcetype: 3, content: js }] }));
      return;
    }
    res.end(JSON.stringify({ value: [] }));
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const { port } = mockServer.address();
  try {
    const atlas = await fetchLiveDataverseSolution({
      envUrl: `http://127.0.0.1:${port}`,
      solutionName: 'LiveContosoCore',
      token: 'test-token-123',
    });
    assert.equal(atlas.solution.uniqueName, 'LiveContosoCore');
    assert.equal(atlas.solution.managed, true);
    assert.equal(atlas.liveSource.mode, 'dataverse-web-api-v9.2-readonly');
    assert.ok(atlas.nodes.some((n) => n.id === 'table:account'));
    assert.ok(atlas.nodes.some((n) => n.id === 'web_resource:contoso_live.js'));
    assert.ok(atlas.risks.some((r) => r.ruleId === 'UNFILTERED_UPDATE_PLUGIN'));
    assert.ok(atlas.risks.some((r) => r.ruleId === 'DEPRECATED_XRM_PAGE'));
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('verifies Microsoft CoE Managed vs Unmanaged ZIP parity, BOM stripping, Formulas/*.xaml, ClientActivities Business Rules, and CanvasApp/AppModule extraction', async () => {
  const makeSolutionXml = (managed) =>
    `\uFEFF<?xml version="1.0" encoding="utf-8"?><ImportExportXml><SolutionManifest><UniqueName>MsCoEBenchmark</UniqueName><Version>3.1.0.0</Version><Managed>${managed}</Managed><Publisher><UniqueName>powercat</UniqueName><CustomizationPrefix>cat</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`;

  const custXml = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml>
  <Entities>
    <Entity>
      <Name LocalizedName="Backlog Item">cat_backlogitem</Name>
      <EntityInfo><entity Name="cat_backlogitem"><attributes>
        <attribute PhysicalName="cat_complexityscore"><Type>decimal</Type><LogicalName>cat_complexityscore</LogicalName></attribute>
      </attributes></entity></EntityInfo>
    </Entity>
  </Entities>
  <AppModules>
    <AppModule>
      <UniqueName>cat_DeploymentProfiles</UniqueName>
      <LocalizedNames><LocalizedName description="Deployment Profiles" languagecode="1033" /></LocalizedNames>
      <AppModuleComponents><AppModuleComponent type="1" schemaName="cat_backlogitem" /></AppModuleComponents>
    </AppModule>
  </AppModules>
  <CanvasApps>
    <CanvasApp><Name>cat_azuredevopsprojects_80ae5</Name><DisplayName>Azure DevOps Projects</DisplayName></CanvasApp>
  </CanvasApps>
</ImportExportXml>`;

  const clientActivitiesXaml = `<Activity xmlns="http://schemas.microsoft.com/netfx/2009/xaml/activities" xmlns:mcwc="clr-namespace:Microsoft.Crm.Workflow.ClientActivities;assembly=Microsoft.Crm.Workflow"></Activity>`;
  const formulaXaml = `<Activity xmlns="http://schemas.microsoft.com/netfx/2009/xaml/activities"></Activity>`;

  const unmanagedZip = createTestZip([
    ['solution.xml', makeSolutionXml(0)],
    ['customizations.xml', custXml],
    ['Formulas/cat_backlogitem-cat_complexityscore.xaml', formulaXaml],
    ['Workflows/SetBypassPrep-4B4239E1.xaml', clientActivitiesXaml],
  ]);
  const managedZip = createTestZip([
    ['solution.xml', makeSolutionXml(1)],
    ['customizations.xml', custXml],
    ['Formulas/cat_backlogitem-cat_complexityscore.xaml', formulaXaml],
    ['Workflows/SetBypassPrep-4B4239E1.xaml', clientActivitiesXaml],
  ]);

  const uFiles = await extractZipTextFiles(unmanagedZip.buffer.slice(unmanagedZip.byteOffset, unmanagedZip.byteOffset + unmanagedZip.byteLength));
  const mFiles = await extractZipTextFiles(managedZip.buffer.slice(managedZip.byteOffset, managedZip.byteOffset + managedZip.byteLength));

  const uAtlas = buildSolutionAtlasFromFiles(uFiles, 'Unmanaged');
  const mAtlas = buildSolutionAtlasFromFiles(mFiles, 'Managed');

  assert.equal(uAtlas.solution.managed, false);
  assert.equal(mAtlas.solution.managed, true);
  assert.equal(uAtlas.stats.typeCounts.bpf || 0, 0, 'Formulas/*.xaml must NOT be misclassified as BPF');
  assert.equal(uAtlas.stats.typeCounts.business_rule, 1, 'Microsoft.Crm.Workflow.ClientActivities XAML must classify as business_rule');
  assert.equal(uAtlas.stats.typeCounts.app_module, 1, 'Must extract AppModule inside monolithic customizations.xml');
  assert.equal(uAtlas.stats.typeCounts.canvas_app, 1, 'Must extract CanvasApp inside monolithic customizations.xml');

  const scoreField = uAtlas.nodes.find((n) => n.id === 'field:cat_backlogitem.cat_complexityscore');
  assert.equal(scoreField?.metadata?.hasCalculatedFormula, true, 'Formula XAML should annotate target calculated column');

  const promoteDiff = diffAtlases(uAtlas, mAtlas);
  assert.equal(promoteDiff.managedTransition, 'unmanaged_to_managed');
  assert.equal(promoteDiff.counts.addedNodes, 0);
  assert.equal(promoteDiff.counts.removedNodes, 0);

  const regressDiff = diffAtlases(mAtlas, uAtlas);
  assert.equal(regressDiff.managedTransition, 'managed_to_unmanaged_warning');
});

test('negative & edge-case resilience: corrupt ZIP, empty folder, malformed JSON flow, and circular lookups', async () => {
  await assert.rejects(
    () => extractZipTextFiles(new TextEncoder().encode('not-a-zip-file').buffer),
    /Invalid ZIP archive/
  );

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-empty-'));
  try {
    const emptyAtlas = buildSolutionAtlas(emptyDir);
    assert.equal(emptyAtlas.stats.nodeCount, 0);
    assert.equal(emptyAtlas.stats.riskSummary.almReadinessScore, 100);
    assert.equal(emptyAtlas.stats.riskSummary.grade, 'Ready');
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }

  // Malformed JSON flow + circular A <-> B lookup must not crash or infinite-loop
  const trickyMap = new Map([
    ['Workflows/BrokenFlow.json', '{ invalid json'],
    [
      'Entities/a/Entity.xml',
      '<Entity><Name>table_a</Name><EntityInfo><entity Name="table_a"><attributes><attribute PhysicalName="ref_b"><Type>lookup</Type><LogicalName>ref_b</LogicalName><ReferencedEntityName>table_b</ReferencedEntityName></attribute></attributes></entity></EntityInfo></Entity>',
    ],
    [
      'Entities/b/Entity.xml',
      '<Entity><Name>table_b</Name><EntityInfo><entity Name="table_b"><attributes><attribute PhysicalName="ref_a"><Type>lookup</Type><LogicalName>ref_a</LogicalName><ReferencedEntityName>table_a</ReferencedEntityName></attribute></attributes></entity></EntityInfo></Entity>',
    ],
  ]);
  const circularAtlas = buildSolutionAtlasFromFiles(trickyMap, 'CircularTest');
  const engine = createAtlasEngine(circularAtlas);
  const blast = engine.callTool('analyze_blast_radius', { component: 'table:table_a', maxDepth: 4 });
  assert.equal(blast.found, true);
  assert.ok(blast.impactedNodes.some((n) => n.id === 'table:table_b'));
});

test('end-to-end CLI matrix exercises build, portfolio build, audit exit code, report md/csv/sarif, fix, diff, impact, and mermaid', () => {
  const cli = path.join(ROOT, 'src/cli.mjs');
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-cli-'));
  const tmpPort = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-cli-port-'));
  try {
    const buildOut = execFileSync(process.execPath, [cli, 'build', '--source', SAMPLE_DIR, '--out', tmpOut], { encoding: 'utf8' });
    assert.match(buildOut, /ContosoSalesGovernance/);

    const atlasPath = path.join(tmpOut, 'atlas.json');
    const portOut = execFileSync(
      process.execPath,
      [cli, 'build', '--source', `${SAMPLE_DIR},${path.join(ROOT, 'sample-solution-service')}`, '--out', tmpPort],
      { encoding: 'utf8' }
    );
    assert.match(portOut, /Portfolio: 2 solutions/);

    // Audit with --fail-on critical must exit with code 2
    let auditExit = 0;
    try {
      execFileSync(process.execPath, [cli, 'audit', '--atlas', atlasPath, '--fail-on', 'critical'], { stdio: 'pipe' });
    } catch (err) {
      auditExit = err.status;
    }
    assert.equal(auditExit, 2, 'audit --fail-on critical should return exit code 2 when critical risks exist');

    const mdReport = execFileSync(process.execPath, [cli, 'report', '--atlas', atlasPath, '--format', 'md'], { encoding: 'utf8' });
    assert.match(mdReport, /Executive ALM Audit/);

    const csvReport = execFileSync(process.execPath, [cli, 'report', '--atlas', atlasPath, '--format', 'csv'], { encoding: 'utf8' });
    assert.match(csvReport, /^Severity,RuleId,Category,/);

    const sarifReport = JSON.parse(execFileSync(process.execPath, [cli, 'report', '--atlas', atlasPath, '--format', 'sarif'], { encoding: 'utf8' }));
    assert.equal(sarifReport.version, '2.1.0');

    const fixOut = JSON.parse(execFileSync(process.execPath, [cli, 'fix', '--atlas', atlasPath, '--rule', 'COLUMNSET_ALL_COLUMNS'], { encoding: 'utf8' }));
    assert.equal(fixOut.count, 1);

    const impactOut = JSON.parse(execFileSync(process.execPath, [cli, 'impact', '--atlas', atlasPath, '--component', 'table:opportunity'], { encoding: 'utf8' }));
    assert.equal(impactOut.found, true);

    const mermaidOut = execFileSync(process.execPath, [cli, 'mermaid', '--atlas', atlasPath, '--component', 'table:opportunity'], { encoding: 'utf8' });
    assert.match(mermaidOut, /^flowchart LR/);

    const diffOut = JSON.parse(
      execFileSync(process.execPath, [cli, 'diff', '--base', atlasPath, '--target', path.join(tmpPort, 'atlas.json')], { encoding: 'utf8' })
    );
    assert.ok(diffOut.counts.newRisks >= 1);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
    fs.rmSync(tmpPort, { recursive: true, force: true });
  }
});

test('MCP Worker and HTTP guardrails reject malformed JSON, unknown methods, unknown tools, and oversized payloads', async () => {
  const getMcp = await worker.fetch(new Request('https://example.workers.dev/mcp', { method: 'GET' }));
  assert.equal(getMcp.status, 405);

  const badJson = await worker.fetch(new Request('https://example.workers.dev/mcp', { method: 'POST', body: '{bad' }));
  assert.equal(badJson.status, 400);

  const tooBig = await worker.fetch(
    new Request('https://example.workers.dev/mcp', { method: 'POST', body: 'x'.repeat(140 * 1024) })
  );
  assert.equal(tooBig.status, 413);

  const unknownMethod = await worker.fetch(
    new Request('https://example.workers.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'does/not/exist' }),
    })
  );
  const umJson = await unknownMethod.json();
  assert.equal(umJson.error.code, -32601);

  const unknownTool = await worker.fetch(
    new Request('https://example.workers.dev/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fake_tool', arguments: {} } }),
    })
  );
  const utJson = await unknownTool.json();
  assert.equal(utJson.result.isError, true);
});

test('all 19 built-in rules produce non-empty Before/After Fix Recipes and AI Refactor Prompts', () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const all19Rules = [
    'UNFILTERED_UPDATE_PLUGIN',
    'SYNC_HTTP_IN_PLUGIN',
    'HARDCODED_ENVIRONMENT_URL',
    'FLOW_INFINITE_LOOP_RISK',
    'COLUMNSET_ALL_COLUMNS',
    'RETRIEVEMULTIPLE_NO_TOPCOUNT',
    'HARDCODED_VALIDATION',
    'HARDCODED_GUID',
    'UNFILTERED_DATAVERSE_FLOW_TRIGGER',
    'RIBBON_ORPHAN_WEBRESOURCE',
    'FLOW_UNMANAGED_CONNECTION_REF',
    'POWER_PAGES_FETCHXML_NO_COUNT',
    'POWER_PAGES_LIQUID_UNESCAPED_OUTPUT',
    'DEPRECATED_XRM_PAGE',
    'CUSTOM_API_MISSING_PLUGIN_TYPE',
    'SECURITY_ROLE_GLOBAL_DELETE',
    'MISSING_PUBLISHER_PREFIX',
    'BUSINESS_RULE_JS_CONFLICT',
    'CROSS_SOLUTION_LAYER_COLLISION',
  ];

  for (const ruleId of all19Rules) {
    const recipe = buildFixRecipe(
      {
        id: `test-${ruleId}`,
        ruleId,
        severity: 'high',
        componentId: 'table:opportunity',
        summary: `Synthetic test for ${ruleId}`,
        remediation: `Remediate ${ruleId}`,
        receipt: { file: 'Plugins/AccountSyncPlugin.cs', line: 10, excerpt: 'sample', evidenceType: 'static_ref' },
      },
      atlas
    );
    assert.ok(recipe.after && recipe.after.length > 10, `Missing after snippet for ${ruleId}`);
    assert.ok(recipe.aiRefactorPrompt.includes(ruleId), `Missing ruleId in AI prompt for ${ruleId}`);
  }
});

test('all 19 built-in rules fire accurately on synthetic violations and produce zero false positives on clean solution', () => {
  // 1. Trigger all 18 single-solution rules + Rule #19 via 2-solution portfolio merge
  const dirtyEntries = [
    {
      path: 'Other/Solution.xml',
      content: `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml>
  <SolutionManifest>
    <UniqueName>DirtyAll19Solution</UniqueName>
    <LocalizedNames><LocalizedName description="Dirty All 19" languagecode="1033" /></LocalizedNames>
    <Version>1.0.0.0</Version>
    <Managed>0</Managed>
    <Publisher>
      <UniqueName>contoso</UniqueName>
      <CustomizationPrefix>contoso</CustomizationPrefix>
    </Publisher>
  </SolutionManifest>
</ImportExportXml>`,
    },
    {
      path: 'Entities/contoso_deal/Entity.xml',
      content: `<Entity>
  <Name LocalizedName="Deal">contoso_deal</Name>
  <EntityInfo><entity Name="contoso_deal"><attributes>
    <attribute PhysicalName="contoso_discount"><Type>decimal</Type><displaynames><displayname description="Discount" languagecode="1033" /></displaynames></attribute>
    <attribute PhysicalName="new_leakedfield"><Type>nvarchar</Type><displaynames><displayname description="Leaked Field" languagecode="1033" /></displaynames></attribute>
  </attributes></entity></EntityInfo>
</Entity>`,
    },
    {
      path: 'Entities/contoso_deal/RibbonDiff.xml',
      content: `<RibbonDiffXml>
  <CommandDefinitions>
    <CommandDefinition Id="contoso.deal.ApproveCmd">
      <Actions><JavaScriptFunction FunctionName="approve" Library="$webresource:contoso_missing_ribbon.js" /></Actions>
    </CommandDefinition>
  </CommandDefinitions>
</RibbonDiffXml>`,
    },
    {
      path: 'SdkMessageProcessingSteps/unfiltered.xml',
      content: `<SdkMessageProcessingStep Name="UnfilteredUpdate">
  <SdkMessageName>Update</SdkMessageName>
  <PrimaryEntity>contoso_deal</PrimaryEntity>
  <PluginTypeName>Contoso.Plugins.DealValidator</PluginTypeName>
  <Stage>20</Stage>
  <Mode>0</Mode>
  <FilteringAttributes></FilteringAttributes>
</SdkMessageProcessingStep>`,
    },
    {
      path: 'Plugins/DealValidator.cs',
      content: `using System;
using System.Net.Http;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;
namespace Contoso.Plugins {
  public class DealValidator : IPlugin {
    public void Execute(IServiceProvider sp) {
      var svc = (IOrganizationService)sp.GetService(typeof(IOrganizationService));
      var cols = new ColumnSet(true);
      var q = new QueryExpression("contoso_deal");
      var client = new HttpClient();
      var url = "https://contosodev.crm4.dynamics.com/api/data/v9.2/contoso_deals";
      var id = new Guid("11111111-2222-3333-4444-555555555555");
      var opt = new OptionSetValue(100000001);
      if (opt.Value == 100000001) { throw new InvalidPluginExecutionException("blocked"); }
    }
  }
}`,
    },
    {
      path: 'Workflows/SelfLoopFlow.json',
      content: JSON.stringify({
        properties: {
          displayName: 'Deal Self-Loop Flow',
          connectionReferences: {
            shared_commondataserviceforapps: {
              connection: { connectionReferenceLogicalName: 'contoso_missingconnref' },
            },
          },
          definition: {
            triggers: {
              When_deal_updated: {
                type: 'OpenApiConnectionWebhook',
                inputs: {
                  parameters: {
                    'subscriptionRequest/entityname': 'contoso_deal',
                    'subscriptionRequest/message': 3,
                    'subscriptionRequest/filteringattributes': '',
                  },
                },
              },
            },
            actions: {
              Update_deal_back: {
                type: 'OpenApiConnection',
                inputs: {
                  host: { operationId: 'UpdateRecord' },
                  parameters: {
                    entityName: 'contoso_deals',
                    'item/contoso_discount': 10,
                  },
                },
              },
            },
          },
        },
      }),
    },
    {
      path: 'Workflows/DiscountRule.xaml',
      content: `<Activity xmlns:mxswa="clr-namespace:Microsoft.Xrm.Sdk.Workflow.Activities;assembly=Microsoft.Xrm.Sdk.Workflow">
  <BusinessRule UniqueName="contoso_discount_rule" Name="Discount Rule" PrimaryEntity="contoso_deal" Scope="Entity">
    <mxswa:SetFieldRequiredLevel AttributeName="contoso_discount" />
  </BusinessRule>
</Activity>`,
    },
    {
      path: 'WebResources/contoso_deal_form.js',
      content: `function onLoad() {
  var d = Xrm.Page.getAttribute("contoso_discount").getValue();
  return d;
}`,
    },
    {
      path: 'customapis/contoso_orphanapi/customapi.xml',
      content: `<customapi uniquename="contoso_orphanapi">
  <displayname default="Orphan API" />
  <boundentitylogicalname>contoso_deal</boundentitylogicalname>
  <plugintypename>Contoso.Plugins.DoesNotExistPlugin</plugintypename>
</customapi>`,
    },
    {
      path: 'Roles/AdminRole.xml',
      content: `<Role id="{aaaa1111-1111-1111-1111-111111111111}" name="Deal Super Admin">
  <RolePrivileges>
    <RolePrivilege name="prvDeletecontoso_deal" level="Global" />
  </RolePrivileges>
</Role>`,
    },
    {
      path: 'powerpagecomponents/PortalList.liquid',
      content: `{% fetchxml deals %}
<fetch>
  <entity name="contoso_deal"><attribute name="contoso_discount" /></entity>
</fetch>
{% endfetchxml %}
<div>Hello {{ request.params["q"] }}</div>`,
    },
  ];

  const toMap = (arr) => new Map(arr.map((e) => [e.path, e.content]));
  const dirtyAtlas = buildSolutionAtlasFromFiles(toMap(dirtyEntries), 'dirty-all-19');
  const secondLayerAtlas = buildSolutionAtlasFromFiles(
    toMap([
      {
        path: 'Other/Solution.xml',
        content: `<ImportExportXml><SolutionManifest><UniqueName>LayerTwoSolution</UniqueName><Version>2.0.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`,
      },
      {
        path: 'Entities/contoso_deal/Entity.xml',
        content: `<Entity><Name LocalizedName="Deal">contoso_deal</Name><EntityInfo><entity Name="contoso_deal"><attributes><attribute PhysicalName="contoso_discount"><Type>decimal</Type></attribute></attributes></entity></EntityInfo></Entity>`,
      },
    ]),
    'layer-two'
  );

  const merged = mergeSolutionAtlases([dirtyAtlas, secondLayerAtlas]);
  const firedRules = new Set(merged.risks.map((f) => f.ruleId));

  const expectedAll19 = [
    'UNFILTERED_UPDATE_PLUGIN',
    'SYNC_HTTP_IN_PLUGIN',
    'HARDCODED_ENVIRONMENT_URL',
    'FLOW_INFINITE_LOOP_RISK',
    'COLUMNSET_ALL_COLUMNS',
    'RETRIEVEMULTIPLE_NO_TOPCOUNT',
    'HARDCODED_VALIDATION',
    'HARDCODED_GUID',
    'UNFILTERED_DATAVERSE_FLOW_TRIGGER',
    'RIBBON_ORPHAN_WEBRESOURCE',
    'FLOW_UNMANAGED_CONNECTION_REF',
    'POWER_PAGES_FETCHXML_NO_COUNT',
    'POWER_PAGES_LIQUID_UNESCAPED_OUTPUT',
    'DEPRECATED_XRM_PAGE',
    'CUSTOM_API_MISSING_PLUGIN_TYPE',
    'SECURITY_ROLE_GLOBAL_DELETE',
    'MISSING_PUBLISHER_PREFIX',
    'BUSINESS_RULE_JS_CONFLICT',
    'CROSS_SOLUTION_LAYER_COLLISION',
  ];

  for (const ruleId of expectedAll19) {
    assert.ok(firedRules.has(ruleId), `Expected rule ${ruleId} to fire on synthetic violation`);
  }

  // 2. Clean counterpart must produce zero false positives across all rules
  const cleanEntries = [
    {
      path: 'Other/Solution.xml',
      content: `<ImportExportXml><SolutionManifest><UniqueName>CleanSolution</UniqueName><Version>1.0.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`,
    },
    {
      path: 'Entities/contoso_deal/Entity.xml',
      content: `<Entity>
  <Name LocalizedName="Deal">contoso_deal</Name>
  <EntityInfo><entity Name="contoso_deal"><attributes>
    <attribute PhysicalName="contoso_discount"><Type>decimal</Type></attribute>
  </attributes></entity></EntityInfo>
</Entity>`,
    },
    {
      path: 'Entities/contoso_deal/RibbonDiff.xml',
      content: `<RibbonDiffXml>
  <CommandDefinitions>
    <CommandDefinition Id="contoso.deal.CleanCmd">
      <Actions><JavaScriptFunction FunctionName="cleanFn" Library="$webresource:contoso_clean.js" /></Actions>
    </CommandDefinition>
  </CommandDefinitions>
</RibbonDiffXml>`,
    },
    {
      path: 'connectionreferences/contoso_cdscref/connectionreference.xml',
      content: `<connectionreference connectionreferencelogicalname="contoso_cdscref"><connectionreferencedisplayname>Dataverse Ref</connectionreferencedisplayname></connectionreference>`,
    },
    {
      path: 'SdkMessageProcessingSteps/filtered.xml',
      content: `<SdkMessageProcessingStep Name="FilteredUpdate">
  <SdkMessageName>Update</SdkMessageName>
  <PrimaryEntity>contoso_deal</PrimaryEntity>
  <PluginTypeName>Contoso.Plugins.CleanPlugin</PluginTypeName>
  <Stage>20</Stage><Mode>0</Mode>
  <FilteringAttributes>contoso_discount</FilteringAttributes>
</SdkMessageProcessingStep>`,
    },
    {
      path: 'Plugins/CleanPlugin.cs',
      content: `using System;
using Microsoft.Xrm.Sdk;
using Microsoft.Xrm.Sdk.Query;
namespace Contoso.Plugins {
  public class CleanPlugin : IPlugin {
    public void Execute(IServiceProvider sp) {
      // Do not use Xrm.Page or https://dev.crm4.dynamics.com in comments
      var q = new QueryExpression("contoso_deal") { TopCount = 25, ColumnSet = new ColumnSet("contoso_discount") };
    }
  }
}`,
    },
    {
      path: 'WebResources/contoso_clean.js',
      content: `// Avoid Xrm.Page — always use formContext
function cleanFn(executionContext) {
  const formContext = executionContext.getFormContext();
  return formContext.getAttribute("contoso_discount").getValue();
}`,
    },
    {
      path: 'Workflows/CleanFlow.json',
      content: JSON.stringify({
        properties: {
          displayName: 'Clean Filtered Flow',
          connectionReferences: {
            shared_cds: { connection: { connectionReferenceLogicalName: 'contoso_cdscref' } },
          },
          definition: {
            triggers: {
              When_updated: {
                type: 'OpenApiConnectionWebhook',
                inputs: {
                  parameters: {
                    'subscriptionRequest/entityname': 'contoso_deal',
                    'subscriptionRequest/message': 3,
                    'subscriptionRequest/filteringattributes': 'contoso_discount',
                  },
                },
              },
            },
            actions: {},
          },
        },
      }),
    },
    {
      path: 'customapis/contoso_cleanapi/customapi.xml',
      content: `<customapi uniquename="contoso_cleanapi"><displayname default="Clean API" /><plugintypename>Contoso.Plugins.CleanPlugin</plugintypename></customapi>`,
    },
    {
      path: 'Roles/LeastPrivilegeRole.xml',
      content: `<Role id="{bbbb1111-1111-1111-1111-111111111111}" name="Deal User"><RolePrivileges><RolePrivilege name="prvDeletecontoso_deal" level="Basic" /></RolePrivileges></Role>`,
    },
    {
      path: 'powerpagecomponents/CleanPortal.liquid',
      content: `{% fetchxml deals %}<fetch count="50"><entity name="contoso_deal"><attribute name="contoso_discount" /></entity></fetch>{% endfetchxml %}<div>{{ request.params["q"] | escape }}</div>`,
    },
  ];

  const cleanAtlas = buildSolutionAtlasFromFiles(toMap(cleanEntries), 'clean-solution');
  assert.equal(
    cleanAtlas.risks.length,
    0,
    `Expected 0 false positives on clean solution, got: ${cleanAtlas.risks.map((f) => f.ruleId).join(', ')}`
  );
  assert.equal(cleanAtlas.stats.riskSummary.almReadinessScore, 100);
});

test('diffAtlases handles all Managed/Unmanaged transitions and report exporters roundtrip cleanly', () => {
  const makeSnap = (managed, version) =>
    buildSolutionAtlasFromFiles(
      new Map([
        [
          'Other/Solution.xml',
          `<ImportExportXml><SolutionManifest><UniqueName>TransitionSol</UniqueName><Version>${version}</Version><Managed>${managed ? 1 : 0}</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`,
        ],
        [
          'Entities/contoso_item/Entity.xml',
          `<Entity><Name LocalizedName="Item, &quot;Quoted&quot;">contoso_item</Name><EntityInfo><entity Name="contoso_item"><attributes><attribute PhysicalName="new_badprefix"><Type>nvarchar</Type></attribute></attributes></entity></EntityInfo></Entity>`,
        ],
      ]),
      `snap-${managed}-${version}`
    );

  const u1 = makeSnap(false, '1.0.0.0');
  const u2 = makeSnap(false, '1.1.0.0');
  const m1 = makeSnap(true, '1.1.0.0');
  const m2 = makeSnap(true, '1.2.0.0');

  assert.equal(diffAtlases(u1, m1).managedTransition, 'unmanaged_to_managed');
  assert.equal(diffAtlases(m1, u2).managedTransition, 'managed_to_unmanaged_warning');
  assert.equal(diffAtlases(m1, m2).managedTransition, 'unchanged');
  assert.equal(diffAtlases(u1, u2).managedTransition, 'unchanged');

  const sarif = JSON.parse(exportAuditSarif(m1));
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results.length, 1);

  const csv = exportAuditCsv(m1);
  assert.ok(csv.includes('MISSING_PUBLISHER_PREFIX'));
  assert.ok(csv.split('\n').length >= 2);

  const md = exportAuditMarkdown(m1);
  assert.ok(md.includes('TransitionSol'));
  assert.ok(md.includes('MISSING_PUBLISHER_PREFIX'));
});

test('CLI build accepts raw .zip files directly (single and multi-ZIP portfolio) without pac solution unpack', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-cli-zip-'));
  const makeStoredZip = (entries) => {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of entries) {
      const nameBuf = Buffer.from(name, 'utf8');
      const dataBuf = Buffer.from(text, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 8);
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      dataBuf.copy(local, 30 + nameBuf.length);
      locals.push(local);

      const central = Buffer.alloc(46 + nameBuf.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0, 10);
      central.writeUInt32LE(dataBuf.length, 20);
      central.writeUInt32LE(dataBuf.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      nameBuf.copy(central, 46);
      centrals.push(central);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  };

  const zipA = path.join(tmpDir, 'SolA.zip');
  const zipB = path.join(tmpDir, 'SolB.zip');
  fs.writeFileSync(
    zipA,
    makeStoredZip([
      [
        'solution.xml',
        '<ImportExportXml><SolutionManifest><UniqueName>ZipSolA</UniqueName><Version>1.0.0.0</Version><Managed>0</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
      ],
      [
        'customizations.xml',
        '<ImportExportXml><Entities><Entity><Name LocalizedName="Account">account</Name><EntityInfo><entity Name="account"><attributes><attribute PhysicalName="contoso_tier"><Type>nvarchar</Type></attribute></attributes></entity></EntityInfo></Entity></Entities></ImportExportXml>',
      ],
    ])
  );
  fs.writeFileSync(
    zipB,
    makeStoredZip([
      [
        'solution.xml',
        '<ImportExportXml><SolutionManifest><UniqueName>ZipSolB</UniqueName><Version>2.0.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
      ],
      [
        'customizations.xml',
        '<ImportExportXml><Entities><Entity><Name LocalizedName="Account">account</Name><EntityInfo><entity Name="account"><attributes><attribute PhysicalName="contoso_tier"><Type>nvarchar</Type></attribute></attributes></entity></EntityInfo></Entity></Entities></ImportExportXml>',
      ],
    ])
  );

  const outSingle = path.join(tmpDir, 'out-single');
  const singleOut = execFileSync(
    process.execPath,
    [path.join(ROOT, 'src', 'cli.mjs'), 'build', '--source', zipA, '--out', outSingle],
    { encoding: 'utf8' }
  );
  assert.ok(singleOut.includes('ZipSolA'));
  const atlasSingle = JSON.parse(fs.readFileSync(path.join(outSingle, 'atlas.json'), 'utf8'));
  assert.equal(atlasSingle.solution.uniqueName, 'ZipSolA');

  const outPortfolio = path.join(tmpDir, 'out-portfolio');
  const portfolioOut = execFileSync(
    process.execPath,
    [path.join(ROOT, 'src', 'cli.mjs'), 'build', '--source', `${zipA},${zipB}`, '--out', outPortfolio],
    { encoding: 'utf8' }
  );
  assert.ok(portfolioOut.includes('Portfolio: 2 solutions'));
  const atlasPortfolio = JSON.parse(fs.readFileSync(path.join(outPortfolio, 'atlas.json'), 'utf8'));
  assert.ok(atlasPortfolio.portfolio.collisionCount >= 1);
});

test('Phase 2: nested .msapp Power Fx/DataSources, child-flow & Display Name env-var edges, Rule #20 active layers, and .dll transparency', async () => {
  const makeZip = (entries) => {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, data] of entries) {
      const nameBuf = Buffer.from(name, 'utf8');
      const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 8);
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      dataBuf.copy(local, 30 + nameBuf.length);
      locals.push(local);

      const central = Buffer.alloc(46 + nameBuf.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0, 10);
      central.writeUInt32LE(dataBuf.length, 20);
      central.writeUInt32LE(dataBuf.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      nameBuf.copy(central, 46);
      centrals.push(central);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  };

  const childGuid = 'c31d2018-ab8d-ec11-b400-000d3a5d3a92';
  const innerMsapp = makeZip([
    [
      'References\\DataSources.json',
      JSON.stringify({
        DataSources: [
          { Type: 'NativeCDSDataSourceInfo', Name: 'Deals', LogicalName: 'contoso_deal' },
          { Type: 'ServiceInfo', Name: 'ChildFlowTrigger', WorkflowEntityId: childGuid },
          { Type: 'ServiceInfo', Name: 'Office365Outlook' },
        ],
      }),
    ],
    [
      'Src\\MainScreen.fx.yaml',
      'MainScreen As screen:\n  lblDiscount:\n    Text: =First(Deals).contoso_discount\n',
    ],
  ]);

  const outerZip = makeZip([
    [
      'solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>Phase2Sol</UniqueName><Version>1.3.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'customizations.xml',
      `<ImportExportXml>
        <Entities><Entity><Name LocalizedName="Deal">contoso_deal</Name><EntityInfo><entity Name="contoso_deal"><attributes><attribute PhysicalName="contoso_discount"><Type>decimal</Type></attribute></attributes></entity></EntityInfo></Entity></Entities>
        <CanvasApps><CanvasApp><Name>contoso_dealapp_12345</Name><DisplayName>Deal Portal App</DisplayName></CanvasApp></CanvasApps>
      </ImportExportXml>`,
    ],
    ['CanvasApps/contoso_dealapp_12345_DocumentUri.msapp', innerMsapp],
    [
      'environmentvariabledefinitions/contoso_AdminEmail/environmentvariabledefinition.xml',
      '<environmentvariabledefinition schemaname="contoso_AdminEmail"><displayname default="Admin Email" /></environmentvariabledefinition>',
    ],
    [
      `Workflows/ParentFlow-11111111-1111-1111-1111-111111111111.json`,
      JSON.stringify({
        properties: {
          displayName: 'Parent Flow',
          definition: {
            triggers: {},
            actions: {
              Call_Child: {
                type: 'Workflow',
                inputs: {
                  host: { workflowReferenceName: childGuid },
                  body: { email: "@parameters('Admin Email (contoso_AdminEmail)')" },
                },
              },
            },
          },
        },
      }),
    ],
    [
      `Workflows/ChildFlow-${childGuid.toUpperCase()}.json`,
      JSON.stringify({ properties: { displayName: 'Child Flow', definition: { triggers: {}, actions: {} } } }),
    ],
    ['PluginAssemblies/Contoso.Compiled.dll', Buffer.from('MZ\x90\x00')],
    [
      'Other/ActiveLayers.json',
      JSON.stringify({
        value: [
          {
            msdyn_name: 'contoso_deal',
            msdyn_solutioncomponentname: 'Entity',
            msdyn_componentid: '99999999-9999-9999-9999-999999999999',
          },
        ],
      }),
    ],
  ]);

  const files = await extractZipTextFiles(outerZip);
  const atlas = buildSolutionAtlasFromFiles(files, 'Phase2Sol');

  // 1. Nested .msapp Canvas App -> Table, Field (Power Fx), and Flow edges
  assert.ok(
    atlas.edges.some((e) => e.from === 'canvas_app:contoso_dealapp_12345' && e.to === 'table:contoso_deal' && e.relation === 'uses_table'),
    'Expected Canvas App -> Table edge from nested .msapp DataSources.json'
  );
  assert.ok(
    atlas.edges.some((e) => e.from === 'canvas_app:contoso_dealapp_12345' && e.to === 'field:contoso_deal.contoso_discount' && e.relation === 'uses_field'),
    'Expected Canvas App -> Field edge from nested .msapp Power Fx YAML'
  );
  assert.ok(
    atlas.edges.some((e) => e.from === 'canvas_app:contoso_dealapp_12345' && e.relation === 'invokes_flow'),
    'Expected Canvas App -> Flow edge from nested .msapp WorkflowEntityId'
  );

  // 2. Cloud Flow Display Name (schema_name) Env Var + Child Flow edges
  assert.ok(
    atlas.edges.some((e) => e.relation === 'uses_env_var' && e.to.toLowerCase() === 'env_var:contoso_adminemail'),
    'Expected Cloud Flow -> Env Var edge from Display Name (schema_name) parameter'
  );
  assert.ok(
    atlas.edges.some((e) => e.relation === 'invokes_child_flow'),
    'Expected Parent Flow -> Child Flow edge from workflowReferenceName'
  );

  // 3. Rule #20 UNMANAGED_ACTIVE_LAYER_OVERRIDE + Fix Recipe
  const activeFinding = atlas.risks.find((r) => r.ruleId === 'UNMANAGED_ACTIVE_LAYER_OVERRIDE');
  assert.ok(activeFinding, 'Expected Rule #20 UNMANAGED_ACTIVE_LAYER_OVERRIDE to fire');
  assert.equal(activeFinding.severity, 'critical');
  const activeRecipe = buildFixRecipe(activeFinding, atlas);
  assert.ok(activeRecipe.after.includes('RemoveActiveCustomizations'));

  // 4. Compiled .dll scope transparency
  assert.equal(atlas.stats.compiledAssemblyCount, 1);
  assert.deepEqual(atlas.stats.compiledAssemblies, ['PluginAssemblies/Contoso.Compiled.dll']);

  // 5. Live Dataverse Web API v9.2 msdyn_componentlayers active layer detection
  const liveAtlas = await fetchLiveDataverseSolution({
    envUrl: 'https://contosoprod.crm4.dynamics.com',
    solutionName: 'ManagedLiveSol',
    token: 'fake-token',
    fetchImpl: async (url) => ({
      ok: true,
      json: async () => {
        if (url.includes('solutions?')) {
          return { value: [{ uniquename: 'ManagedLiveSol', friendlyname: 'Managed Live', version: '2.0.0.0', ismanaged: true, publisherid: { uniquename: 'contoso', customizationprefix: 'contoso' } }] };
        }
        if (url.includes('msdyn_componentlayers')) {
          return { value: [{ msdyn_name: 'contoso_deal', msdyn_solutioncomponentname: 'Entity', msdyn_componentid: '88888888-8888-8888-8888-888888888888' }] };
        }
        return { value: [] };
      },
    }),
  });
  assert.ok(
    liveAtlas.risks.some((r) => r.ruleId === 'UNMANAGED_ACTIVE_LAYER_OVERRIDE'),
    'Expected fetchLiveDataverseSolution to flag msdyn_componentlayers Active overrides on Managed solutions'
  );
});

test('Phase 3: XrmToolBox C# plugin, VS Code extension, and WebView Host Bridge are valid and in sync', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  assert.ok(appJs.includes('dataverse-atlas:load-zip'), 'Missing host bridge load-zip handler');
  assert.ok(appJs.includes('dataverse-atlas:load-atlas'), 'Missing host bridge load-atlas handler');
  assert.ok(appJs.includes('dataverse-atlas:ready'), 'Missing host bridge ready signal');
  assert.ok(appJs.includes('window.chrome?.webview'), 'Missing XrmToolBox WebView2 listener');

  const csproj = fs.readFileSync(
    path.join(ROOT, 'integrations', 'xrmtoolbox', 'DataverseSolutionAtlas.XrmToolBox.csproj'),
    'utf8'
  );
  assert.ok(csproj.includes('<TargetFramework>net48</TargetFramework>'));
  assert.ok(csproj.includes('XrmToolBoxPackage'));
  assert.ok(csproj.includes('Microsoft.Web.WebView2'));

  const nuspec = fs.readFileSync(
    path.join(ROOT, 'integrations', 'xrmtoolbox', 'DataverseSolutionAtlas.XrmToolBox.nuspec'),
    'utf8'
  );
  assert.ok(nuspec.includes('<tags>XrmToolBox'));

  const pluginCtrl = fs.readFileSync(
    path.join(ROOT, 'integrations', 'xrmtoolbox', 'AtlasPluginControl.cs'),
    'utf8'
  );
  assert.ok(pluginCtrl.includes('ExportSolutionRequest'));
  assert.ok(pluginCtrl.includes('msdyn_componentlayer'));
  assert.ok(pluginCtrl.includes('dataverse-atlas:load-zip'));

  const vsPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'integrations', 'vscode-extension', 'package.json'), 'utf8')
  );
  assert.equal(vsPkg.contributes.commands[0].command, 'dataverseAtlas.inspectSolution');

  // Verify extension.js parses cleanly with Node syntax check (`node --check`)
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'integrations', 'vscode-extension', 'extension.js')]);
});

test('v1.5.0: Power Fx Rules #21-#23 fire on .fx.yaml and Controls/*.json with zero false positives on clean/commented formulas', async () => {
  const makeZip = (entries) => {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, data] of entries) {
      const nameBuf = Buffer.from(name, 'utf8');
      const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 8);
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      dataBuf.copy(local, 30 + nameBuf.length);
      locals.push(local);

      const central = Buffer.alloc(46 + nameBuf.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0, 10);
      central.writeUInt32LE(dataBuf.length, 20);
      central.writeUInt32LE(dataBuf.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      nameBuf.copy(central, 46);
      centrals.push(central);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  };

  const dirtyMsapp = makeZip([
    [
      'Controls\\12.json',
      JSON.stringify({
        TopParent: {
          Rules: [
            {
              Property: 'OnSelect',
              InvariantScript:
                'ForAll(colItems, Patch(Deals, ThisRecord, { Status: "Approved" })); Launch("https://contosodev.crm4.dynamics.com/main.aspx"); LookUp(Deals, DealId = GUID("11111111-2222-3333-4444-555555555555"))',
            },
          ],
        },
      }),
    ],
  ]);

  const dirtyOuter = makeZip([
    [
      'solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>PowerFxDirty</UniqueName><Version>1.5.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'customizations.xml',
      '<ImportExportXml><CanvasApps><CanvasApp><Name>contoso_dirtyapp</Name><DisplayName>Dirty Canvas</DisplayName></CanvasApp></CanvasApps></ImportExportXml>',
    ],
    ['CanvasApps/contoso_dirtyapp_DocumentUri.msapp', dirtyMsapp],
  ]);

  const dirtyAtlas = buildSolutionAtlasFromFiles(await extractZipTextFiles(dirtyOuter), 'PowerFxDirty');
  const ruleIds = new Set(dirtyAtlas.risks.map((r) => r.ruleId));
  for (const expectedRule of [
    'POWER_FX_FORALL_PATCH_N_PLUS_ONE',
    'POWER_FX_HARDCODED_ENVIRONMENT_URL',
    'POWER_FX_HARDCODED_GUID',
  ]) {
    assert.ok(ruleIds.has(expectedRule), `Expected Power Fx rule ${expectedRule} to fire`);
    const finding = dirtyAtlas.risks.find((r) => r.ruleId === expectedRule);
    const recipe = buildFixRecipe(finding, dirtyAtlas);
    assert.equal(recipe.language, 'powerfx');
    assert.ok(recipe.after.length > 20, `Expected rich Power Fx Fix Recipe for ${expectedRule}`);
  }

  // Clean/commented Power Fx must produce 0 false positives
  const cleanMsapp = makeZip([
    [
      'Controls\\1.json',
      JSON.stringify({
        TopParent: {
          Rules: [
            {
              Property: 'OnSelect',
              InvariantScript:
                '// Avoid ForAll(col, Patch(...)) and https://dev.crm4.dynamics.com\n/* GUID("11111111-2222-3333-4444-555555555555") */\nPatch(Deals, ForAll(colItems, { Title: ThisRecord.Title })); LookUp(Deals, Id = GUID(Param("recordId")))',
            },
          ],
        },
      }),
    ],
  ]);

  const cleanOuter = makeZip([
    [
      'solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>PowerFxClean</UniqueName><Version>1.5.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'customizations.xml',
      '<ImportExportXml><CanvasApps><CanvasApp><Name>contoso_cleanapp</Name><DisplayName>Clean Canvas</DisplayName></CanvasApp></CanvasApps></ImportExportXml>',
    ],
    ['CanvasApps/contoso_cleanapp_DocumentUri.msapp', cleanMsapp],
  ]);

  const cleanAtlas = buildSolutionAtlasFromFiles(await extractZipTextFiles(cleanOuter), 'PowerFxClean');
  assert.equal(cleanAtlas.risks.length, 0, `Expected 0 Power Fx false positives, got: ${cleanAtlas.risks.map((r) => r.ruleId).join(', ')}`);
});

test('v1.5.0: compiled .dll static binary scanner, XrmToolBox CompiledAssemblyAuditor, and Security Role Matrix UI are verified', async () => {
  const makeZip = (entries) => {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, data] of entries) {
      const nameBuf = Buffer.from(name, 'utf8');
      const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0, 8);
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      dataBuf.copy(local, 30 + nameBuf.length);
      locals.push(local);

      const central = Buffer.alloc(46 + nameBuf.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0, 10);
      central.writeUInt32LE(dataBuf.length, 20);
      central.writeUInt32LE(dataBuf.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      nameBuf.copy(central, 46);
      centrals.push(central);
      offset += local.length;
    }
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cdBuf, eocd]);
  };

  // Synthetic compiled .dll containing PE header, ASCII CLI TypeRefs (HttpClient, ColumnSet, set_AllColumns), and UTF-16LE URL
  const fakeDll = Buffer.concat([
    Buffer.from('MZ\x90\x00PE\x00\x00', 'latin1'),
    Buffer.from('System.Net.Http\0HttpClient\0Microsoft.Xrm.Sdk.Query\0ColumnSet\0set_AllColumns\0', 'latin1'),
    Buffer.from('https://contosodev.crm4.dynamics.com/api/data/v9.2/accounts', 'utf16le'),
  ]);

  const managedZip = makeZip([
    [
      'solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>CompiledDllSol</UniqueName><Version>1.5.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    ['PluginAssemblies/Contoso.Managed.Plugins.dll', fakeDll],
  ]);

  const files = await extractZipTextFiles(managedZip);
  const atlas = buildSolutionAtlasFromFiles(files, 'CompiledDllSol');
  const rules = new Set(atlas.risks.map((r) => r.ruleId));

  assert.equal(atlas.stats.compiledAssemblyCount, 1);
  assert.ok(rules.has('SYNC_HTTP_IN_PLUGIN'), 'Expected compiled .dll scanner to flag HttpClient');
  assert.ok(rules.has('COLUMNSET_ALL_COLUMNS'), 'Expected compiled .dll scanner to flag ColumnSet::set_AllColumns');
  assert.ok(rules.has('HARDCODED_ENVIRONMENT_URL'), 'Expected compiled .dll scanner to flag UTF-16LE Dynamics URL');

  // Verify XrmToolBox C# CompiledAssemblyAuditor exists and is wired into AtlasPluginControl.cs
  const csAuditor = fs.readFileSync(
    path.join(ROOT, 'integrations', 'xrmtoolbox', 'CompiledAssemblyAuditor.cs'),
    'utf8'
  );
  assert.ok(csAuditor.includes('InspectSolutionZip'));
  assert.ok(csAuditor.includes('HARDCODED_ENVIRONMENT_URL'));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="view-roles"'));
  assert.ok(indexHtml.includes('id="export-roles-csv-btn"'));
});

test('v1.5.1: Security Role Privilege Drift detects escalations, Global Delete alerts, and hardening in Diff & PR Markdown', () => {
  const makeRoleSnap = (version, privsXml) =>
    buildSolutionAtlasFromFiles(
      new Map([
        [
          'Other/Solution.xml',
          `<ImportExportXml><SolutionManifest><UniqueName>RoleDriftSol</UniqueName><Version>${version}</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`,
        ],
        [
          'Entities/contoso_deal/Entity.xml',
          '<Entity><Name LocalizedName="Deal">contoso_deal</Name><EntityInfo><entity Name="contoso_deal"><attributes></attributes></entity></EntityInfo></Entity>',
        ],
        [
          'Roles/SalesRole.xml',
          `<Role id="{cccc1111-1111-1111-1111-111111111111}" name="Sales Rep"><RolePrivileges>${privsXml}</RolePrivileges></Role>`,
        ],
      ]),
      `role-snap-${version}`
    );

  const v1 = makeRoleSnap(
    '1.0.0.0',
    '<RolePrivilege name="prvReadcontoso_deal" level="Basic" /><RolePrivilege name="prvDeletecontoso_deal" level="Basic" /><RolePrivilege name="prvWritecontoso_deal" level="Global" />'
  );
  const v2 = makeRoleSnap(
    '1.1.0.0',
    '<RolePrivilege name="prvReadcontoso_deal" level="Global" /><RolePrivilege name="prvDeletecontoso_deal" level="Global" /><RolePrivilege name="prvWritecontoso_deal" level="Local" />'
  );

  const diff = diffAtlases(v1, v2);
  assert.equal(diff.counts.privilegeEscalations, 2, 'Expected 2 privilege escalations (Read + Delete)');
  assert.equal(diff.counts.privilegeReductions, 1, 'Expected 1 privilege reduction (Write Global -> Local)');

  const deleteEsc = diff.rolePrivilegeDrifts.find((d) => d.verb === 'Delete');
  assert.ok(deleteEsc, 'Expected Delete drift entry');
  assert.equal(deleteEsc.direction, 'escalated');
  assert.equal(deleteEsc.isCriticalDeleteEscalation, true);

  const prMd = formatPrCommentMarkdown(diff);
  assert.ok(prMd.includes('Security Role Privilege Drift'));
  assert.ok(prMd.includes('ESCALATED (GLOBAL DELETE)'));
  assert.ok(prMd.includes('TIGHTENED'));
});

test('v1.5.1: Marketplace & OIDC Distribution Readiness checks action.yml, publish-packages.yml, nuspec, and VS Code manifest', () => {
  const actionYml = fs.readFileSync(path.join(ROOT, 'action.yml'), 'utf8');
  assert.ok(actionYml.includes('branding:'));
  assert.ok(actionYml.includes('upload-sarif:'));

  const publishYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'publish-packages.yml'), 'utf8');
  assert.ok(publishYml.includes('id-token: write'));
  assert.ok(publishYml.includes('NuGet/login@v1'));
  assert.ok(publishYml.includes('user: Chamara'));
  assert.ok(publishYml.includes('--oidc'));
  assert.ok(publishYml.includes('--provenance'));

  const nuspec = fs.readFileSync(
    path.join(ROOT, 'integrations', 'xrmtoolbox', 'DataverseSolutionAtlas.XrmToolBox.nuspec'),
    'utf8'
  );
  assert.ok(nuspec.includes('<owners>Chamara</owners>'));
  assert.ok(!nuspec.includes('<icon>'), 'Must NOT use embedded <icon> — NuGet rewrites iconUrl to application/octet-stream which XrmToolBox rejects');
  assert.ok(nuspec.includes('<iconUrl>https://dataverse-solution-atlas.web.app/icon-128.png</iconUrl>'));
  assert.ok(nuspec.includes('<readme>docs\\README.md</readme>'));
  assert.ok(nuspec.includes('<group targetFramework=".NETFramework4.8">'));

  const vsPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'integrations', 'vscode-extension', 'package.json'), 'utf8')
  );
  assert.equal(vsPkg.publisher, 'ChamaraIresh');
  assert.equal(vsPkg.icon, 'icon.png');
  assert.ok(fs.existsSync(path.join(ROOT, 'integrations', 'vscode-extension', 'icon.png')));
  assert.ok(fs.existsSync(path.join(ROOT, 'integrations', 'vscode-extension', '.vscodeignore')));
  assert.ok(fs.existsSync(path.join(ROOT, 'integrations', 'vscode-extension', 'LICENSE')));
});

test('v1.6.0: Dynamics 365 Anti-Pattern Rules #24-#29 fire accurately with zero false positives and Fix Recipes', () => {
  const dirty = new Map([
    [
      'Other/Solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>V16DirtySol</UniqueName><Version>1.6.0.0</Version><Managed>0</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'Entities/contoso_case/Entity.xml',
      '<Entity><Name LocalizedName="Case">contoso_case</Name><EntityInfo><entity Name="contoso_case"><attributes><attribute PhysicalName="contoso_priority"><Type>int</Type></attribute></attributes></entity></EntityInfo></Entity>',
    ],
    [
      'WebResources/contoso_case_legacy.js',
      `function onLoad() {
  var el = window.parent.document.getElementById("header_title");
  var xhr = new XMLHttpRequest();
  xhr.open("GET", "/api/data/v9.2/accounts", false);
  xhr.send();
}`,
    ],
    [
      'SdkMessageProcessingSteps/SyncRetMult.xml',
      `<SdkMessageProcessingStep Name="SyncRetMultCase">
  <PluginTypeName>Contoso.Plugins.RetMult</PluginTypeName>
  <PrimaryEntity>contoso_case</PrimaryEntity>
  <SdkMessageName>RetrieveMultiple</SdkMessageName>
  <Stage>40</Stage><Mode>0</Mode><StateCode>0</StateCode>
</SdkMessageProcessingStep>`,
    ],
    [
      'SdkMessageProcessingSteps/AsyncNoDeleteDisabled.xml',
      `<SdkMessageProcessingStep Name="AsyncNoAutoDel">
  <PluginTypeName>Contoso.Plugins.AsyncWorker</PluginTypeName>
  <PrimaryEntity>contoso_case</PrimaryEntity>
  <SdkMessageName>Create</SdkMessageName>
  <Stage>40</Stage><Mode>1</Mode><StateCode>1</StateCode><AsyncAutoDelete>0</AsyncAutoDelete>
</SdkMessageProcessingStep>`,
    ],
    [
      'Workflows/LegacyApproval.xml',
      '<Workflow Name="Legacy Case Approval"><Category>0</Category><StateCode>1</StateCode></Workflow>',
    ],
    [
      'Workflows/StoppedFlow.json',
      JSON.stringify({
        properties: {
          displayName: 'Stopped Sync Flow',
          state: 'Stopped',
          definition: { triggers: {}, actions: {} },
        },
      }),
    ],
  ]);

  const atlas = buildSolutionAtlasFromFiles(dirty, 'V16DirtySol');
  const fired = new Set(atlas.risks.map((r) => r.ruleId));
  const expected6 = [
    'UNSUPPORTED_DOM_MANIPULATION',
    'SYNC_XHR_IN_WEBRESOURCE',
    'SYNC_PLUGIN_ON_RETRIEVE_MULTIPLE',
    'CLASSIC_WORKFLOW_OR_DIALOG_DEPRECATION',
    'PLUGIN_STEP_MISSING_ASYNC_AUTO_DELETE',
    'DISABLED_AUTOMATION_IN_SOLUTION',
  ];
  for (const ruleId of expected6) {
    assert.ok(fired.has(ruleId), `Expected rule ${ruleId} to fire`);
    const finding = atlas.risks.find((r) => r.ruleId === ruleId);
    const recipe = buildFixRecipe(finding, atlas);
    assert.ok(recipe.after && recipe.after.length > 10, `Expected non-empty Fix Recipe for ${ruleId}`);
    assert.ok(recipe.aiRefactorPrompt.includes(ruleId));
  }

  // Verify zero false positives on clean equivalent
  const clean = new Map([
    [
      'Other/Solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>V16CleanSol</UniqueName><Version>1.6.0.0</Version><Managed>1</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'WebResources/contoso_case_modern.js',
      `// Never call document.getElementById or xhr.open("GET", url, false)
async function onLoad(executionContext) {
  const formContext = executionContext.getFormContext();
  await Xrm.WebApi.retrieveRecord("account", id, "?$select=name");
}`,
    ],
    [
      'SdkMessageProcessingSteps/CleanAsync.xml',
      `<SdkMessageProcessingStep Name="CleanAsyncCreate">
  <PluginTypeName>Contoso.Plugins.AsyncWorker</PluginTypeName>
  <PrimaryEntity>contoso_case</PrimaryEntity>
  <SdkMessageName>Create</SdkMessageName>
  <Stage>40</Stage><Mode>1</Mode><StateCode>0</StateCode><AsyncAutoDelete>1</AsyncAutoDelete>
</SdkMessageProcessingStep>`,
    ],
    [
      'Workflows/StartedFlow.json',
      JSON.stringify({
        properties: {
          displayName: 'Active Flow',
          state: 'Started',
          definition: { triggers: {}, actions: {} },
        },
      }),
    ],
  ]);
  const cleanAtlas = buildSolutionAtlasFromFiles(clean, 'V16CleanSol');
  assert.equal(cleanAtlas.risks.length, 0, `Expected 0 findings on clean solution, got: ${cleanAtlas.risks.map((r) => r.ruleId).join(', ')}`);
});

test('v1.6.0: Tarjan Circular Dependency Detector, 0-100 Health Score, and 4-Layer Solution Split Blueprint', () => {
  const cyclicFiles = new Map([
    [
      'Other/Solution.xml',
      '<ImportExportXml><SolutionManifest><UniqueName>MonolithSol</UniqueName><Version>1.0.0.0</Version><Managed>0</Managed><Publisher><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>',
    ],
    [
      'Entities/contoso_alpha/Entity.xml',
      `<Entity><Name LocalizedName="Alpha">contoso_alpha</Name><EntityInfo><entity Name="contoso_alpha"><attributes><attribute PhysicalName="contoso_betaid"><Type>lookup</Type><LookupTypes><LookupType>contoso_beta</LookupType></LookupTypes></attribute></attributes></entity></EntityInfo><FormXml><forms><systemform><form><formLibraries><Library name="contoso_alpha.js" /></formLibraries></form></systemform></forms></FormXml></Entity>`,
    ],
    [
      'Entities/contoso_beta/Entity.xml',
      `<Entity><Name LocalizedName="Beta">contoso_beta</Name><EntityInfo><entity Name="contoso_beta"><attributes><attribute PhysicalName="contoso_alphaid"><Type>lookup</Type><LookupTypes><LookupType>contoso_alpha</LookupType></LookupTypes></attribute></attributes></entity></EntityInfo></Entity>`,
    ],
    [
      'WebResources/contoso_alpha.js',
      'function onLoad(ctx) { ctx.getFormContext().getAttribute("contoso_betaid")?.getValue(); }',
    ],
  ]);

  const atlas = buildSolutionAtlasFromFiles(cyclicFiles, 'MonolithSol');
  const cyc = detectCircularDependencies(atlas);
  assert.equal(cyc.mutualCycleCount, 1, 'Expected Tarjan SCC to detect mutual lookup cycle between Alpha and Beta');
  assert.equal(cyc.cycles[0].size, 2);

  const health = computeHealthScore(atlas);
  assert.equal(health.cycleCount, 1);
  assert.equal(health.cyclePenalty, 6);
  assert.equal(health.score, 96);
  assert.equal(health.letterGrade, 'A+');

  // Verify size-normalized calibration on enterprise-scale solution (1,924 nodes, 129 findings -> realistic mid-score, NOT 0/100)
  const syntheticCoE = {
    nodes: Array.from({ length: 1924 }, (_, i) => ({ id: `n:${i}`, type: i < 400 ? 'table' : 'field', displayName: `N${i}` })),
    edges: [],
    stats: { riskSummary: { critical: 2, high: 20, medium: 107, total: 129, almReadinessScore: 0 } },
  };
  const coeHealth = computeHealthScore(syntheticCoE);
  assert.ok(coeHealth.score >= 45 && coeHealth.score <= 80, `Expected calibrated enterprise score in 45..80, got ${coeHealth.score}`);

  const split = recommendSolutionSplit(atlas);
  assert.ok(split.upwardViolationCount >= 1, 'Expected upward layer coupling warning for table -> web_resource form library');
  assert.ok(split.recommendedDeploymentOrder.includes('MonolithSol_01_CoreDataModel'));
  assert.ok(split.recommendedDeploymentOrder.includes('MonolithSol_04_AppsAndUX'));

  const splitMd = formatSolutionSplitMarkdown(split, health);
  assert.ok(splitMd.includes('Solution Modularization & Split Blueprint'));
  assert.ok(splitMd.includes('Circular Dependencies to Break'));
});

test('v1.6.0: Multi-Node What-If Change Simulator & MCP Tools (get_architecture_health + simulate_what_if_change)', () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const sim = simulateWhatIfChange(atlas, ['field:opportunity.discountpercentage', 'table:account'], 3);
  assert.equal(sim.targets.length, 2);
  assert.ok(sim.totalImpacted >= 3, 'Expected multiple impacted components across teams');
  assert.ok(sim.teamGroups.length >= 2, 'Expected multiple team owner checklists');
  assert.ok(sim.safeTeardownOrder.length >= 2, 'Expected layered safe tear-down order');
  assert.equal(sim.safeTeardownOrder[sim.safeTeardownOrder.length - 1].phase, 'Apply Target Change / Deprecation');

  const brief = formatWhatIfMarkdown(sim);
  assert.ok(brief.includes('What-If Change & Deprecation Impact Brief'));
  assert.ok(brief.includes('Safe Tear-Down / Deployment Order'));

  const engine = createAtlasEngine(atlas);
  const toolNames = engine.listTools().map((t) => t.name);
  assert.equal(toolNames.length, 11, 'Expected 11 read-only MCP tools in v1.6.0');
  assert.ok(toolNames.includes('get_architecture_health'));
  assert.ok(toolNames.includes('simulate_what_if_change'));

  const healthRes = engine.callTool('get_architecture_health', {});
  assert.ok(typeof healthRes.health.score === 'number');
  assert.ok(Array.isArray(healthRes.layers));

  const whatIfRes = engine.callTool('simulate_what_if_change', {
    components: ['field:opportunity.discountpercentage', 'table:account'],
    maxDepth: 2,
  });
  assert.equal(whatIfRes.targets.length, 2);
  assert.ok(whatIfRes.markdownBrief.includes('Team Sign-Off Checklist'));
});

test('v1.6.0: Self-Contained Offline HTML Executive Report & CLI (report html, advisor, whatif)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-v16-cli-'));
  const { atlas, atlasPath } = writeSolutionAtlas(SAMPLE_DIR, tmpDir);

  const html = exportExecutiveHtmlReport(atlas, diffAtlases(atlas, atlas));
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!html.includes('https://cdn.'), 'Executive HTML report must be 100% offline with zero CDN links');
  assert.ok(html.includes('Executive ALM &amp; Architecture Report'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('Security Role Least-Privilege Matrix'));
  assert.ok(html.includes('Diff &amp; Drift'));

  const htmlOutPath = path.join(tmpDir, 'exec-report.html');
  execFileSync(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), 'report', '--atlas', atlasPath, '--format', 'html', '--out', htmlOutPath], { encoding: 'utf8' });
  assert.ok(fs.existsSync(htmlOutPath) && fs.readFileSync(htmlOutPath, 'utf8').includes('<!doctype html>'));

  const advisorOut = execFileSync(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), 'advisor', '--atlas', atlasPath, '--format', 'md'], { encoding: 'utf8' });
  assert.ok(advisorOut.includes('Solution Modularization & Split Blueprint'));

  const whatIfOut = execFileSync(process.execPath, [path.join(ROOT, 'src', 'cli.mjs'), 'whatif', '--atlas', atlasPath, '--components', 'table:opportunity', '--format', 'md'], { encoding: 'utf8' });
  assert.ok(whatIfOut.includes('What-If Change & Deprecation Impact Brief'));
});

test('v1.6.0: Azure DevOps PR Commenter (dry-run + mocked create/update), GitHub SARIF workflow, and XrmToolBox LiveMetadataScanner', async () => {
  const atlas = buildSolutionAtlas(SAMPLE_DIR);
  const dry = await postAdoPrComment({ baseAtlas: atlas, targetAtlas: atlas, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.body.includes('<!-- dataverse-solution-atlas-pr-report -->'));
  assert.ok(dry.body.includes('Architecture Health'));

  const adoEnv = {
    SYSTEM_COLLECTIONURI: 'https://dev.azure.com/contoso/',
    SYSTEM_TEAMPROJECT: 'CRM',
    BUILD_REPOSITORY_ID: 'repo-123',
    SYSTEM_PULLREQUEST_PULLREQUESTID: '42',
    SYSTEM_ACCESSTOKEN: 'fake-token',
  };

  // Mock POST create when no prior thread exists
  const calls = [];
  const createRes = await postAdoPrComment({
    baseAtlas: atlas,
    targetAtlas: atlas,
    env: adoEnv,
    fetchImpl: async (url, opts) => {
      calls.push({ method: opts.method, url });
      if (opts.method === 'GET') return { ok: true, json: async () => ({ value: [] }) };
      return { ok: true, json: async () => ({ id: 9001 }) };
    },
  });
  assert.equal(createRes.created, true);
  assert.equal(createRes.threadId, 9001);
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST']);

  // Mock PATCH idempotent update when thread marker already exists
  const patchCalls = [];
  const updateRes = await postAdoPrComment({
    baseAtlas: atlas,
    targetAtlas: atlas,
    env: adoEnv,
    fetchImpl: async (url, opts) => {
      patchCalls.push({ method: opts.method, url });
      if (opts.method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            value: [{ id: 777, comments: [{ id: 1, content: '<!-- dataverse-solution-atlas-pr-report --> old' }] }],
          }),
        };
      }
      return { ok: true, json: async () => ({ id: 1 }) };
    },
  });
  assert.equal(updateRes.updated, true);
  assert.equal(updateRes.threadId, 777);
  assert.deepEqual(patchCalls.map((c) => c.method), ['GET', 'PATCH']);

  // Verify Azure Pipelines YAML, GitHub Code Scanning SARIF workflow, and XrmToolBox LiveMetadataScanner
  const adoYml = fs.readFileSync(path.join(ROOT, 'integrations', 'azure-devops', 'azure-pipelines.yml'), 'utf8');
  assert.ok(adoYml.includes('post-ado-pr-comment.mjs'));
  assert.ok(adoYml.includes('--format html'));

  const sarifYml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'code-scanning-sarif.yml'), 'utf8');
  assert.ok(sarifYml.includes('github/codeql-action/upload-sarif@v3'));

  const liveCs = fs.readFileSync(path.join(ROOT, 'integrations', 'xrmtoolbox', 'LiveMetadataScanner.cs'), 'utf8');
  assert.ok(liveCs.includes('sdkmessageprocessingstep'));
  assert.ok(liveCs.includes('asyncautodelete'));
  assert.ok(liveCs.includes('msdyn_componentlayer'));
});
