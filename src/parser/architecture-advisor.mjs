/**
 * Pure runtime-agnostic Architecture Advisor for Dataverse Solution Atlas.
 * Runs identically in Browser, Node.js CLI, MCP Server, Cloudflare Workers, XrmToolBox & VS Code.
 *
 * Capabilities:
 *   1. detectCircularDependencies(atlas) — Tarjan SCC cycle detector on component graph
 *   2. computeHealthScore(atlas)         — Transparent 0-100 Architecture Health Score & Letter Grade (A+..F)
 *   3. recommendSolutionSplit(atlas)     — 4-Layer Monolith Breaker & Solution Refactoring Blueprint
 *   4. simulateWhatIfChange(atlas, ids)  — Multi-node What-If Change & Deprecation Simulator + Safe Tear-Down Order
 */

const SOLUTION_LAYERS = [
  {
    order: 1,
    key: 'core_data',
    suggestedName: '01_CoreDataModel',
    title: 'Layer 1 · Core Data Model',
    description: 'Owns Dataverse tables, columns, relationships, and schema definitions (zero dependencies on automation or UI).',
    types: new Set(['table', 'field']),
  },
  {
    order: 2,
    key: 'security_config',
    suggestedName: '02_SecurityAndConfig',
    title: 'Layer 2 · Security & Configuration',
    description: 'Owns Security Roles, Environment Variables, Connection References, and Service Endpoints.',
    types: new Set(['security_role', 'env_var', 'connection_reference', 'service_endpoint']),
  },
  {
    order: 3,
    key: 'automation_logic',
    suggestedName: '03_AutomationAndPlugins',
    title: 'Layer 3 · Automation & Pro-Dev Logic',
    description: 'Owns Plugin Assemblies/Steps, Custom APIs, Power Automate Cloud Flows, and Business Process Flows.',
    types: new Set(['plugin_step', 'plugin_code', 'custom_api', 'cloud_flow', 'bpf']),
  },
  {
    order: 4,
    key: 'apps_ux',
    suggestedName: '04_AppsAndUX',
    title: 'Layer 4 · Apps, Portals & Client UX',
    description: 'Owns Model-Driven Apps, Canvas Apps, Power Pages, Web Resources, PCF Controls, Ribbons, and Business Rules.',
    types: new Set(['app_module', 'canvas_app', 'power_page', 'web_resource', 'ribbon_command', 'pcf_control', 'business_rule']),
  },
];

const TEAM_OWNERS = [
  {
    key: 'pro_dev',
    label: 'Pro-Dev Engineering (C# / JS / PCF)',
    types: new Set(['plugin_step', 'plugin_code', 'custom_api', 'web_resource', 'pcf_control', 'ribbon_command']),
  },
  {
    key: 'automation_makers',
    label: 'Power Automate & Process Makers',
    types: new Set(['cloud_flow', 'bpf']),
  },
  {
    key: 'app_makers',
    label: 'Canvas / Model-Driven / Power Pages Makers',
    types: new Set(['canvas_app', 'app_module', 'power_page', 'business_rule']),
  },
  {
    key: 'data_architects',
    label: 'Dataverse Schema & Data Architects',
    types: new Set(['table', 'field']),
  },
  {
    key: 'security_alm',
    label: 'Security & ALM Administrators',
    types: new Set(['security_role', 'env_var', 'connection_reference', 'service_endpoint']),
  },
];

const TYPE_TO_LAYER = new Map();
for (const layer of SOLUTION_LAYERS) {
  for (const t of layer.types) TYPE_TO_LAYER.set(t, layer);
}

const TYPE_TO_TEAM = new Map();
for (const team of TEAM_OWNERS) {
  for (const t of team.types) TYPE_TO_TEAM.set(t, team);
}

function foldToComponentId(nodeId, nodesById) {
  if (nodeId.startsWith('field:')) {
    const tbl = `table:${nodeId.slice(6).split('.')[0]}`;
    if (nodesById.has(tbl)) return tbl;
  }
  return nodeId;
}

/**
 * Tarjan's Strongly Connected Components (O(V + E)) on the component-level directed graph.
 * Folds column edges up to their parent tables and ignores structural table->field containment.
 */
export function detectCircularDependencies(atlas) {
  const nodes = atlas?.nodes || [];
  const edges = atlas?.edges || [];
  const nodesById = new Map(nodes.map((n) => [n.id, n]));

  const adj = new Map(); // fromId -> Map<toId, edge>
  const componentIds = new Set();

  for (const n of nodes) {
    if (n.type === 'field') continue;
    componentIds.add(n.id);
    adj.set(n.id, new Map());
  }

  const selfLoops = [];
  const seenSelfLoop = new Set();

  for (const e of edges) {
    if (e.relation === 'contains_field') continue;
    const from = foldToComponentId(e.from, nodesById);
    const to = foldToComponentId(e.to, nodesById);
    if (!componentIds.has(from) || !componentIds.has(to)) continue;
    if (from === to) {
      // Self-loop (e.g. a flow invoking itself or a table lookup back to itself)
      if (!seenSelfLoop.has(`${from}|${e.relation}`) && e.relation !== 'lookup_to') {
        seenSelfLoop.add(`${from}|${e.relation}`);
        const n = nodesById.get(from);
        selfLoops.push({
          id: `cycle-self-${from}`,
          kind: 'self_loop',
          size: 1,
          nodes: [{ id: n.id, type: n.type, displayName: n.displayName }],
          path: [n.displayName, n.displayName],
          relations: [e.relation],
          receipt: e.receipt,
          summary: `Self-referential dependency on "${n.displayName}" via ${e.relation}.`,
        });
      }
      continue;
    }
    if (!adj.get(from).has(to)) {
      adj.get(from).set(to, e);
    }
  }

  // Tarjan SCC
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const stack = [];
  const onStack = new Set();
  const sccs = [];

  const sortedIds = [...componentIds].sort();

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adj.get(v)?.keys() || [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length >= 2) {
        sccs.push(comp.sort());
      }
    }
  }

  for (const id of sortedIds) {
    if (!indices.has(id)) strongConnect(id);
  }

  // Extract a concrete directed cycle path inside each SCC
  const cycles = [];
  sccs.forEach((scc, idx) => {
    const sccSet = new Set(scc);
    const start = scc[0];
    // BFS to find shortest closed cycle back to start inside sccSet
    const queue = [[start]];
    const visited = new Set([start]);
    let cyclePathIds = null;

    while (queue.length > 0 && !cyclePathIds) {
      const path = queue.shift();
      const last = path[path.length - 1];
      const nexts = [...(adj.get(last)?.keys() || [])].filter((t) => sccSet.has(t)).sort();
      for (const nxt of nexts) {
        if (nxt === start && path.length >= 2) {
          cyclePathIds = [...path, start];
          break;
        }
        if (!visited.has(nxt) && path.length < 8) {
          visited.add(nxt);
          queue.push([...path, nxt]);
        }
      }
    }

    const usedIds = cyclePathIds || [...scc, scc[0]];
    const relations = [];
    let firstReceipt = null;
    for (let i = 0; i < usedIds.length - 1; i++) {
      const edge = adj.get(usedIds[i])?.get(usedIds[i + 1]);
      if (edge) {
        relations.push(edge.relation);
        if (!firstReceipt) firstReceipt = edge.receipt;
      }
    }

    const cycleNodes = scc.map((id) => {
      const n = nodesById.get(id);
      return { id, type: n?.type || 'unknown', displayName: n?.displayName || id };
    });

    cycles.push({
      id: `cycle-scc-${idx + 1}`,
      kind: 'mutual_cycle',
      size: scc.length,
      nodes: cycleNodes,
      path: usedIds.map((id) => nodesById.get(id)?.displayName || id),
      pathIds: usedIds,
      relations,
      receipt: firstReceipt,
      summary: `Circular dependency cluster (${scc.length} components): ${usedIds
        .map((id) => nodesById.get(id)?.displayName || id)
        .join(' -> ')}`,
    });
  });

  const allCycles = [...cycles, ...selfLoops];
  return {
    cycleCount: allCycles.length,
    mutualCycleCount: cycles.length,
    selfLoopCount: selfLoops.length,
    cycles: allCycles,
  };
}

export function letterGradeForScore(score) {
  if (score >= 95) return 'A+';
  if (score >= 90) return 'A';
  if (score >= 85) return 'A-';
  if (score >= 80) return 'B+';
  if (score >= 70) return 'B';
  if (score >= 60) return 'C';
  if (score >= 45) return 'D';
  return 'F';
}

/**
 * Computes calibrated, size-normalized Architecture Health Score (0-100 + A+..F letter grade).
 * Normalizes penalty density by sqrt(nodeCount / 25) with smooth exponential decay so large
 * enterprise solutions (e.g., 1,900-node Microsoft CoE Core) receive a meaningful grade rather
 * than flooring immediately at 0/100.
 */
export function computeHealthScore(atlas) {
  const rs = atlas?.stats?.riskSummary || {
    critical: 0,
    high: 0,
    medium: 0,
    total: 0,
    almReadinessScore: 100,
    grade: 'Ready',
  };
  const circular = detectCircularDependencies(atlas);
  const nodeCount = Math.max(1, (atlas?.nodes || []).length);
  const scale = Math.max(1, Math.sqrt(Math.max(25, nodeCount) / 25));

  const crit = rs.critical || 0;
  const high = rs.high || 0;
  const med = rs.medium || 0;
  const cyclePenalty = Math.min(24, circular.cycleCount * 6);
  const rawPenalty = crit * 22 + high * 10 + med * 3.5 + cyclePenalty;
  const normalizedPenalty = rawPenalty / scale;

  const almScore = Number.isFinite(rs.almReadinessScore) ? rs.almReadinessScore : 100;
  const score =
    rawPenalty === 0
      ? 100
      : Math.max(5, Math.min(99, Math.round(100 * Math.exp(-normalizedPenalty / 150))));
  const letterGrade = letterGradeForScore(score);

  return {
    score,
    letterGrade,
    statusLabel: score >= 85 ? 'Healthy' : score >= 65 ? 'Needs Hardening' : 'High Risk',
    almReadinessScore: almScore,
    cyclePenalty,
    cycleCount: circular.cycleCount,
    scaleFactor: Number(scale.toFixed(2)),
    breakdown: {
      critical: crit,
      high,
      medium: med,
      cycles: circular.cycleCount,
    },
    formula: `round(100 * exp(-((crit*22 + high*10 + med*3.5 + cycles*6) / ${scale.toFixed(2)}) / 150))`,
  };
}

/**
 * Recommends how to split a monolithic solution into a clean 4-layer Dataverse architecture.
 */
export function recommendSolutionSplit(atlas) {
  const nodes = atlas?.nodes || [];
  const edges = atlas?.edges || [];
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const prefix = atlas?.solution?.uniqueName || 'Solution';

  const layerBuckets = SOLUTION_LAYERS.map((l) => ({
    order: l.order,
    key: l.key,
    suggestedSolutionName: `${prefix}_${l.suggestedName}`,
    title: l.title,
    description: l.description,
    components: [],
    typeCounts: {},
  }));
  const bucketByOrder = new Map(layerBuckets.map((b) => [b.order, b]));

  for (const n of nodes) {
    if (n.type === 'field') continue; // Fields travel with their owning table
    const layer = TYPE_TO_LAYER.get(n.type) || SOLUTION_LAYERS[3];
    const bucket = bucketByOrder.get(layer.order);
    bucket.components.push({
      id: n.id,
      type: n.type,
      displayName: n.displayName,
      riskCount: n.metrics?.riskCount || 0,
      impactCount: n.metrics?.directImpactCount || 0,
    });
    bucket.typeCounts[n.type] = (bucket.typeCounts[n.type] || 0) + 1;
  }

  for (const b of layerBuckets) {
    b.components.sort((a, b2) => b2.riskCount - a.riskCount || a.displayName.localeCompare(b2.displayName));
    b.componentCount = b.components.length;
  }

  // Analyze cross-layer edges: clean (higher layer -> lower layer) vs upward coupling (lower layer -> higher layer)
  const crossLayerEdges = [];
  const upwardViolations = [];
  const seenCross = new Set();

  for (const e of edges) {
    if (e.relation === 'contains_field') continue;
    const fromId = foldToComponentId(e.from, nodesById);
    const toId = foldToComponentId(e.to, nodesById);
    if (fromId === toId) continue;
    const fromNode = nodesById.get(fromId);
    const toNode = nodesById.get(toId);
    if (!fromNode || !toNode) continue;

    const fromLayer = TYPE_TO_LAYER.get(fromNode.type) || SOLUTION_LAYERS[3];
    const toLayer = TYPE_TO_LAYER.get(toNode.type) || SOLUTION_LAYERS[3];
    if (fromLayer.order === toLayer.order) continue;

    const key = `${fromId}|${toId}|${e.relation}`;
    if (seenCross.has(key)) continue;
    seenCross.add(key);

    const record = {
      fromId,
      fromName: fromNode.displayName,
      fromLayer: fromLayer.title,
      fromOrder: fromLayer.order,
      toId,
      toName: toNode.displayName,
      toLayer: toLayer.title,
      toOrder: toLayer.order,
      relation: e.relation,
      receipt: e.receipt,
      isUpwardViolation: fromLayer.order < toLayer.order,
    };
    crossLayerEdges.push(record);
    if (record.isUpwardViolation) {
      upwardViolations.push({
        ...record,
        guidance:
          e.relation === 'loads_web_resource'
            ? `Move Form XML customizations for "${fromNode.displayName}" into Layer 4 (${prefix}_04_AppsAndUX) with IncludeEntityMetadata=false so Layer 1 stays schema-pure.`
            : `Decouple "${fromNode.displayName}" (${fromLayer.title}) from higher-layer "${toNode.displayName}" (${toLayer.title}) before splitting solutions.`,
      });
    }
  }

  const circular = detectCircularDependencies(atlas);
  const nonEmptyLayers = layerBuckets.filter((b) => b.componentCount > 0);
  const shouldSplit = nonEmptyLayers.length >= 2 && nodes.filter((n) => n.type !== 'field').length >= 6;

  return {
    solutionName: prefix,
    shouldSplit,
    recommendedDeploymentOrder: nonEmptyLayers.map((b) => b.suggestedSolutionName),
    layers: layerBuckets,
    crossLayerEdgeCount: crossLayerEdges.length,
    upwardViolationCount: upwardViolations.length,
    upwardViolations: upwardViolations.slice(0, 40),
    circularDependencies: circular,
  };
}

export function formatSolutionSplitMarkdown(splitPlan, health) {
  const lines = [
    `# Solution Modularization & Split Blueprint — ${splitPlan.solutionName}`,
    '',
    `- **Architecture Health Score:** **${health.score}/100 (Grade ${health.letterGrade})**`,
    `- **Recommended Managed Deployment Sequence:** ${splitPlan.recommendedDeploymentOrder.map((s) => `\`${s}\``).join(' → ') || 'Single Solution'}`,
    `- **Circular Dependencies:** ${splitPlan.circularDependencies.cycleCount} · **Upward Layer Couplings:** ${splitPlan.upwardViolationCount}`,
    '',
    '## Proposed 4-Layer Solution Breakdown',
    '',
  ];

  for (const l of splitPlan.layers) {
    if (l.componentCount === 0) continue;
    lines.push(`### ${l.title} — \`${l.suggestedSolutionName}\` (${l.componentCount} components)`);
    lines.push(`_${l.description}_`);
    for (const c of l.components.slice(0, 20)) {
      lines.push(`- [ ] \`${c.type}\` **${c.displayName}**${c.riskCount ? ` (${c.riskCount} risks)` : ''}`);
    }
    if (l.components.length > 20) {
      lines.push(`- _…and ${l.components.length - 20} more components_`);
    }
    lines.push('');
  }

  if (splitPlan.upwardViolationCount > 0) {
    lines.push('## Upward Layer Couplings to Decouple First');
    for (const v of splitPlan.upwardViolations.slice(0, 15)) {
      lines.push(`- **${v.fromName}** → **${v.toName}** (\`${v.relation}\`): ${v.guidance}`);
    }
    lines.push('');
  }

  if (splitPlan.circularDependencies.cycleCount > 0) {
    lines.push('## Circular Dependencies to Break');
    for (const c of splitPlan.circularDependencies.cycles) {
      lines.push(`- ${c.summary}`);
    }
    lines.push('');
  }

  lines.push('_Generated by [Dataverse Solution Atlas](https://dataverse-solution-atlas.web.app/)_');
  return lines.join('\n');
}

/**
 * Multi-Node "What-If" Change & Deprecation Simulator.
 * Given 1..N component IDs to modify or deprecate, returns:
 *   - Combined impacted components & edges
 *   - Team-grouped impact checklist
 *   - Safe Tear-Down / Deprecation sequence (highest consumer layer -> schema layer)
 */
export function simulateWhatIfChange(atlas, targetIds = [], maxDepth = 3) {
  const nodes = atlas?.nodes || [];
  const edges = atlas?.edges || [];
  const nodesById = new Map(nodes.map((n) => [n.id, n]));

  const validTargets = [...new Set((targetIds || []).filter((id) => nodesById.has(id)))];
  if (validTargets.length === 0) {
    return {
      targets: [],
      totalImpacted: 0,
      impactedNodeIds: [],
      impactedEdgeIds: [],
      teamGroups: [],
      safeTeardownOrder: [],
      relatedRisks: [],
    };
  }

  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push({ target: e.to, direction: 'outbound', edge: e });
    adj.get(e.to).push({ target: e.from, direction: 'inbound', edge: e });
  }

  const targetSet = new Set(validTargets);
  const bestHit = new Map(); // nodeId -> { node, depth, viaTarget, viaRelation, viaDirection, receipt }
  const impactedEdgeIds = new Set();

  for (const startId of validTargets) {
    const visited = new Map([[startId, 0]]);
    const queue = [{ id: startId, depth: 0 }];

    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur.depth >= maxDepth) continue;
      for (const nb of adj.get(cur.id) || []) {
        if (
          startId.startsWith('field:') &&
          cur.id.startsWith('table:') &&
          nb.edge.relation === 'contains_field' &&
          nb.target !== startId
        ) {
          continue;
        }
        impactedEdgeIds.add(nb.edge.id);
        if (!visited.has(nb.target)) {
          const nextDepth = cur.depth + 1;
          visited.set(nb.target, nextDepth);
          const node = nodesById.get(nb.target);
          if (node && !targetSet.has(nb.target)) {
            const prev = bestHit.get(nb.target);
            if (!prev || nextDepth < prev.depth) {
              bestHit.set(nb.target, {
                id: node.id,
                urn: node.urn,
                type: node.type,
                displayName: node.displayName,
                depth: nextDepth,
                viaTarget: startId,
                viaRelation: nb.edge.relation,
                viaDirection: nb.direction,
                receipt: nb.edge.receipt,
                layerOrder: (TYPE_TO_LAYER.get(node.type) || SOLUTION_LAYERS[3]).order,
              });
            }
          }
          queue.push({ id: nb.target, depth: nextDepth });
        }
      }
    }
  }

  const impactedItems = [...bestHit.values()].sort((a, b) => a.depth - b.depth || a.displayName.localeCompare(b.displayName));

  // Group by Team Owner
  const teamMap = new Map(
    TEAM_OWNERS.map((t) => [t.key, { key: t.key, label: t.label, items: [] }])
  );
  for (const item of impactedItems) {
    const team = TYPE_TO_TEAM.get(item.type) || TEAM_OWNERS[0];
    teamMap.get(team.key).items.push(item);
  }
  const teamGroups = [...teamMap.values()].filter((g) => g.items.length > 0);

  // Safe Tear-Down Sequence: Layer 4 (Apps & UX) -> Layer 3 (Automation) -> Layer 2 (Config/Security) -> Layer 1 (Schema) -> Targets last
  const teardownSteps = [];
  for (const layerOrder of [4, 3, 2, 1]) {
    const layer = SOLUTION_LAYERS.find((l) => l.order === layerOrder);
    const items = impactedItems.filter((it) => it.layerOrder === layerOrder);
    if (items.length > 0) {
      teardownSteps.push({
        step: teardownSteps.length + 1,
        phase: `Decouple ${layer.title}`,
        rationale: `Update or remove references in ${layer.title} first to prevent Dataverse DependentComponents errors.`,
        components: items.map((i) => ({ id: i.id, type: i.type, displayName: i.displayName, depth: i.depth })),
      });
    }
  }
  teardownSteps.push({
    step: teardownSteps.length + 1,
    phase: 'Apply Target Change / Deprecation',
    rationale: 'Once all upstream/downstream consumers above are updated, safely modify or remove the target component(s).',
    components: validTargets.map((id) => {
      const n = nodesById.get(id);
      return { id: n.id, type: n.type, displayName: n.displayName, depth: 0 };
    }),
  });

  const allTouchedIds = new Set([...validTargets, ...impactedItems.map((i) => i.id)]);
  const relatedRisks = (atlas.risks || []).filter((r) => allTouchedIds.has(r.componentId));

  return {
    solution: atlas.solution?.uniqueName || 'Solution',
    maxDepth,
    targets: validTargets.map((id) => {
      const n = nodesById.get(id);
      return { id: n.id, urn: n.urn, type: n.type, displayName: n.displayName };
    }),
    totalImpacted: impactedItems.length,
    impactedNodeIds: impactedItems.map((i) => i.id),
    impactedEdgeIds: [...impactedEdgeIds].sort(),
    impactedItems,
    teamGroups,
    safeTeardownOrder: teardownSteps,
    relatedRisks,
  };
}

export function formatWhatIfMarkdown(sim) {
  const targetNames = sim.targets.map((t) => `\`${t.displayName}\` (${t.type})`).join(', ');
  const lines = [
    `# What-If Change & Deprecation Impact Brief — ${sim.solution}`,
    '',
    `- **Planned Change Targets (${sim.targets.length}):** ${targetNames || 'None'}`,
    `- **Total Blast Radius:** **${sim.totalImpacted}** impacted component(s) within ${sim.maxDepth} hops · **${sim.relatedRisks.length}** existing risk finding(s) in blast zone`,
    '',
    '## Team Sign-Off Checklist',
    '',
  ];

  for (const tg of sim.teamGroups) {
    lines.push(`### ${tg.label} (${tg.items.length})`);
    for (const item of tg.items) {
      const loc = item.receipt ? ` · \`${item.receipt.file}:${item.receipt.line}\`` : '';
      lines.push(`- [ ] \`${item.type}\` **${item.displayName}** (hop ${item.depth}, via \`${item.viaRelation}\`${loc})`);
    }
    lines.push('');
  }

  lines.push('## Safe Tear-Down / Deployment Order', '');
  for (const s of sim.safeTeardownOrder) {
    lines.push(`${s.step}. **${s.phase}** — ${s.rationale}`);
    lines.push(`   - Components: ${s.components.map((c) => `\`${c.displayName}\``).join(', ')}`);
  }

  lines.push('', '_Generated by [Dataverse Solution Atlas](https://dataverse-solution-atlas.web.app/) What-If Change Simulator_');
  return lines.join('\n');
}
