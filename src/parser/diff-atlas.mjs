/**
 * Deterministic Solution Layer / Snapshot Diff Engine.
 * Compares a base atlas.json against a target atlas.json to detect added/removed
 * components, dependency shifts, new/resolved ALM risks, and managed-layer transitions.
 */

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

  return {
    base: {
      uniqueName: baseAtlas.solution.uniqueName,
      version: baseAtlas.solution.version,
      managed: baseAtlas.solution.managed,
      almReadinessScore: baseScore,
    },
    target: {
      uniqueName: targetAtlas.solution.uniqueName,
      version: targetAtlas.solution.version,
      managed: targetAtlas.solution.managed,
      almReadinessScore: targetScore,
    },
    almScoreDelta: targetScore - baseScore,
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
    },
    addedNodes,
    removedNodes,
    addedEdges,
    removedEdges,
    newRisks,
    resolvedRisks,
  };
}
