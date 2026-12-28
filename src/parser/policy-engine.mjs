/**
 * Custom Team Policy, Severity Overrides & Expiring Suppressions Engine.
 * Zero external dependencies — supports `dataverse-atlas.config.json`.
 */
import { makeReceipt, slugify } from './xml-utils.mjs';

const SEVERITY_WEIGHT = { critical: 18, high: 10, medium: 5 };

function isInsideLineComment(content, index) {
  const lineStart = content.lastIndexOf('\n', index) + 1;
  const prefix = content.slice(lineStart, index).replace(/https?:\/\//gi, '        ');
  return prefix.includes('//');
}

export function applyPolicyConfig(atlas, rawSources = [], config = {}, nowDate = new Date()) {
  if (!config || typeof config !== 'object') return atlas;

  const customRules = Array.isArray(config.customRules) ? config.customRules : [];
  const severityOverrides = config.severityOverrides && typeof config.severityOverrides === 'object' ? config.severityOverrides : {};
  const suppressions = Array.isArray(config.suppressions) ? config.suppressions : [];

  let activeRisks = [...(atlas.risks || [])];
  const suppressedRisks = [];
  let seq = 1;

  // 1. Evaluate custom regex rules against raw sources
  for (const rule of customRules) {
    if (!rule?.id || !rule?.pattern) continue;
    const allowedKinds = new Set(Array.isArray(rule.appliesTo) && rule.appliesTo.length ? rule.appliesTo : ['plugin_cs', 'web_resource', 'cloud_flow', 'power_page']);
    let re;
    try {
      re = new RegExp(rule.pattern, rule.flags || 'gi');
    } catch {
      continue;
    }

    for (const src of rawSources) {
      if (!allowedKinds.has(src.kind)) continue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src.content)) !== null) {
        if ((src.kind === 'plugin_cs' || src.kind === 'web_resource') && isInsideLineComment(src.content, m.index)) {
          continue;
        }
        const matchingNode = (atlas.nodes || []).find((n) => n.metadata?.file === src.relPath);
        activeRisks.push({
          id: `custom-${String(seq++).padStart(3, '0')}-${slugify(rule.id)}`,
          ruleId: rule.id,
          title: rule.title || `Custom policy rule triggered: ${rule.id}`,
          severity: ['critical', 'high', 'medium'].includes(rule.severity) ? rule.severity : 'medium',
          category: rule.category || 'alm',
          componentId: matchingNode ? matchingNode.id : `file:${src.relPath}`,
          summary: rule.summary || `Matched custom organization pattern /${rule.pattern}/.`,
          remediation: rule.remediation || 'Update code to comply with organization policy.',
          receipt: makeReceipt(src.relPath, src.content, m.index, 'static_ref'),
          customRule: true,
        });
      }
    }
  }

  // 2. Apply severity overrides (including "off" to disable a rule)
  activeRisks = activeRisks
    .map((r) => {
      const override = severityOverrides[r.ruleId];
      if (!override) return r;
      if (String(override).toLowerCase() === 'off') return null;
      if (['critical', 'high', 'medium'].includes(String(override).toLowerCase())) {
        return { ...r, severity: String(override).toLowerCase(), severityOverriddenFrom: r.severity };
      }
      return r;
    })
    .filter(Boolean);

  // 3. Apply auditable suppressions (with expiration enforcement!)
  const nowIso = nowDate.toISOString().slice(0, 10);
  const remaining = [];
  const expiredWarnings = [];

  for (const r of activeRisks) {
    const match = suppressions.find(
      (s) =>
        s &&
        s.ruleId === r.ruleId &&
        (!s.file || String(r.receipt?.file || '').toLowerCase() === String(s.file).toLowerCase())
    );
    if (!match) {
      remaining.push(r);
      continue;
    }

    if (match.expires && String(match.expires) < nowIso) {
      // Expired suppression: keep finding active AND attach an expired-suppression warning!
      remaining.push(r);
      expiredWarnings.push({
        id: `policy-expired-${String(seq++).padStart(3, '0')}`,
        ruleId: 'SUPPRESSION_EXPIRED',
        title: `Expired suppression for ${match.ruleId} (expired ${match.expires})`,
        severity: 'medium',
        category: 'alm',
        componentId: r.componentId,
        summary: `Suppression for ${match.ruleId} on ${match.file || 'solution'} expired on ${match.expires} (original reason: "${match.reason || 'none'}").`,
        remediation: 'Resolve the underlying finding or renew the suppression with CAB approval and a new target date.',
        receipt: r.receipt,
      });
    } else {
      suppressedRisks.push({
        ...r,
        suppression: {
          reason: match.reason || 'Suppressed via dataverse-atlas.config.json',
          expires: match.expires || null,
        },
      });
    }
  }

  const finalRisks = [...remaining, ...expiredWarnings];
  const sevRank = { critical: 0, high: 1, medium: 2 };
  finalRisks.sort(
    (a, b) =>
      (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9) ||
      String(a.receipt?.file || '').localeCompare(String(b.receipt?.file || '')) ||
      (a.receipt?.line || 0) - (b.receipt?.line || 0)
  );

  const critical = finalRisks.filter((f) => f.severity === 'critical').length;
  const high = finalRisks.filter((f) => f.severity === 'high').length;
  const medium = finalRisks.filter((f) => f.severity === 'medium').length;
  const penalty = finalRisks.reduce((acc, f) => acc + (SEVERITY_WEIGHT[f.severity] || 5), 0);
  const almReadinessScore = Math.max(0, 100 - penalty);

  const riskCounts = new Map();
  for (const r of finalRisks) riskCounts.set(r.componentId, (riskCounts.get(r.componentId) || 0) + 1);

  return {
    ...atlas,
    policyApplied: {
      customRuleCount: customRules.length,
      overrideCount: Object.keys(severityOverrides).length,
      suppressedCount: suppressedRisks.length,
      expiredSuppressionCount: expiredWarnings.length,
    },
    nodes: atlas.nodes.map((n) => ({
      ...n,
      metrics: { ...(n.metrics || {}), riskCount: riskCounts.get(n.id) || 0 },
    })),
    risks: finalRisks,
    suppressedRisks,
    stats: {
      ...atlas.stats,
      riskSummary: {
        total: finalRisks.length,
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
  };
}
