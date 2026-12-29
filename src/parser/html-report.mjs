/**
 * Self-Contained Single-File Offline HTML Executive Report Exporter.
 * Zero external scripts, fonts, or CDN calls — opens offline in any browser,
 * ready to email to CAB reviewers or attach to Jira / Azure DevOps tickets.
 */
import { computeHealthScore, recommendSolutionSplit } from './architecture-advisor.mjs';
import { buildFixRecipe } from './fix-recipes.mjs';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildInlineArchitectureSvg(atlas) {
  const lanes = [
    { title: 'Client UI', types: new Set(['web_resource', 'ribbon_command', 'pcf_control', 'business_rule', 'app_module', 'canvas_app', 'power_page']) },
    { title: 'Dataverse Schema', types: new Set(['table']) },
    { title: 'Event Pipeline', types: new Set(['plugin_step', 'custom_api']) },
    { title: 'Automation', types: new Set(['plugin_code', 'cloud_flow', 'bpf']) },
    { title: 'Config & Security', types: new Set(['env_var', 'connection_reference', 'service_endpoint', 'security_role']) },
  ];
  const maxPerLane = 12;
  const laneW = 224;
  const nodeW = 196;
  const nodeH = 42;
  const gapY = 12;
  const topPad = 48;

  const pos = new Map();
  let maxH = 340;
  const laneParts = [];
  const nodeParts = [];

  lanes.forEach((lane, li) => {
    const items = (atlas.nodes || [])
      .filter((n) => lane.types.has(n.type))
      .sort((a, b) => (b.metrics?.riskCount || 0) - (a.metrics?.riskCount || 0) || a.displayName.localeCompare(b.displayName));
    const shown = items.slice(0, maxPerLane);
    const x = li * laneW + 14;
    const colH = topPad + shown.length * (nodeH + gapY) + (items.length > maxPerLane ? 28 : 16);
    if (colH > maxH) maxH = colH;

    laneParts.push(`<rect x="${li * laneW + 6}" y="8" width="${laneW - 12}" height="${Math.max(colH, 280)}" rx="10" fill="#111b2e" stroke="#243554" stroke-dasharray="4 4"/>`);
    laneParts.push(`<text x="${x}" y="30" fill="#94a3b8" font-size="11" font-weight="700" font-family="system-ui,sans-serif">${esc(lane.title.toUpperCase())} (${items.length})</text>`);

    shown.forEach((n, idx) => {
      const y = topPad + idx * (nodeH + gapY);
      pos.set(n.id, { x, y, w: nodeW, h: nodeH });
      const border = (n.metrics?.riskCount || 0) > 0 ? '#fb7185' : '#334e7b';
      const shortName = n.displayName.length > 24 ? n.displayName.slice(0, 23) + '…' : n.displayName;
      nodeParts.push(
        `<g><rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="7" fill="#17233a" stroke="${border}" stroke-width="1.4"/>` +
          `<text x="${x + 10}" y="${y + 18}" fill="#e2e8f0" font-size="11" font-weight="600" font-family="system-ui,sans-serif">${esc(shortName)}</text>` +
          `<text x="${x + 10}" y="${y + 33}" fill="#94a3b8" font-size="9.5" font-family="system-ui,sans-serif">${esc(n.type)}${n.metrics?.riskCount ? ` · ${n.metrics.riskCount} risk` : ''}</text></g>`
      );
    });
    if (items.length > maxPerLane) {
      nodeParts.push(
        `<text x="${x + 6}" y="${topPad + shown.length * (nodeH + gapY) + 14}" fill="#38bdf8" font-size="10" font-family="system-ui,sans-serif">+ ${items.length - maxPerLane} more in interactive explorer</text>`
      );
    }
  });

  const edgeParts = [];
  const seen = new Set();
  for (const e of atlas.edges || []) {
    const fId = e.from.startsWith('field:') ? `table:${e.from.slice(6).split('.')[0]}` : e.from;
    const tId = e.to.startsWith('field:') ? `table:${e.to.slice(6).split('.')[0]}` : e.to;
    if (fId === tId || !pos.has(fId) || !pos.has(tId)) continue;
    const key = `${fId}|${tId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const a = pos.get(fId);
    const b = pos.get(tId);
    const x1 = a.x + (b.x >= a.x ? a.w : 0);
    const y1 = a.y + a.h / 2;
    const x2 = b.x + (b.x >= a.x ? 0 : b.w);
    const y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    const dash = e.evidenceType === 'static_ref' ? ' stroke-dasharray="4 3" stroke="#f59e0b"' : ' stroke="#38bdf8"';
    edgeParts.push(`<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none"${dash} stroke-opacity="0.5" stroke-width="1.3"/>`);
  }

  const totalW = lanes.length * laneW + 12;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${maxH + 16}" style="width:100%;height:auto;background:#0b1120;border-radius:10px;border:1px solid #243554;">${laneParts.join('')}${edgeParts.join('')}${nodeParts.join('')}</svg>`;
}

function buildRoleMatrixHtml(atlas) {
  const verbs = ['Create', 'Read', 'Write', 'Delete', 'Append', 'AppendTo', 'Assign', 'Share'];
  const glyphs = { global: '● Global', deep: '◕ Deep', local: '◑ Local', basic: '◔ Basic' };
  const rows = [];
  for (const n of atlas.nodes || []) {
    if (n.type !== 'security_role') continue;
    const byTable = new Map();
    for (const p of n.metadata?.privileges || []) {
      const t = String(p.table || '').toLowerCase();
      if (!t) continue;
      if (!byTable.has(t)) byTable.set(t, {});
      byTable.get(t)[p.verb] = p.level || 'Unknown';
    }
    for (const [table, vmap] of [...byTable.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      rows.push({ roleName: n.displayName || n.name, table, vmap });
    }
  }
  if (rows.length === 0) {
    return '<p class="muted">No Security Role privilege definitions packaged in this solution.</p>';
  }
  const body = rows
    .slice(0, 250)
    .map((r) => {
      const cells = verbs
        .map((v) => {
          const lvl = r.vmap[v] || '';
          const low = lvl.toLowerCase();
          const danger = v === 'Delete' && low === 'global';
          return `<td class="${danger ? 'cell-danger' : ''}">${esc(glyphs[low] || lvl || '—')}</td>`;
        })
        .join('');
      return `<tr><td><strong>${esc(r.roleName)}</strong></td><td><code>${esc(r.table)}</code></td>${cells}</tr>`;
    })
    .join('');

  return `<div class="tbl-wrap"><table><thead><tr><th>Security Role</th><th>Table</th>${verbs.map((v) => `<th>${v}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

export function exportExecutiveHtmlReport(atlas, diffReport = null) {
  const sol = atlas.solution || {};
  const st = atlas.stats || {};
  const rs = st.riskSummary || { critical: 0, high: 0, medium: 0, total: 0, almReadinessScore: 100, grade: 'Ready' };
  const health = computeHealthScore(atlas);
  const split = recommendSolutionSplit(atlas);

  const radius = 38;
  const circ = 2 * Math.PI * radius;
  const dashOffset = circ * (1 - health.score / 100);
  const scoreColor = health.score >= 85 ? '#34d399' : health.score >= 60 ? '#fbbf24' : '#fb7185';

  const riskCardsHtml = (atlas.risks || [])
    .map((r) => {
      const recipe = buildFixRecipe(r, atlas);
      return `<article class="card risk-item sev-${esc(r.severity)}" data-sev="${esc(r.severity)}" data-search="${esc(`${r.ruleId} ${r.title} ${r.componentId} ${r.receipt?.file || ''}`.toLowerCase())}">
        <div class="row-between">
          <div><span class="badge badge-${esc(r.severity)}">${esc(r.severity.toUpperCase())}</span> <code>${esc(r.ruleId)}</code></div>
          <code class="loc">${esc(r.receipt?.file || '')}:${esc(r.receipt?.line || 1)}</code>
        </div>
        <h3>${esc(r.title)}</h3>
        <p>${esc(r.summary)}</p>
        <p class="rem"><strong>Remediation:</strong> ${esc(r.remediation)}</p>
        <details><summary>View Before / After Fix Recipe</summary>
          <div class="code-grid">
            <div><small>Before</small><pre>${esc(recipe.before)}</pre></div>
            <div><small>After (${esc(recipe.language)})</small><pre>${esc(recipe.after)}</pre></div>
          </div>
        </details>
      </article>`;
    })
    .join('') || '<p class="muted">Zero ALM or security findings detected — clean solution!</p>';

  const splitHtml = split.layers
    .filter((l) => l.componentCount > 0)
    .map(
      (l) => `<article class="card">
        <div class="row-between"><h3>${esc(l.title)}</h3><span class="badge">${l.componentCount} components</span></div>
        <p class="muted">Suggested Solution: <code>${esc(l.suggestedSolutionName)}</code> — ${esc(l.description)}</p>
        <div class="pill-wrap">${l.components
          .slice(0, 24)
          .map((c) => `<span class="mini-pill">${esc(c.displayName)} <small>(${esc(c.type)})</small></span>`)
          .join('')}${l.components.length > 24 ? `<span class="mini-pill">+${l.components.length - 24} more</span>` : ''}</div>
      </article>`
    )
    .join('');

  const cyclesHtml =
    split.circularDependencies.cycleCount === 0
      ? '<p class="ok">No circular dependencies detected across solution components.</p>'
      : split.circularDependencies.cycles
          .map((c) => `<div class="card sev-critical"><strong>${esc(c.kind === 'self_loop' ? 'Self-Loop' : 'Circular Dependency')}</strong>: ${esc(c.summary)}</div>`)
          .join('');

  const diffTabBtn = diffReport ? '<button class="tab-btn" data-tab="diff">Diff &amp; Drift</button>' : '';
  const diffSectionHtml = diffReport
    ? `<section id="tab-diff" class="panel" hidden>
        <h2>Solution Snapshot Diff &amp; Security Role Privilege Drift</h2>
        <div class="kpi-grid">
          <div class="kpi"><small>Base -> Target</small><strong>v${esc(diffReport.base.version)} → v${esc(diffReport.target.version)}</strong></div>
          <div class="kpi"><small>ALM Score Delta</small><strong>${diffReport.almScoreDelta >= 0 ? '+' : ''}${diffReport.almScoreDelta}</strong></div>
          <div class="kpi"><small>New / Resolved Risks</small><strong>+${diffReport.counts.newRisks} / −${diffReport.counts.resolvedRisks}</strong></div>
          <div class="kpi"><small>Privilege Escalations</small><strong>+${diffReport.counts.privilegeEscalations || 0} / −${diffReport.counts.privilegeReductions || 0}</strong></div>
        </div>
        <h3>Security Role Privilege Drift (${(diffReport.rolePrivilegeDrifts || []).length})</h3>
        ${
          (diffReport.rolePrivilegeDrifts || []).length === 0
            ? '<p class="muted">No Security Role privilege changes detected.</p>'
            : `<div class="tbl-wrap"><table><thead><tr><th>Direction</th><th>Role</th><th>Table</th><th>Verb</th><th>Change</th></tr></thead><tbody>${diffReport.rolePrivilegeDrifts
                .map(
                  (d) =>
                    `<tr><td class="${d.direction === 'escalated' ? 'cell-danger' : 'ok'}">${esc(d.direction.toUpperCase())}</td><td>${esc(d.roleName)}</td><td><code>${esc(d.table)}</code></td><td>${esc(d.verb)}</td><td>${esc(d.fromLevel)} → <strong>${esc(d.toLevel)}</strong></td></tr>`
                )
                .join('')}</tbody></table></div>`
        }
      </section>`
    : '';

  const typeBars = Object.entries(st.typeCounts || {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `<div class="bar-row"><span><code>${esc(k)}</code></span><div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, Math.round((v / Math.max(1, st.nodeCount || 1)) * 100 * 2.5))}%"></div></div><strong>${v}</strong></div>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Executive ALM Audit Report — ${esc(sol.displayName || sol.uniqueName || 'Dataverse Solution')}</title>
<style>
  :root{--bg:#0b1120;--elev:#111b2e;--card:#17233a;--border:#243554;--ink:#e2e8f0;--muted:#94a3b8;--accent:#38bdf8;--crit:#fb7185;--high:#fbbf24;--med:#a78bfa;--ok:#34d399}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  .wrap{max-width:1180px;margin:0 auto;padding:24px}
  header{display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap;background:var(--elev);border:1px solid var(--border);border-radius:14px;padding:20px 24px;margin-bottom:18px}
  h1{margin:0 0 6px;font-size:1.5rem}
  h2{margin:0 0 12px;font-size:1.2rem}
  h3{margin:0 0 6px;font-size:1rem}
  .muted{color:var(--muted)}
  .ok{color:var(--ok);font-weight:600}
  code{background:#0f172a;padding:2px 6px;border-radius:5px;font-family:ui-monospace,Consolas,monospace;font-size:0.86em}
  .gauge{display:flex;align-items:center;gap:14px}
  .tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}
  .tab-btn{background:var(--elev);color:var(--ink);border:1px solid var(--border);border-radius:8px;padding:8px 14px;cursor:pointer;font-weight:600}
  .tab-btn.active{background:rgba(56,189,248,.16);border-color:var(--accent);color:var(--accent)}
  .panel[hidden]{display:none}
  .kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px}
  .kpi{background:var(--elev);border:1px solid var(--border);border-radius:10px;padding:14px}
  .kpi small{display:block;color:var(--muted);margin-bottom:4px}
  .kpi strong{font-size:1.35rem}
  .card{background:var(--elev);border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:12px}
  .sev-critical{border-left:4px solid var(--crit)}
  .sev-high{border-left:4px solid var(--high)}
  .sev-medium{border-left:4px solid var(--med)}
  .row-between{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
  .badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#1e293b;border:1px solid var(--border)}
  .badge-critical{color:var(--crit);border-color:var(--crit)}
  .badge-high{color:var(--high);border-color:var(--high)}
  .badge-medium{color:var(--med);border-color:var(--med)}
  .rem{color:#cbd5e1;font-size:.92em}
  .code-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:10px;margin-top:8px}
  pre{background:#090f1d;border:1px solid var(--border);border-radius:8px;padding:10px;overflow-x:auto;font-size:12px;margin:4px 0 0}
  .filter-bar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
  input[type=search]{flex:1;min-width:220px;background:var(--elev);color:var(--ink);border:1px solid var(--border);border-radius:8px;padding:8px 12px}
  .tbl-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:10px}
  table{width:100%;border-collapse:collapse;background:var(--elev);font-size:12.5px}
  th,td{padding:8px 10px;border-bottom:1px solid var(--border);text-align:left}
  th{background:var(--card);font-weight:700}
  .cell-danger{color:var(--crit);font-weight:700;background:rgba(251,113,133,.12)}
  .pill-wrap{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .mini-pill{background:var(--card);border:1px solid var(--border);border-radius:6px;padding:3px 8px;font-size:12px}
  .bar-row{display:grid;grid-template-columns:160px 1fr 48px;align-items:center;gap:10px;margin-bottom:6px}
  .bar-track{height:8px;background:#0f172a;border-radius:99px;overflow:hidden}
  .bar-fill{height:100%;background:var(--accent)}
  footer{margin-top:24px;padding-top:14px;border-top:1px solid var(--border);font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
  @media print{body{background:#fff;color:#0f172a}.tabs,.filter-bar{display:none}.panel{display:block!important;margin-bottom:24px}.card,header,.kpi,table{background:#fff;border-color:#cbd5e1;color:#0f172a}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <div class="muted" style="font-size:12px;text-transform:uppercase;letter-spacing:.08em">Dataverse Solution Atlas · Executive ALM &amp; Architecture Report</div>
      <h1>${esc(sol.displayName || sol.uniqueName || 'Dataverse Solution')}</h1>
      <div class="muted">
        <code>${esc(sol.uniqueName || 'Solution')}</code> · v${esc(sol.version || '1.0.0.0')} ·
        <strong>${sol.managed ? 'Managed' : 'Unmanaged'}</strong> · Publisher: <code>${esc(sol.publisher || 'n/a')}</code>
      </div>
    </div>
    <div class="gauge">
      <svg width="96" height="96" viewBox="0 0 96 96">
        <circle cx="48" cy="48" r="${radius}" fill="none" stroke="#1e293b" stroke-width="9"/>
        <circle cx="48" cy="48" r="${radius}" fill="none" stroke="${scoreColor}" stroke-width="9" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" transform="rotate(-90 48 48)"/>
        <text x="48" y="46" text-anchor="middle" fill="${scoreColor}" font-size="20" font-weight="800">${health.score}</text>
        <text x="48" y="63" text-anchor="middle" fill="#cbd5e1" font-size="11" font-weight="700">Grade ${esc(health.letterGrade)}</text>
      </svg>
      <div>
        <div style="font-weight:700;font-size:1.05rem">${esc(health.statusLabel)}</div>
        <div class="muted" style="font-size:12px">ALM Score: ${rs.almReadinessScore}/100</div>
        <div class="muted" style="font-size:12px">Cycles: ${health.cycleCount} · Risks: ${rs.total}</div>
      </div>
    </div>
  </header>

  <nav class="tabs" role="tablist">
    <button class="tab-btn active" data-tab="overview">Executive Overview</button>
    <button class="tab-btn" data-tab="architecture">Architecture &amp; Split Plan</button>
    <button class="tab-btn" data-tab="risks">Risks &amp; Fix Recipes (${rs.total})</button>
    <button class="tab-btn" data-tab="roles">Security Role Matrix</button>
    <button class="tab-btn" data-tab="diagram">Architecture SVG</button>
    ${diffTabBtn}
  </nav>

  <section id="tab-overview" class="panel">
    <div class="kpi-grid">
      <div class="kpi"><small>Components Mapped</small><strong>${st.nodeCount || 0}</strong></div>
      <div class="kpi"><small>Citation-Pinned Edges</small><strong>${st.edgeCount || 0}</strong></div>
      <div class="kpi"><small>Critical / High / Med</small><strong>${rs.critical} / ${rs.high} / ${rs.medium}</strong></div>
      <div class="kpi"><small>Circular Dependencies</small><strong>${health.cycleCount}</strong></div>
      <div class="kpi"><small>Upward Layer Couplings</small><strong>${split.upwardViolationCount}</strong></div>
    </div>
    <div class="card">
      <h3>Component Inventory Breakdown</h3>
      ${typeBars}
    </div>
    <div class="card">
      <h3>Scoring Transparency &amp; Static Scope</h3>
      <p class="muted">Health Formula: <code>${esc(health.formula)}</code> · ALM Formula: <code>${esc(rs.formula || '')}</code></p>
      <p class="muted">Every edge and risk carries a primary <code>file:line</code> citation receipt. Generated 100% locally with zero data exfiltration.</p>
    </div>
  </section>

  <section id="tab-architecture" class="panel" hidden>
    <h2>Monolith Breaker &amp; 4-Layer Solution Split Blueprint</h2>
    <p class="muted">Recommended Managed Deployment Order: ${split.recommendedDeploymentOrder.map((s) => `<code>${esc(s)}</code>`).join(' → ') || 'Single Solution'}</p>
    <h3>Circular Dependencies (${split.circularDependencies.cycleCount})</h3>
    ${cyclesHtml}
    <h3 style="margin-top:16px">Proposed Layered Solutions</h3>
    ${splitHtml}
  </section>

  <section id="tab-risks" class="panel" hidden>
    <h2>Citation-Pinned ALM &amp; Security Findings (${rs.total})</h2>
    <div class="filter-bar">
      <input id="r-search" type="search" placeholder="Filter by rule ID, file path, component…">
      <button class="tab-btn active sev-btn" data-sev="all">All</button>
      <button class="tab-btn sev-btn" data-sev="critical">Critical (${rs.critical})</button>
      <button class="tab-btn sev-btn" data-sev="high">High (${rs.high})</button>
      <button class="tab-btn sev-btn" data-sev="medium">Medium (${rs.medium})</button>
    </div>
    <div id="r-list">${riskCardsHtml}</div>
  </section>

  <section id="tab-roles" class="panel" hidden>
    <h2>Security Role Least-Privilege Matrix</h2>
    ${buildRoleMatrixHtml(atlas)}
  </section>

  <section id="tab-diagram" class="panel" hidden>
    <h2>Solution Architecture Swimlane Diagram (Vector SVG)</h2>
    <p class="muted">Solid cyan arrows = declared XML/JSON metadata · Dashed amber arrows = static code/formula references · Red card border = active risk finding.</p>
    ${buildInlineArchitectureSvg(atlas)}
  </section>

  ${diffSectionHtml}

  <footer>
    <span>Generated by Dataverse Solution Atlas · 100% Offline Single-File Executive Report</span>
    <span>Generator: ${esc(atlas.generator || 'dataverse-solution-atlas/1.6.0')}</span>
  </footer>
</div>
<script>
(function(){
  var tabs=document.querySelectorAll('nav .tab-btn');
  var panels=document.querySelectorAll('.panel');
  tabs.forEach(function(btn){
    btn.addEventListener('click',function(){
      tabs.forEach(function(b){b.classList.toggle('active',b===btn);});
      panels.forEach(function(p){p.hidden=p.id!=='tab-'+btn.dataset.tab;});
    });
  });
  var curSev='all',q='';
  function filterRisks(){
    document.querySelectorAll('.risk-item').forEach(function(el){
      var okSev=curSev==='all'||el.dataset.sev===curSev;
      var okQ=!q||el.dataset.search.indexOf(q)>=0;
      el.style.display=okSev&&okQ?'':'none';
    });
  }
  var inp=document.getElementById('r-search');
  if(inp) inp.addEventListener('input',function(e){q=e.target.value.trim().toLowerCase();filterRisks();});
  document.querySelectorAll('.sev-btn').forEach(function(b){
    b.addEventListener('click',function(){
      curSev=b.dataset.sev;
      document.querySelectorAll('.sev-btn').forEach(function(x){x.classList.toggle('active',x===b);});
      filterRisks();
    });
  });
})();
</script>
</body>
</html>
`;
}
