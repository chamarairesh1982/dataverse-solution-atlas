/**
 * Builds the deterministic, SHA-256-verified Dataverse Solution Atlas JSON
 * and cryptographic manifest from an unpacked solution directory.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseSolutionDirectory } from './parse-solution.mjs';
import { auditParsedSolution } from './risk-auditor.mjs';

export function computeBlastRadius(nodesById, edges, startId, maxDepth = 3) {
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
      // Avoid traversing out of a table into all unrelated sibling fields when starting from a single field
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

export function buildSolutionAtlas(sourceDir) {
  const parsed = parseSolutionDirectory(sourceDir);
  const audit = auditParsedSolution(parsed);

  // Deduplicate edges deterministically
  const edgeMap = new Map();
  for (const e of parsed.edges) {
    if (!parsed.nodes.has(e.from) || !parsed.nodes.has(e.to)) continue;
    if (!edgeMap.has(e.id)) edgeMap.set(e.id, e);
  }
  const edges = [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));

  // Count degrees and risk counts per node
  const inDegree = new Map();
  const outDegree = new Map();
  const riskCounts = new Map();

  for (const e of edges) {
    outDegree.set(e.from, (outDegree.get(e.from) || 0) + 1);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }
  for (const f of audit.findings) {
    riskCounts.set(f.componentId, (riskCounts.get(f.componentId) || 0) + 1);
  }

  const nodes = [...parsed.nodes.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => {
      const blast = computeBlastRadius(parsed.nodes, edges, n.id, 2);
      return {
        ...n,
        metrics: {
          inDegree: inDegree.get(n.id) || 0,
          outDegree: outDegree.get(n.id) || 0,
          riskCount: riskCounts.get(n.id) || 0,
          directImpactCount: blast ? blast.impactedCount : 0,
        },
      };
    });

  const typeCounts = {};
  for (const n of nodes) {
    typeCounts[n.type] = (typeCounts[n.type] || 0) + 1;
  }

  const evidenceCounts = {
    declared: edges.filter((e) => e.evidenceType === 'declared').length,
    static_ref: edges.filter((e) => e.evidenceType === 'static_ref').length,
  };

  return {
    schemaVersion: 2,
    generator: 'dataverse-solution-atlas/0.2.0',
    solution: parsed.solutionMeta,
    stats: {
      sourceFilesScanned: parsed.fileCount,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      typeCounts,
      evidenceCounts,
      riskSummary: audit.summary,
    },
    nodes,
    edges,
    risks: audit.findings,
  };
}

export function writeSolutionAtlas(sourceDir, outDir) {
  const atlas = buildSolutionAtlas(sourceDir);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const atlasJson = JSON.stringify(atlas, null, 2) + '\n';
  const atlasSha256 = crypto.createHash('sha256').update(atlasJson).digest('hex');
  const atlasPath = path.join(absOut, 'atlas.json');
  fs.writeFileSync(atlasPath, atlasJson, 'utf8');

  const manifest = {
    schemaVersion: 1,
    solutionUniqueName: atlas.solution.uniqueName,
    solutionVersion: atlas.solution.version,
    atlas: {
      file: 'atlas.json',
      bytes: Buffer.byteLength(atlasJson, 'utf8'),
      sha256: atlasSha256,
    },
    stats: atlas.stats,
  };
  const manifestPath = path.join(absOut, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { atlas, manifest, atlasPath, manifestPath };
}
