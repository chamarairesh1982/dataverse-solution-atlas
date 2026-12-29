#!/usr/bin/env node
/**
 * Unified CLI for Dataverse Solution Atlas:
 *   build   --source <unpacked-solution-dir> --out <output-dir>
 *   audit   --atlas <atlas.json> [--fail-on critical|high|medium]
 *   impact  --atlas <atlas.json> --component <id|name> [--depth 3]
 *   mermaid --atlas <atlas.json> [--component <id|name>] [--include-fields]
 *   serve   --atlas <atlas.json> [--port 4180]
 *   mcp     --atlas <atlas.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSolutionAtlasFromPath,
  writeAtlasObject,
  writeSolutionAtlasFromPath,
} from './parser/build-graph.mjs';
import { mergeSolutionAtlases } from './parser/merge-atlases.mjs';
import { diffAtlases } from './parser/diff-atlas.mjs';
import { exportAuditCsv, exportAuditMarkdown, exportAuditSarif } from './parser/report-export.mjs';
import { exportExecutiveHtmlReport } from './parser/html-report.mjs';
import {
  computeHealthScore,
  formatSolutionSplitMarkdown,
  formatWhatIfMarkdown,
  recommendSolutionSplit,
  simulateWhatIfChange,
} from './parser/architecture-advisor.mjs';
import { fetchLiveDataverseSolution } from './live/fetch-dataverse.mjs';
import { createAtlasEngine, loadAtlasFile } from './engine.mjs';
import { startStdioServer } from './mcp-server.mjs';
import { createHttpServer } from './mcp-http.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function printHelp() {
  console.log(`Dataverse Solution Atlas CLI (v1.6.0)

Usage:
  node src/cli.mjs build      [--source ./MySolution.zip|./solA,./solB.zip] [--config ./dataverse-atlas.config.json] [--out ./data]
  node src/cli.mjs fetch-live --env https://<org>.crm4.dynamics.com --solution <UniqueName> [--use-az-cli] [--out ./data]
  node src/cli.mjs audit      [--atlas ./data/atlas.json] [--fail-on critical|high|medium]
  node src/cli.mjs report     [--atlas ./data/atlas.json] [--format md|csv|sarif|html] [--out ./report.html]
  node src/cli.mjs advisor    [--atlas ./data/atlas.json] [--format json|md]
  node src/cli.mjs whatif     [--atlas ./data/atlas.json] --components id1,id2 [--depth 3] [--format json|md]
  node src/cli.mjs fix        [--atlas ./data/atlas.json] [--rule RULE_ID]
  node src/cli.mjs diff       --base <v1-atlas.json> --target <v2-atlas.json> [--fail-on-new-risk]
  node src/cli.mjs impact     [--atlas ./data/atlas.json] --component <id|name> [--depth 3]
  node src/cli.mjs mermaid    [--atlas ./data/atlas.json] [--component <id|name>] [--include-fields]
  node src/cli.mjs serve      [--atlas ./data/atlas.json] [--port 4180]
  node src/cli.mjs mcp        [--atlas ./data/atlas.json]
`);
}

const { cmd, flags } = parseArgs(process.argv.slice(2));
const defaultAtlas = path.join(ROOT, 'data', 'atlas.json');
const defaultSource = path.join(ROOT, 'sample-solution');
const defaultOut = path.join(ROOT, 'data');

try {
  if (cmd === 'build') {
    const sourceArg = String(flags.source || defaultSource);
    const out = flags.out || defaultOut;
    const sources = sourceArg.split(',').map((s) => s.trim()).filter(Boolean);
    let policyConfig = null;
    if (flags.config) {
      policyConfig = JSON.parse(fs.readFileSync(path.resolve(flags.config), 'utf8'));
    } else if (sources.length === 1) {
      const resolvedOne = path.resolve(sources[0]);
      const cfgDir = fs.existsSync(resolvedOne) && fs.statSync(resolvedOne).isDirectory()
        ? resolvedOne
        : path.dirname(resolvedOne);
      const autoCfg = path.join(cfgDir, 'dataverse-atlas.config.json');
      if (fs.existsSync(autoCfg)) policyConfig = JSON.parse(fs.readFileSync(autoCfg, 'utf8'));
    }
    let result;
    if (sources.length > 1) {
      const atlases = [];
      for (const s of sources) atlases.push(await buildSolutionAtlasFromPath(s, policyConfig));
      result = writeAtlasObject(mergeSolutionAtlases(atlases), out);
    } else {
      result = await writeSolutionAtlasFromPath(sources[0], out, policyConfig);
    }
    const { atlas, manifest, atlasPath } = result;
    console.log(`Built Dataverse Solution Atlas for "${atlas.solution.uniqueName}" (v${atlas.solution.version})`);
    if (atlas.portfolio) {
      console.log(`  Portfolio: ${atlas.portfolio.solutionCount} solutions, ${atlas.portfolio.collisionCount} cross-solution layer collisions`);
    }
    if (atlas.policyApplied) {
      console.log(`  Policy  : ${atlas.policyApplied.customRuleCount} custom rules, ${atlas.policyApplied.suppressedCount} suppressed, ${atlas.policyApplied.expiredSuppressionCount} expired`);
    }
    console.log(`  Nodes   : ${atlas.stats.nodeCount} (${JSON.stringify(atlas.stats.typeCounts)})`);
    console.log(`  Edges   : ${atlas.stats.edgeCount} (declared: ${atlas.stats.evidenceCounts.declared}, static_ref: ${atlas.stats.evidenceCounts.static_ref})`);
    console.log(`  Risks   : ${atlas.stats.riskSummary.total} (critical: ${atlas.stats.riskSummary.critical}, high: ${atlas.stats.riskSummary.high}, medium: ${atlas.stats.riskSummary.medium})`);
    console.log(`  ALM     : ${atlas.stats.riskSummary.almReadinessScore}/100 (${atlas.stats.riskSummary.grade})`);
    console.log(`  SHA-256 : ${manifest.atlas.sha256}`);
    console.log(`  Output  : ${atlasPath}`);
  } else if (cmd === 'fetch-live') {
    const atlas = await fetchLiveDataverseSolution({
      envUrl: flags.env,
      solutionName: flags.solution,
      useAzCli: Boolean(flags['use-az-cli']),
    });
    const out = flags.out || defaultOut;
    const { manifest, atlasPath } = writeAtlasObject(atlas, out);
    console.log(`Fetched live Dataverse solution "${atlas.solution.uniqueName}" from ${atlas.liveSource.envUrl}`);
    console.log(`  Nodes   : ${atlas.stats.nodeCount}`);
    console.log(`  Edges   : ${atlas.stats.edgeCount}`);
    console.log(`  Risks   : ${atlas.stats.riskSummary.total} (ALM ${atlas.stats.riskSummary.almReadinessScore}/100)`);
    console.log(`  SHA-256 : ${manifest.atlas.sha256}`);
    console.log(`  Output  : ${atlasPath}`);
  } else if (cmd === 'audit') {
    const engine = createAtlasEngine(flags.atlas || defaultAtlas);
    const report = engine.callTool('list_risk_findings', {});
    console.log(`ALM Readiness Audit: ${report.solution} — ${report.summary.almReadinessScore}/100 (${report.summary.grade})`);
    console.log(`Formula: ${report.summary.formula}\n`);
    for (const f of report.findings) {
      console.log(`[${f.severity.toUpperCase()}] ${f.ruleId} — ${f.title}`);
      console.log(`  Receipt     : ${f.receipt.file}:${f.receipt.line} (${f.receipt.evidenceType})`);
      console.log(`  Excerpt     : ${f.receipt.excerpt}`);
      console.log(`  Remediation : ${f.remediation}\n`);
    }
    if (flags['fail-on']) {
      const rank = { critical: 3, high: 2, medium: 1 };
      const threshold = rank[String(flags['fail-on']).toLowerCase()] || 3;
      const tripped = report.findings.some((f) => (rank[f.severity] || 0) >= threshold);
      if (tripped) process.exitCode = 2;
    }
  } else if (cmd === 'report') {
    const atlas = loadAtlasFile(flags.atlas || defaultAtlas);
    const fmt = String(flags.format || 'md').toLowerCase();
    let output;
    if (fmt === 'csv') output = exportAuditCsv(atlas);
    else if (fmt === 'sarif') output = exportAuditSarif(atlas);
    else if (fmt === 'html') output = exportExecutiveHtmlReport(atlas);
    else output = exportAuditMarkdown(atlas);
    if (flags.out) {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, output, 'utf8');
      console.log(`Wrote ${fmt.toUpperCase()} report to ${outPath}`);
    } else {
      console.log(output);
    }
  } else if (cmd === 'advisor') {
    const atlas = loadAtlasFile(flags.atlas || defaultAtlas);
    const health = computeHealthScore(atlas);
    const split = recommendSolutionSplit(atlas);
    if (String(flags.format || 'json').toLowerCase() === 'md') {
      console.log(formatSolutionSplitMarkdown(split, health));
    } else {
      console.log(JSON.stringify({ health, split }, null, 2));
    }
  } else if (cmd === 'whatif') {
    if (!flags.components) {
      throw new Error('Missing required flag --components <id1,id2,...>');
    }
    const atlas = loadAtlasFile(flags.atlas || defaultAtlas);
    const engine = createAtlasEngine(atlas);
    const requested = String(flags.components).split(',').map((s) => s.trim()).filter(Boolean);
    const resolvedIds = requested.map((r) => engine.resolveNode(r)?.id || r);
    const sim = simulateWhatIfChange(atlas, resolvedIds, Number(flags.depth) || 3);
    if (String(flags.format || 'json').toLowerCase() === 'md') {
      console.log(formatWhatIfMarkdown(sim));
    } else {
      console.log(JSON.stringify(sim, null, 2));
    }
  } else if (cmd === 'fix') {
    const engine = createAtlasEngine(flags.atlas || defaultAtlas);
    const res = engine.callTool('get_fix_recipe', {
      ruleId: flags.rule,
      component: flags.component,
    });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'diff') {
    if (!flags.base || !flags.target) {
      throw new Error('Missing required flags --base <v1.json> --target <v2.json>');
    }
    const baseAtlas = loadAtlasFile(flags.base);
    const targetAtlas = loadAtlasFile(flags.target);
    const report = diffAtlases(baseAtlas, targetAtlas);
    console.log(JSON.stringify(report, null, 2));
    if (flags['fail-on-new-risk'] && report.counts.newRisks > 0) {
      process.exitCode = 2;
    }
  } else if (cmd === 'impact') {
    if (!flags.component) {
      throw new Error('Missing required flag --component <id|name>');
    }
    const engine = createAtlasEngine(flags.atlas || defaultAtlas);
    const res = engine.callTool('analyze_blast_radius', {
      component: flags.component,
      maxDepth: Number(flags.depth) || 3,
    });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === 'mermaid') {
    const engine = createAtlasEngine(flags.atlas || defaultAtlas);
    const res = engine.callTool('export_mermaid_diagram', {
      focusComponent: flags.component,
      includeFields: Boolean(flags['include-fields']),
    });
    console.log(res.mermaid || JSON.stringify(res, null, 2));
  } else if (cmd === 'serve') {
    const port = Number(flags.port || 4180);
    const host = flags.host || '127.0.0.1';
    const server = createHttpServer({ atlasPath: flags.atlas || defaultAtlas, serveWeb: true });
    server.listen(port, host, () => {
      console.log(`Dataverse Solution Atlas Explorer: http://${host}:${port}/`);
      console.log(`Streamable HTTP MCP Endpoint     : http://${host}:${port}/mcp`);
      console.log(`Health Check                     : http://${host}:${port}/healthz`);
    });
  } else if (cmd === 'mcp') {
    startStdioServer({ atlasPath: flags.atlas || defaultAtlas });
  } else {
    printHelp();
  }
} catch (err) {
  console.error('Error:', err.message);
  process.exitCode = 1;
}
