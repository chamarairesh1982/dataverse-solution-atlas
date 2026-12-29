/**
 * Pure runtime-agnostic read-only query & analysis engine for Dataverse Solution Atlas.
 * Zero Node built-ins (runs identically in Node.js 22+ and Cloudflare Workers V8 isolates).
 */

import { buildFixRecipe } from './parser/fix-recipes.mjs';
import {
  computeHealthScore,
  formatWhatIfMarkdown,
  recommendSolutionSplit,
  simulateWhatIfChange,
} from './parser/architecture-advisor.mjs';

const MAX_RESPONSE_BYTES = 60 * 1024;
const UTF8 = new TextEncoder();

function clampOutput(payload) {
  const json = JSON.stringify(payload);
  if (UTF8.encode(json).byteLength <= MAX_RESPONSE_BYTES) return payload;
  return {
    truncated: true,
    note: 'Output exceeded 60 KiB safety bound; narrow filters or lower limit.',
    preview: json.slice(0, 4000),
  };
}

export function computeBlastRadiusCore(nodesById, edges, startId, maxDepth = 3) {
  if (!nodesById.has(startId)) return null;

  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push({ target: e.to, direction: 'outbound', edge: e });
    adj.get(e.to).push({ target: e.from, direction: 'inbound', edge: e });
  }

  const visited = new Map([[startId, 0]]);
  const queue = [{ id: startId, depth: 0 }];
  const impactedNodes = [];
  const impactedEdges = new Map();

  while (queue.length > 0) {
    const current = queue.shift();
    if (current.depth >= maxDepth) continue;
    const neighbors = adj.get(current.id) || [];
    for (const nb of neighbors) {
      if (
        startId.startsWith('field:') &&
        current.id.startsWith('table:') &&
        nb.edge.relation === 'contains_field' &&
        nb.target !== startId
      ) {
        continue;
      }
      impactedEdges.set(nb.edge.id, nb.edge);
      if (!visited.has(nb.target)) {
        const nextDepth = current.depth + 1;
        visited.set(nb.target, nextDepth);
        const node = nodesById.get(nb.target);
        if (node) {
          impactedNodes.push({
            id: node.id,
            urn: node.urn,
            type: node.type,
            displayName: node.displayName,
            layer: node.layer,
            depth: nextDepth,
            viaRelation: nb.edge.relation,
            viaDirection: nb.direction,
            receipt: nb.edge.receipt,
          });
        }
        queue.push({ id: nb.target, depth: nextDepth });
      }
    }
  }

  impactedNodes.sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));

  return {
    rootId: startId,
    maxDepth,
    impactedCount: impactedNodes.length,
    impactedNodes,
    impactedEdgeIds: [...impactedEdges.keys()].sort(),
  };
}

export function createAtlasEngineFromData(atlas) {
  const nodesById = new Map(atlas.nodes.map((n) => [n.id, n]));
  const nodesByUrn = new Map(atlas.nodes.map((n) => [n.urn, n]));

  function resolveNode(idOrUrn) {
    if (!idOrUrn || typeof idOrUrn !== 'string') return null;
    const raw = idOrUrn.trim();
    if (nodesById.has(raw)) return nodesById.get(raw);
    if (nodesByUrn.has(raw)) return nodesByUrn.get(raw);
    const lower = raw.toLowerCase();
    for (const n of atlas.nodes) {
      if (n.id.toLowerCase() === lower || n.name.toLowerCase() === lower) return n;
    }
    return null;
  }

  const tools = [
    {
      name: 'solution_overview',
      description: 'Return verified solution metadata, component counts across all 18 Dataverse & Power Platform types, evidence breakdown (declared vs static_ref), compiled .dll assembly disclosure, and ALM readiness score.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'search_components',
      description: 'Search Dataverse tables, fields, plugin steps, C# plugins, cloud flows, BPFs, custom APIs, ribbon commands, PCF controls, web resources, env vars, and security roles.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring to match against ID, URN, logical name, or display name.' },
          type: {
            type: 'string',
            enum: [
              'table',
              'field',
              'plugin_step',
              'plugin_code',
              'cloud_flow',
              'bpf',
              'custom_api',
              'ribbon_command',
              'pcf_control',
              'business_rule',
              'web_resource',
              'app_module',
              'canvas_app',
              'power_page',
              'connection_reference',
              'service_endpoint',
              'env_var',
              'security_role',
            ],
          },
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'get_component_dossier',
      description: 'Return full metadata, inbound/outbound citation-pinned dependencies, and risk findings for any component ID, URN, or logical name.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          component: { type: 'string', description: 'Component ID (e.g. "table:opportunity", "custom_api:contoso_approvediscount"), URN, or logical name.' },
        },
        required: ['component'],
        additionalProperties: false,
      },
    },
    {
      name: 'analyze_blast_radius',
      description: 'Compute upstream and downstream impact when modifying any Dataverse table, field, plugin, flow, BPF, Custom API, PCF control, or web resource, with exact file:line receipts.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          component: { type: 'string', description: 'Component ID, URN, or logical name to analyze.' },
          maxDepth: { type: 'integer', minimum: 1, maximum: 4, default: 3 },
        },
        required: ['component'],
        additionalProperties: false,
      },
    },
    {
      name: 'list_risk_findings',
      description: 'List ALM, performance, hardcoded-validation, ribbon-orphan, Custom API, and deprecation findings with exact file:line receipts and remediation guidance.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'high', 'medium'] },
          category: { type: 'string', enum: ['alm', 'performance', 'maintainability', 'deprecation'] },
          ruleId: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'trace_field_usage',
      description: 'Trace every plugin step, C# plugin, Power Automate flow, BPF stage, PCF control, and JS web resource that reads, writes, renders, or filters on a specific Dataverse column.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          field: { type: 'string', description: 'Table.column logical name (e.g. "opportunity.discountpercentage" or "creditlimit").' },
        },
        required: ['field'],
        additionalProperties: false,
      },
    },
    {
      name: 'export_mermaid_diagram',
      description: 'Generate a clean Mermaid flowchart of the solution architecture (optionally scoped to a single table or component blast radius).',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          focusComponent: { type: 'string', description: 'Optional component ID/name to scope the diagram to its blast radius.' },
          includeFields: { type: 'boolean', default: false },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'check_alm_readiness',
      description: 'Evaluate Dev -> Test -> Prod ALM promotion readiness, listing blocking findings (hardcoded GUIDs, environment URLs, ribbon orphans, unmanaged risks) and transparent score formula.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'get_fix_recipe',
      description: 'Return context-aware Before/After Dynamics 365 code fix recipes and a grounded AI refactor prompt for a specific finding ID, rule ID, or component.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          findingId: { type: 'string', description: 'Exact finding ID (e.g. "risk-001-...").' },
          ruleId: { type: 'string', description: 'Rule ID (e.g. "COLUMNSET_ALL_COLUMNS", "HARDCODED_ENVIRONMENT_URL").' },
          component: { type: 'string', description: 'Optional component ID/name to filter recipes.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'get_architecture_health',
      description: 'Compute the 0-100 Architecture Health Score (Grade A+..F), Tarjan circular dependency clusters, upward layer couplings, and 4-layer Monolith Breaker solution split blueprint.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'simulate_what_if_change',
      description: 'Simulate modifying or deprecating 1..N Dynamics 365 components at once; returns team-grouped sign-off checklists, safe tear-down order, and a CAB/Jira Markdown brief.',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          components: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: 12,
            description: 'List of component IDs, URNs, or logical names planned for modification or deprecation.',
          },
          maxDepth: { type: 'integer', minimum: 1, maximum: 4, default: 3 },
        },
        required: ['components'],
        additionalProperties: false,
      },
    },
  ];

  function callTool(name, args = {}) {
    switch (name) {
      case 'solution_overview': {
        const dllCount = atlas.stats.compiledAssemblyCount || 0;
        const dllNote =
          dllCount > 0
            ? ` Detected ${dllCount} compiled plugin ${dllCount === 1 ? 'assembly' : 'assemblies'} (*.dll) without C# source: ${(atlas.stats.compiledAssemblies || []).join(', ')}.`
            : '';
        return clampOutput({
          solution: atlas.solution,
          stats: atlas.stats,
          scopeDisclosure:
            'Reflects only artifacts present in the solution package (or live Web API v9.2 metadata). Runtime Dataverse data and compiled .dll bodies without C# source are outside static C# rule scope.' +
            dllNote,
        });
      }

      case 'search_components': {
        const q = String(args.query || '').trim().toLowerCase();
        const typeFilter = args.type || null;
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
        const matches = atlas.nodes
          .filter((n) => {
            if (typeFilter && n.type !== typeFilter) return false;
            if (!q) return true;
            return (
              n.id.toLowerCase().includes(q) ||
              n.urn.toLowerCase().includes(q) ||
              n.name.toLowerCase().includes(q) ||
              n.displayName.toLowerCase().includes(q)
            );
          })
          .slice(0, limit)
          .map((n) => ({
            id: n.id,
            urn: n.urn,
            type: n.type,
            displayName: n.displayName,
            layer: n.layer,
            metrics: n.metrics,
            primaryReceipt: n.receipts?.[0] || null,
          }));
        return clampOutput({
          query: q || null,
          type: typeFilter,
          count: matches.length,
          matches,
        });
      }

      case 'get_component_dossier': {
        const node = resolveNode(args.component);
        if (!node) {
          return {
            found: false,
            requested: args.component,
            message: `Component "${args.component}" was not found in solution "${atlas.solution.uniqueName}". Use search_components to inspect indexed components.`,
          };
        }
        const outbound = atlas.edges.filter((e) => e.from === node.id);
        const inbound = atlas.edges.filter((e) => e.to === node.id);
        const risks = atlas.risks.filter((r) => r.componentId === node.id);
        return clampOutput({
          found: true,
          component: node,
          inboundEdges: inbound,
          outboundEdges: outbound,
          risks,
        });
      }

      case 'analyze_blast_radius': {
        const node = resolveNode(args.component);
        if (!node) {
          return {
            found: false,
            requested: args.component,
            message: `Component "${args.component}" not found in "${atlas.solution.uniqueName}".`,
          };
        }
        const depth = Math.min(Math.max(Number(args.maxDepth) || 3, 1), 4);
        const blast = computeBlastRadiusCore(nodesById, atlas.edges, node.id, depth);
        const impactedIds = new Set([node.id, ...blast.impactedNodes.map((n) => n.id)]);
        const relatedRisks = atlas.risks.filter((r) => impactedIds.has(r.componentId));
        return clampOutput({
          found: true,
          root: { id: node.id, urn: node.urn, type: node.type, displayName: node.displayName },
          ...blast,
          relatedRiskCount: relatedRisks.length,
          relatedRisks,
        });
      }

      case 'list_risk_findings': {
        let filtered = atlas.risks;
        if (args.severity) filtered = filtered.filter((r) => r.severity === args.severity);
        if (args.category) filtered = filtered.filter((r) => r.category === args.category);
        if (args.ruleId) filtered = filtered.filter((r) => r.ruleId.toLowerCase() === String(args.ruleId).toLowerCase());
        return clampOutput({
          solution: atlas.solution.uniqueName,
          summary: atlas.stats.riskSummary,
          count: filtered.length,
          findings: filtered,
        });
      }

      case 'trace_field_usage': {
        const q = String(args.field || '').trim().toLowerCase();
        const matchingFields = atlas.nodes.filter(
          (n) =>
            n.type === 'field' &&
            (n.id.toLowerCase() === q ||
              n.name.toLowerCase() === q ||
              n.metadata?.logicalName?.toLowerCase() === q)
        );
        if (matchingFields.length === 0) {
          return {
            found: false,
            requested: args.field,
            message: `No Dataverse column matching "${args.field}" was found in the unpacked Entity metadata.`,
          };
        }
        const traces = matchingFields.map((fieldNode) => {
          const references = atlas.edges
            .filter((e) => (e.to === fieldNode.id || e.from === fieldNode.id) && e.relation !== 'contains_field')
            .map((e) => {
              const otherId = e.from === fieldNode.id ? e.to : e.from;
              const other = nodesById.get(otherId);
              return {
                componentId: otherId,
                componentType: other?.type || 'unknown',
                componentName: other?.displayName || otherId,
                relation: e.relation,
                evidenceType: e.evidenceType,
                receipt: e.receipt,
              };
            });
          return {
            field: {
              id: fieldNode.id,
              urn: fieldNode.urn,
              table: fieldNode.metadata.table,
              logicalName: fieldNode.metadata.logicalName,
              dataType: fieldNode.metadata.dataType,
            },
            usageCount: references.length,
            usages: references,
          };
        });
        return clampOutput({ found: true, traces });
      }

      case 'export_mermaid_diagram': {
        const includeFields = Boolean(args.includeFields);
        let allowedNodeIds = null;
        if (args.focusComponent) {
          const root = resolveNode(args.focusComponent);
          if (!root) {
            return { found: false, message: `Component "${args.focusComponent}" not found.` };
          }
          const blast = computeBlastRadiusCore(nodesById, atlas.edges, root.id, 3);
          allowedNodeIds = new Set([root.id, ...blast.impactedNodes.map((n) => n.id)]);
        }

        const safeId = (id) => id.replace(/[^a-zA-Z0-9_]/g, '_');
        const safeLabel = (s) => String(s).replace(/"/g, "'");
        const lines = ['flowchart LR'];

        const selectedNodes = atlas.nodes.filter((n) => {
          if (!includeFields && n.type === 'field' && n.id !== args.focusComponent) return false;
          if (allowedNodeIds && !allowedNodeIds.has(n.id)) return false;
          return true;
        });
        const selectedSet = new Set(selectedNodes.map((n) => n.id));

        for (const n of selectedNodes) {
          const badge = n.metrics.riskCount > 0 ? ` [${n.metrics.riskCount} ${n.metrics.riskCount === 1 ? 'risk' : 'risks'}]` : '';
          lines.push(`  ${safeId(n.id)}["${safeLabel(n.displayName)}${badge}"]`);
        }
        const seenPairs = new Set();
        for (const e of atlas.edges) {
          let from = e.from;
          let to = e.to;
          if (!includeFields) {
            if (!selectedSet.has(from) && from.startsWith('field:')) from = `table:${from.slice(6).split('.')[0]}`;
            if (!selectedSet.has(to) && to.startsWith('field:')) to = `table:${to.slice(6).split('.')[0]}`;
          }
          if (!selectedSet.has(from) || !selectedSet.has(to) || from === to) continue;
          const pairKey = `${from}->${to}:${e.evidenceType}:${e.label}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const arrow = e.evidenceType === 'declared' ? '-->' : '-.->';
          lines.push(`  ${safeId(from)} ${arrow}|"${safeLabel(e.label)}"| ${safeId(to)}`);
        }
        return clampOutput({
          solution: atlas.solution.uniqueName,
          nodeCount: selectedNodes.length,
          mermaid: lines.join('\n'),
        });
      }

      case 'check_alm_readiness': {
        const blockers = atlas.risks.filter((r) => r.severity === 'critical' || r.category === 'alm');
        return clampOutput({
          solution: atlas.solution.uniqueName,
          version: atlas.solution.version,
          managed: atlas.solution.managed,
          readiness: atlas.stats.riskSummary,
          managedPackagingNote: atlas.solution.managed
            ? 'Solution manifest is Managed (recommended for Test/Prod).'
            : 'Solution manifest is Unmanaged (expected for Dev source control; export as Managed for downstream Test/Prod promotion).',
          blockerCount: blockers.length,
          blockers,
        });
      }

      case 'get_fix_recipe': {
        let matches = atlas.risks || [];
        if (args.findingId) {
          matches = matches.filter((r) => r.id.toLowerCase() === String(args.findingId).toLowerCase());
        }
        if (args.ruleId) {
          matches = matches.filter((r) => r.ruleId.toLowerCase() === String(args.ruleId).toLowerCase());
        }
        if (args.component) {
          const resolved = resolveNode(args.component);
          const cid = resolved ? resolved.id : String(args.component);
          matches = matches.filter((r) => r.componentId === cid);
        }
        const recipes = matches.slice(0, 10).map((f) => buildFixRecipe(f, atlas));
        return clampOutput({
          solution: atlas.solution.uniqueName,
          count: recipes.length,
          recipes,
        });
      }

      case 'get_architecture_health': {
        const health = computeHealthScore(atlas);
        const splitPlan = recommendSolutionSplit(atlas);
        return clampOutput({
          solution: atlas.solution.uniqueName,
          health,
          circularDependencies: splitPlan.circularDependencies,
          shouldSplit: splitPlan.shouldSplit,
          recommendedDeploymentOrder: splitPlan.recommendedDeploymentOrder,
          upwardViolationCount: splitPlan.upwardViolationCount,
          upwardViolations: splitPlan.upwardViolations.slice(0, 15),
          layers: splitPlan.layers.map((l) => ({
            order: l.order,
            suggestedSolutionName: l.suggestedSolutionName,
            title: l.title,
            componentCount: l.componentCount,
            typeCounts: l.typeCounts,
          })),
        });
      }

      case 'simulate_what_if_change': {
        const rawList = Array.isArray(args.components) ? args.components : [];
        const resolvedIds = [];
        const unresolved = [];
        for (const item of rawList) {
          const node = resolveNode(item);
          if (node) resolvedIds.push(node.id);
          else unresolved.push(item);
        }
        const depth = Math.min(Math.max(Number(args.maxDepth) || 3, 1), 4);
        const simulation = simulateWhatIfChange(atlas, resolvedIds, depth);
        return clampOutput({
          solution: simulation.solution,
          maxDepth: simulation.maxDepth,
          targets: simulation.targets,
          unresolved,
          totalImpacted: simulation.totalImpacted,
          teamGroups: simulation.teamGroups.map((g) => ({
            key: g.key,
            label: g.label,
            count: g.items.length,
            items: g.items.slice(0, 20).map((it) => ({
              id: it.id,
              type: it.type,
              displayName: it.displayName,
              depth: it.depth,
              viaRelation: it.viaRelation,
            })),
          })),
          safeTeardownOrder: simulation.safeTeardownOrder.map((s) => ({
            step: s.step,
            phase: s.phase,
            rationale: s.rationale,
            componentCount: s.components.length,
            components: s.components.slice(0, 20).map((c) => c.displayName),
          })),
          relatedRiskCount: simulation.relatedRisks.length,
          markdownBrief: formatWhatIfMarkdown(simulation).slice(0, 12000),
        });
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  return {
    atlas,
    listTools: () => tools,
    callTool,
    resolveNode,
  };
}
