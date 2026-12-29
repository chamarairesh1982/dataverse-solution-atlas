/**
 * Deterministic Solution Layer / Snapshot Diff Engine.
 * Compares a base atlas.json against a target atlas.json to detect added/removed
 * components, dependency shifts, new/resolved ALM risks, and managed-layer transitions.
 */

import { computeHealthScore } from './architecture-advisor.mjs';

const DEPTH_RANK = {
  none: 0,
  basic: 1,
  local: 2,
  deep: 3,
  global: 4,
};

function indexRolePrivileges(atlas) {
  const map = new Map();
  for (const n of atlas.nodes || []) {
    if (n.type !== 'security_role') continue;
    for (const p of n.metadata?.privileges || []) {
      const table = String(p.table || '').toLowerCase();
      const verb = String(p.verb || '');
      if (!table || !verb) continue;
      map.set(`${n.id}|${table}|${verb}`, {
        roleId: n.id,
        roleName: n.displayName || n.name,
        table,
        verb,
        level: p.level || 'Unknown',
      });
    }
  }
  return map;
}

export function diffAtlases(baseAtlas, targetAtlas) {
  const baseNodes = new Map(baseAtlas.nodes.map((n) => [n.id, n]));
  const targetNodes = new Map(targetAtlas.nodes.map((n) => [n.id, n]));

  const addedNodes = targetAtlas.nodes
    .filter((n) => !baseNodes.has(n.id))
    .map((n) => ({ id: n.id, urn: n.urn, type: n.type, displayName: n.displayName }));

  const removedNodes = baseAtlas.nodes
    .filter((n) => !targetNodes.has(n.id))
    .map((n) => ({ id: n.id, urn: n.urn, type: n.type, displayName: n.displayName }));

  const edgeKey = (e) => `${e.from}|${e.relation}|${e.to}|${e.evidenceType}`;
  const baseEdges = new Map(baseAtlas.edges.map((e) => [edgeKey(e), e]));
  const targetEdges = new Map(targetAtlas.edges.map((e) => [edgeKey(e), e]));

  const addedEdges = targetAtlas.edges
    .filter((e) => !baseEdges.has(edgeKey(e)))
    .map((e) => ({ from: e.from, to: e.to, relation: e.relation, evidenceType: e.evidenceType, receipt: e.receipt }));

  const removedEdges = baseAtlas.edges
    .filter((e) => !targetEdges.has(edgeKey(e)))
    .map((e) => ({ from: e.from, to: e.to, relation: e.relation, evidenceType: e.evidenceType, receipt: e.receipt }));

  const riskKey = (r) => `${r.ruleId}|${r.componentId}|${r.receipt.file}|${r.receipt.excerpt}`;
  const baseRisks = new Map(baseAtlas.risks.map((r) => [riskKey(r), r]));
  const targetRisks = new Map(targetAtlas.risks.map((r) => [riskKey(r), r]));

  const newRisks = targetAtlas.risks.filter((r) => !baseRisks.has(riskKey(r)));
  const resolvedRisks = baseAtlas.risks.filter((r) => !targetRisks.has(riskKey(r)));

  const baseScore = baseAtlas.stats.riskSummary.almReadinessScore;
  const targetScore = targetAtlas.stats.riskSummary.almReadinessScore;
  const baseHealth = baseAtlas.stats.healthScore || computeHealthScore(baseAtlas);
  const targetHealth = targetAtlas.stats.healthScore || computeHealthScore(targetAtlas);

  // Detect Security Role Privilege Drift (escalations vs. least-privilege reductions)
  const basePrivs = indexRolePrivileges(baseAtlas);
  const targetPrivs = indexRolePrivileges(targetAtlas);
  const allPrivKeys = new Set([...basePrivs.keys(), ...targetPrivs.keys()]);
  const rolePrivilegeDrifts = [];
  for (const key of allPrivKeys) {
    const b = basePrivs.get(key);
    const t = targetPrivs.get(key);
    const fromLevel = b ? b.level : 'None';
    const toLevel = t ? t.level : 'None';
    if (fromLevel.toLowerCase() === toLevel.toLowerCase()) continue;
    const fromRank = DEPTH_RANK[fromLevel.toLowerCase()] ?? 0;
    const toRank = DEPTH_RANK[toLevel.toLowerCase()] ?? 0;
    const direction = toRank > fromRank ? 'escalated' : 'reduced';
    const ref = t || b;
    rolePrivilegeDrifts.push({
      roleId: ref.roleId,
      roleName: ref.roleName,
      table: ref.table,
      verb: ref.verb,
      fromLevel,
      toLevel,
      direction,
      isCriticalDeleteEscalation: direction === 'escalated' && ref.verb.toLowerCase() === 'delete' && toRank === 4,
    });
  }
  rolePrivilegeDrifts.sort(
    (a, b) =>
      Number(b.isCriticalDeleteEscalation) - Number(a.isCriticalDeleteEscalation) ||
      (a.direction === 'escalated' ? 0 : 1) - (b.direction === 'escalated' ? 0 : 1) ||
      a.roleName.localeCompare(b.roleName) ||
      a.table.localeCompare(b.table) ||
      a.verb.localeCompare(b.verb)
  );
  const privilegeEscalations = rolePrivilegeDrifts.filter((d) => d.direction === 'escalated').length;
  const privilegeReductions = rolePrivilegeDrifts.filter((d) => d.direction === 'reduced').length;

  return {
    base: {
      uniqueName: baseAtlas.solution.uniqueName,
      version: baseAtlas.solution.version,
      managed: baseAtlas.solution.managed,
      almReadinessScore: baseScore,
      healthScore: baseHealth.score,
      letterGrade: baseHealth.letterGrade,
    },
    target: {
      uniqueName: targetAtlas.solution.uniqueName,
      version: targetAtlas.solution.version,
      managed: targetAtlas.solution.managed,
      almReadinessScore: targetScore,
      healthScore: targetHealth.score,
      letterGrade: targetHealth.letterGrade,
    },
    almScoreDelta: targetScore - baseScore,
    healthScoreDelta: targetHealth.score - baseHealth.score,
    managedTransition:
      baseAtlas.solution.managed === targetAtlas.solution.managed
        ? 'unchanged'
        : targetAtlas.solution.managed
          ? 'unmanaged_to_managed'
          : 'managed_to_unmanaged_warning',
    counts: {
      addedNodes: addedNodes.length,
      removedNodes: removedNodes.length,
      addedEdges: addedEdges.length,
      removedEdges: removedEdges.length,
      newRisks: newRisks.length,
      resolvedRisks: resolvedRisks.length,
      privilegeEscalations,
      privilegeReductions,
    },
    addedNodes,
    removedNodes,
    addedEdges,
    removedEdges,
    newRisks,
    resolvedRisks,
    rolePrivilegeDrifts,
  };
}
