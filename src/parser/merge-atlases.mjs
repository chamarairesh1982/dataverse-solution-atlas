/**
 * Pure runtime-agnostic Multi-Solution Portfolio & Managed Layer-Conflict Mapper.
 * Merges 2+ Solution Atlases into one cross-solution graph and flags active-layer
 * ownership collisions whenever multiple solutions modify the same component.
 */

const HIGH_RISK_COLLISION_TYPES = new Set([
  'plugin_step',
  'plugin_code',
  'web_resource',
  'ribbon_command',
  'business_rule',
  'custom_api',
  'pcf_control',
]);

export function mergeSolutionAtlases(atlases) {
  if (!Array.isArray(atlases) || atlases.length === 0) {
    throw new Error('mergeSolutionAtlases requires at least one atlas.');
  }
  if (atlases.length === 1) return atlases[0];

  const nodeMap = new Map();
  const edgeMap = new Map();
  const risks = [];
  const solutions = [];

  for (const atlas of atlases) {
    const solName = atlas.solution?.uniqueName || 'UnnamedSolution';
    solutions.push({
      uniqueName: solName,
      displayName: atlas.solution?.displayName || solName,
      version: atlas.solution?.version || '0.0.0.0',
      managed: Boolean(atlas.solution?.managed),
      nodeCount: atlas.nodes.length,
      riskCount: atlas.risks.length,
    });

    for (const n of atlas.nodes) {
      if (!nodeMap.has(n.id)) {
        nodeMap.set(n.id, {
          ...n,
          solutions: [solName],
          receipts: [...(n.receipts || []).map((r) => ({ ...r, solution: solName }))],
        });
      } else {
        const existing = nodeMap.get(n.id);
        if (!existing.solutions.includes(solName)) {
          existing.solutions.push(solName);
        }
        existing.receipts.push(...(n.receipts || []).map((r) => ({ ...r, solution: solName })));
      }
    }

    for (const e of atlas.edges) {
      const taggedId = `${solName}::${e.id}`;
      if (!edgeMap.has(taggedId)) {
        edgeMap.set(taggedId, {
          ...e,
          id: taggedId,
          solution: solName,
        });
      }
    }

    for (const r of atlas.risks) {
      risks.push({
        ...r,
        id: `${solName}-${r.id}`,
        solution: solName,
      });
    }
  }

  // Detect Cross-Solution Layer Collisions
  const collisions = [];
  let seq = 1;
  for (const node of nodeMap.values()) {
    if (node.solutions.length < 2) continue;
    const severity = HIGH_RISK_COLLISION_TYPES.has(node.type) ? 'high' : 'medium';
    const primaryReceipt = node.receipts[0] || {
      file: 'Other/Solution.xml',
      line: 1,
      excerpt: node.id,
      evidenceType: 'declared',
    };
    const collision = {
      componentId: node.id,
      urn: node.urn,
      type: node.type,
      displayName: node.displayName,
      severity,
      solutions: [...node.solutions],
      receipts: node.receipts.slice(0, 4),
    };
    collisions.push(collision);

    risks.push({
      id: `portfolio-collision-${String(seq++).padStart(3, '0')}`,
      ruleId: 'CROSS_SOLUTION_LAYER_COLLISION',
      title: `Cross-solution layer overlap on ${node.type.replace('_', ' ')} "${node.displayName}" (${node.solutions.join(' + ')})`,
      severity,
      category: 'alm',
      componentId: node.id,
      solution: node.solutions.join(' + '),
      summary: `Multiple solutions (${node.solutions.join(', ')}) include or modify "${node.id}". Overlapping managed/unmanaged layers cause unpredictable last-wins behavior and uninstall blockers in Test/Production.`,
      remediation: 'Assign single-solution ownership (Core Schema owns entity metadata; feature solutions carry only segmented subcomponents).',
      receipt: primaryReceipt,
    });
  }

  const sevRank = { critical: 0, high: 1, medium: 2 };
  risks.sort(
    (a, b) =>
      (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) ||
      String(a.receipt?.file || '').localeCompare(String(b.receipt?.file || '')) ||
      (a.receipt?.line || 0) - (b.receipt?.line || 0)
  );

  const edges = [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  const riskCounts = new Map();
  const inDegree = new Map();
  const outDegree = new Map();
  for (const e of edges) {
    outDegree.set(e.from, (outDegree.get(e.from) || 0) + 1);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }
  for (const r of risks) {
    riskCounts.set(r.componentId, (riskCounts.get(r.componentId) || 0) + 1);
  }

  const nodes = [...nodeMap.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => ({
      ...n,
      metrics: {
        ...(n.metrics || {}),
        inDegree: inDegree.get(n.id) || 0,
        outDegree: outDegree.get(n.id) || 0,
        riskCount: riskCounts.get(n.id) || 0,
      },
    }));

  const typeCounts = {};
  for (const n of nodes) typeCounts[n.type] = (typeCounts[n.type] || 0) + 1;

  const critical = risks.filter((r) => r.severity === 'critical').length;
  const high = risks.filter((r) => r.severity === 'high').length;
  const medium = risks.filter((r) => r.severity === 'medium').length;
  const almReadinessScore = Math.max(0, 100 - (critical * 18 + high * 10 + medium * 5));

  return {
    schemaVersion: 5,
    generator: 'dataverse-solution-atlas/0.5.0',
    solution: {
      uniqueName: solutions.map((s) => s.uniqueName).join('+'),
      displayName: `Portfolio (${solutions.length} Solutions: ${solutions.map((s) => s.uniqueName).join(' + ')})`,
      version: solutions.map((s) => s.version).join(' / '),
      managed: solutions.every((s) => s.managed),
      publisher: 'Multi-Solution Portfolio',
      customizationPrefix: '',
    },
    portfolio: {
      solutionCount: solutions.length,
      solutions,
      collisionCount: collisions.length,
      collisions,
    },
    stats: {
      sourceFilesScanned: atlases.reduce((acc, a) => acc + (a.stats?.sourceFilesScanned || 0), 0),
      nodeCount: nodes.length,
      edgeCount: edges.length,
      typeCounts,
      evidenceCounts: {
        declared: edges.filter((e) => e.evidenceType === 'declared').length,
        static_ref: edges.filter((e) => e.evidenceType === 'static_ref').length,
      },
      riskSummary: {
        total: risks.length,
        critical,
        high,
        medium,
        almReadinessScore,
        formula: 'max(0, 100 - (critical * 18 + high * 10 + medium * 5))',
        grade:
          almReadinessScore >= 85
            ? 'Ready'
            : almReadinessScore >= 60
              ? 'Needs Hardening'
              : 'Blocked for Prod ALM',
      },
    },
    nodes,
    edges,
    risks,
  };
}
