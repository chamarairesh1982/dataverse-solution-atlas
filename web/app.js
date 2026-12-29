/**
 * Interactive browser explorer for Dataverse Solution Atlas (v0.3.0).
 * Zero external libraries — deterministic swimlane SVG layout, pan/zoom,
 * 100% browser-local .zip / unpacked folder parsing, visual Diff tab,
 * blast-radius isolation, exact file:line receipts, Mermaid & live Cloudflare MCP probe.
 */
import { extractZipTextFiles } from './lib/zip-reader.mjs';
import { buildSolutionAtlasFromFiles } from './lib/build-graph-core.mjs';
import { diffAtlases } from './lib/diff-atlas.mjs';
import { exportAuditCsv, exportAuditMarkdown, exportAuditSarif } from './lib/report-export.mjs';
import { exportExecutiveHtmlReport } from './lib/html-report.mjs';
import {
  computeHealthScore,
  formatSolutionSplitMarkdown,
  formatWhatIfMarkdown,
  recommendSolutionSplit,
  simulateWhatIfChange,
} from './lib/architecture-advisor.mjs';
import { buildFixRecipe } from './lib/fix-recipes.mjs';
import { mergeSolutionAtlases } from './lib/merge-atlases.mjs';

(function () {
  const TYPE_META = {
    web_resource: { label: 'Web Resources', lane: 0, colorVar: '--type-web_resource' },
    ribbon_command: { label: 'Ribbon Commands', lane: 0, colorVar: '--type-ribbon_command' },
    pcf_control: { label: 'PCF Controls', lane: 0, colorVar: '--type-pcf_control' },
    business_rule: { label: 'Business Rules', lane: 0, colorVar: '--type-business_rule' },
    app_module: { label: 'App Modules', lane: 0, colorVar: '--type-app_module' },
    canvas_app: { label: 'Canvas Apps', lane: 0, colorVar: '--type-canvas_app' },
    power_page: { label: 'Power Pages', lane: 0, colorVar: '--type-power_page' },
    table: { label: 'Tables', lane: 1, colorVar: '--type-table' },
    field: { label: 'Columns', lane: 1, colorVar: '--type-field' },
    plugin_step: { label: 'Plugin Steps', lane: 2, colorVar: '--type-plugin_step' },
    custom_api: { label: 'Custom APIs', lane: 2, colorVar: '--type-custom_api' },
    plugin_code: { label: 'C# Plugins', lane: 3, colorVar: '--type-plugin_code' },
    cloud_flow: { label: 'Cloud Flows', lane: 3, colorVar: '--type-cloud_flow' },
    bpf: { label: 'BPFs', lane: 3, colorVar: '--type-bpf' },
    env_var: { label: 'Env Vars', lane: 4, colorVar: '--type-env_var' },
    connection_reference: { label: 'Connection Refs', lane: 4, colorVar: '--type-connection_reference' },
    service_endpoint: { label: 'Webhooks / Endpoints', lane: 4, colorVar: '--type-service_endpoint' },
    security_role: { label: 'Security Roles', lane: 4, colorVar: '--type-security_role' },
  };

  const REMOTE_MCP_URL = 'https://dataverse-solution-atlas-mcp.chamara-iresh.workers.dev/mcp';

  const LANES = [
    'Client UI',
    'Dataverse Schema',
    'Event Pipeline',
    'Server & Automation',
    'Config & Security',
  ];

  const MAX_PER_LANE = 18;
  const TRAILING_GUID_RE = /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const state = {
    atlas: null,
    nodesById: new Map(),
    enabledTypes: new Set(Object.keys(TYPE_META)),
    showFieldsInGraph: false,
    evidenceFilter: 'all',
    searchQuery: '',
    selectedId: null,
    blastMode: false,
    blastDepth: 2,
    riskSeverity: 'all',
    riskQuery: '',
    groupRisksByRule: false,
    roleFilter: 'all',
    roleTableQuery: '',
    roleGlobalDeleteOnly: false,
    whatIfIds: new Set(),
    whatIfSimulation: null,
    activeTab: 'graph',
    auditSubTab: 'risks',
    showEmptyTypes: false,
    cmdOpen: false,
    cmdIndex: 0,
    cmdItems: [],
    expandedLanes: new Set(),
    lastDiff: null,
    viewBox: { x: -30, y: -20, w: 1320, h: 740 },
    positions: new Map(),
    layoutBounds: { w: 1260, h: 600 },
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanDisplayName(raw) {
    const text = String(raw ?? '').trim();
    const cleaned = text.replace(TRAILING_GUID_RE, '');
    return cleaned || text;
  }

  let toastTimer = null;
  function showToast(msg, durationMs = 2600) {
    const el = $('#status-toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    if (durationMs > 0) {
      toastTimer = setTimeout(() => { el.hidden = true; }, durationMs);
    }
  }

  function computeBlastRadius(startId, maxDepth) {
    const { atlas, nodesById } = state;
    if (!nodesById.has(startId)) return { nodeIds: new Set(), edgeIds: new Set(), items: [] };

    const adj = new Map();
    for (const e of atlas.edges) {
      if (state.evidenceFilter !== 'all' && e.evidenceType !== state.evidenceFilter) continue;
      if (!adj.has(e.from)) adj.set(e.from, []);
      if (!adj.has(e.to)) adj.set(e.to, []);
      adj.get(e.from).push({ target: e.to, edge: e, dir: 'outbound' });
      adj.get(e.to).push({ target: e.from, edge: e, dir: 'inbound' });
    }

    const visited = new Map([[startId, 0]]);
    const queue = [{ id: startId, depth: 0 }];
    const edgeIds = new Set();
    const items = [];

    while (queue.length) {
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
        edgeIds.add(nb.edge.id);
        if (!visited.has(nb.target)) {
          const depth = cur.depth + 1;
          visited.set(nb.target, depth);
          const node = nodesById.get(nb.target);
          if (node) items.push({ node, depth, edge: nb.edge, dir: nb.dir });
          queue.push({ id: nb.target, depth });
        }
      }
    }

    return { nodeIds: new Set(visited.keys()), edgeIds, items };
  }

  function getVisibleGraphNodes() {
    return state.atlas.nodes.filter((n) => {
      if (!state.enabledTypes.has(n.type)) return false;
      if (n.type === 'field' && !state.showFieldsInGraph && n.id !== state.selectedId) return false;
      return true;
    });
  }

  function computeLayout(visibleNodes, blast) {
    const laneGroups = Array.from({ length: LANES.length }, () => []);
    for (const n of visibleNodes) {
      const laneIdx = TYPE_META[n.type]?.lane ?? 1;
      laneGroups[laneIdx].push(n);
    }

    const laneWidth = 248;
    const nodeW = 212;
    const nodeH = 54;
    const gapY = 20;
    const topPad = 56;
    const positions = new Map();
    const renderedNodes = [];
    const laneMeta = [];
    let maxHeight = 560;

    laneGroups.forEach((group, laneIdx) => {
      const priority = (n) =>
        (n.id === state.selectedId ? 100000 : 0) +
        (blast && blast.nodeIds.has(n.id) ? 5000 : 0) +
        (n.metrics?.riskCount || 0) * 100 +
        (n.metrics?.directImpactCount || 0);

      group.sort(
        (a, b) =>
          priority(b) - priority(a) ||
          a.type.localeCompare(b.type) ||
          cleanDisplayName(a.displayName).localeCompare(cleanDisplayName(b.displayName))
      );

      const expanded = state.expandedLanes.has(laneIdx);
      const capped = !expanded && group.length > MAX_PER_LANE;
      const shown = capped ? group.slice(0, MAX_PER_LANE) : group;
      const hiddenCount = group.length - shown.length;

      const x = laneIdx * laneWidth + 18;
      shown.forEach((node, idx) => {
        const y = topPad + idx * (nodeH + gapY);
        positions.set(node.id, { x, y, w: nodeW, h: nodeH, laneIdx });
        renderedNodes.push(node);
        if (y + nodeH + 64 > maxHeight) maxHeight = y + nodeH + 64;
      });

      const buttonY = topPad + shown.length * (nodeH + gapY);
      if (group.length > MAX_PER_LANE) {
        if (buttonY + 54 > maxHeight) maxHeight = buttonY + 54;
      }
      laneMeta.push({
        laneIdx,
        total: group.length,
        shown: shown.length,
        hiddenCount,
        expanded,
        buttonX: x,
        buttonY,
        buttonW: nodeW,
      });
    });

    state.positions = positions;
    state.layoutBounds = { w: LANES.length * laneWidth + 24, h: maxHeight };
    return { laneWidth, maxHeight, renderedNodes, laneMeta };
  }

  function fitGraphToView() {
    const padX = 24;
    const padY = 18;
    const w = Math.max(1280, state.layoutBounds.w + padX * 2);
    const h = Math.max(680, Math.min(1800, state.layoutBounds.h + padY * 2));
    state.viewBox = { x: -padX, y: -padY, w, h };
    $('#graph-svg')?.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
  }

  function centerOnNode(id) {
    const pos = state.positions.get(id);
    if (!pos) return;
    const cx = pos.x + pos.w / 2;
    const cy = pos.y + pos.h / 2;
    state.viewBox.x = cx - state.viewBox.w / 2;
    state.viewBox.y = Math.max(-40, cy - state.viewBox.h / 2);
    $('#graph-svg')?.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
  }

  function renderTypeFilters() {
    const counts = state.atlas.stats.typeCounts || {};
    const entries = Object.entries(TYPE_META);
    const emptyCount = entries.filter(([t]) => !(counts[t] || 0)).length;
    const toggleBtn = $('#toggle-empty-types');
    if (toggleBtn) {
      toggleBtn.hidden = emptyCount === 0;
      toggleBtn.textContent = state.showEmptyTypes ? 'Hide empty' : `Show empty (${emptyCount})`;
    }

    const visibleEntries = state.showEmptyTypes ? entries : entries.filter(([t]) => (counts[t] || 0) > 0);
    const html = visibleEntries
      .map(([type, meta]) => {
        const active = state.enabledTypes.has(type);
        return `<button type="button" class="type-chip" data-type="${type}" aria-pressed="${active}" style="--chip-color: var(${meta.colorVar})">
          <span class="type-dot"></span>${escapeHtml(meta.label)} (${counts[type] || 0})
        </button>`;
      })
      .join('');
    $('#type-filters').innerHTML = html;

    $$('#type-filters .type-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.type;
        if (state.enabledTypes.has(t)) state.enabledTypes.delete(t);
        else state.enabledTypes.add(t);
        if (t === 'field' && state.enabledTypes.has('field')) {
          state.showFieldsInGraph = true;
          $('#toggle-fields').checked = true;
        }
        renderAll();
      });
    });
  }

  function renderComponentList() {
    const q = state.searchQuery.trim().toLowerCase();
    const items = state.atlas.nodes.filter((n) => {
      if (!state.enabledTypes.has(n.type)) return false;
      if (!q) return true;
      return (
        n.displayName.toLowerCase().includes(q) ||
        n.name.toLowerCase().includes(q) ||
        n.id.toLowerCase().includes(q)
      );
    });

    $('#component-count').textContent = String(items.length);
    $('#component-list').innerHTML = items
      .map((n) => {
        const meta = TYPE_META[n.type] || { colorVar: '--accent' };
        const sel = n.id === state.selectedId ? ' selected' : '';
        const riskBadge = n.metrics.riskCount > 0 ? `<span class="risk-pip">${n.metrics.riskCount}⚠</span>` : '';
        const clean = cleanDisplayName(n.displayName);
        return `<li>
          <button type="button" class="comp-item${sel}" data-id="${escapeHtml(n.id)}">
            <span class="comp-item-main">
              <span class="type-dot" style="background: var(${meta.colorVar})"></span>
              <span class="comp-name" title="${escapeHtml(n.displayName)}">${escapeHtml(clean)}</span>
            </span>
            ${riskBadge}
          </button>
        </li>`;
      })
      .join('');

    $$('.comp-item').forEach((btn) => {
      btn.addEventListener('click', () => selectComponent(btn.dataset.id));
    });
  }

  function renderGraph() {
    const svg = $('#graph-svg');
    const visibleNodes = getVisibleGraphNodes();
    const blast = state.selectedId ? computeBlastRadius(state.selectedId, state.blastDepth) : null;
    const isIsolating = Boolean(state.blastMode && state.selectedId && blast);
    const { laneWidth, maxHeight, renderedNodes, laneMeta } = computeLayout(visibleNodes, blast);
    const visibleIds = new Set(renderedNodes.map((n) => n.id));

    const parts = [];
    parts.push(`<defs>
      <marker id="arrow-declared" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--border-strong)"/>
      </marker>
      <marker id="arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)"/>
      </marker>
      <marker id="arrow-static" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--high)"/>
      </marker>
    </defs>`);

    // Swimlanes
    LANES.forEach((title, idx) => {
      const lx = idx * laneWidth + 6;
      const lm = laneMeta[idx];
      const countTxt = lm ? ` (${lm.total})` : '';
      parts.push(`<rect class="lane-bg" x="${lx}" y="8" width="${laneWidth - 12}" height="${maxHeight - 16}" rx="10"></rect>`);
      parts.push(`<text class="lane-title" x="${lx + 14}" y="32">${escapeHtml(title + countTxt)}</text>`);
    });

    // Roll up field edges to parent table when column nodes are collapsed so architecture edges remain visible!
    const renderedEdges = [];
    const seenEdgePairs = new Set();
    for (const e of state.atlas.edges) {
      if (state.evidenceFilter !== 'all' && e.evidenceType !== state.evidenceFilter) continue;
      let fromId = e.from;
      let toId = e.to;
      if (!visibleIds.has(fromId) && fromId.startsWith('field:')) {
        fromId = `table:${fromId.slice(6).split('.')[0]}`;
      }
      if (!visibleIds.has(toId) && toId.startsWith('field:')) {
        toId = `table:${toId.slice(6).split('.')[0]}`;
      }
      if (!visibleIds.has(fromId) || !visibleIds.has(toId) || fromId === toId) continue;

      const pairKey = `${fromId}->${toId}:${e.evidenceType}`;
      if (!state.showFieldsInGraph && seenEdgePairs.has(pairKey)) continue;
      seenEdgePairs.add(pairKey);
      renderedEdges.push({ ...e, drawFrom: fromId, drawTo: toId });
    }

    for (const e of renderedEdges) {
      const a = state.positions.get(e.drawFrom);
      const b = state.positions.get(e.drawTo);
      if (!a || !b) continue;

      const forward = a.x <= b.x;
      const x1 = forward ? a.x + a.w : a.x;
      const y1 = a.y + a.h / 2;
      const x2 = forward ? b.x : b.x + b.w;
      const y2 = b.y + b.h / 2;
      const dx = Math.max(44, Math.abs(x2 - x1) * 0.45);
      const c1x = forward ? x1 + dx : x1 - dx;
      const c2x = forward ? x2 - dx : x2 + dx;

      const isDirect = state.selectedId && (e.drawFrom === state.selectedId || e.drawTo === state.selectedId);
      const inBlast = blast && (blast.edgeIds.has(e.id) || (blast.nodeIds.has(e.drawFrom) && blast.nodeIds.has(e.drawTo)));
      const highlighted = isDirect || (isIsolating && inBlast);
      const dimmed = isIsolating && !inBlast;

      const cls = ['edge-path', e.evidenceType, highlighted ? 'highlighted' : '', dimmed ? 'dimmed' : '']
        .filter(Boolean)
        .join(' ');
      const marker = highlighted
        ? e.evidenceType === 'static_ref'
          ? 'url(#arrow-static)'
          : 'url(#arrow-hi)'
        : 'url(#arrow-declared)';

      parts.push(
        `<path class="${cls}" d="M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}" marker-end="${marker}"><title>${escapeHtml(e.label)} (${escapeHtml(e.receipt.file)}:${e.receipt.line})</title></path>`
      );
    }

    // Nodes
    for (const n of renderedNodes) {
      const pos = state.positions.get(n.id);
      if (!pos) continue;
      const meta = TYPE_META[n.type] || { colorVar: '--accent', label: n.type };
      const isSelected = n.id === state.selectedId;
      const isImpacted = Boolean(blast && !isSelected && blast.nodeIds.has(n.id));
      const isDimmed = isIsolating && !isSelected && !isImpacted;
      const cls = ['node-group', isSelected ? 'selected' : '', isImpacted ? 'impacted' : '', isDimmed ? 'dimmed' : '']
        .filter(Boolean)
        .join(' ');

      const cleanTitle = cleanDisplayName(n.displayName);
      const shortTitle = cleanTitle.length > 26 ? cleanTitle.slice(0, 25) + '…' : cleanTitle;
      const subText = `${n.type.replace('_', ' ')} · ${n.metrics.directImpactCount} impact`;

      parts.push(`<g class="${cls}" data-id="${escapeHtml(n.id)}" transform="translate(${pos.x},${pos.y})">
        <title>${escapeHtml(n.displayName)}</title>
        <rect class="node-rect" width="${pos.w}" height="${pos.h}"></rect>
        <rect x="0" y="0" width="5" height="${pos.h}" rx="3" fill="var(${meta.colorVar})"></rect>
        <text class="node-title" x="14" y="23">${escapeHtml(shortTitle)}</text>
        <text class="node-sub" x="14" y="40">${escapeHtml(subText)}</text>
        ${n.metrics.riskCount > 0 ? `<circle cx="${pos.w - 14}" cy="14" r="8" fill="var(--critical)"></circle><text x="${pos.w - 14}" y="18" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">${n.metrics.riskCount}</text>` : ''}
      </g>`);
    }

    // Collapsible Lane Expand/Collapse Pills for large enterprise solutions
    for (const lm of laneMeta) {
      if (lm.total <= MAX_PER_LANE) continue;
      const label = lm.expanded
        ? `− Collapse to top ${MAX_PER_LANE}`
        : `+ Show ${lm.hiddenCount} more (${lm.total} total)`;
      parts.push(`<g class="lane-more-btn" data-lane="${lm.laneIdx}" transform="translate(${lm.buttonX},${lm.buttonY})">
        <rect width="${lm.buttonW}" height="32"></rect>
        <text x="${lm.buttonW / 2}" y="20" text-anchor="middle">${escapeHtml(label)}</text>
      </g>`);
    }

    svg.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    svg.innerHTML = parts.join('');

    $$('#graph-svg .node-group').forEach((g) => {
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectComponent(g.dataset.id, { center: false });
      });
    });

    $$('#graph-svg .lane-more-btn').forEach((g) => {
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const idx = Number(g.dataset.lane);
        if (state.expandedLanes.has(idx)) state.expandedLanes.delete(idx);
        else state.expandedLanes.add(idx);
        renderGraph();
      });
    });
  }

  function renderRiskCardHtml(r) {
    const comp = state.nodesById.get(r.componentId);
    const recipe = buildFixRecipe(r, state.atlas);
    const compLabel = comp ? cleanDisplayName(comp.displayName) : '';
    return `<article class="risk-card sev-${r.severity}">
      <div class="risk-card-top">
        <div>
          <span class="sev-tag ${r.severity}">${escapeHtml(r.severity)}</span>
          <code style="margin-left:0.4rem;font-size:0.76rem;color:var(--muted)">${escapeHtml(r.ruleId)}</code>
          ${r.solution ? `<span class="muted" style="margin-left:0.4rem;font-size:0.73rem">[${escapeHtml(r.solution)}]</span>` : ''}
        </div>
        <div style="display:flex;gap:0.35rem;flex-wrap:wrap;">
          <button type="button" class="mini-btn copy-ai-fix no-print" data-risk-id="${escapeHtml(r.id)}">✨ Copy AI Refactor Prompt</button>
          ${comp ? `<button type="button" class="mini-btn jump-node no-print" data-id="${escapeHtml(comp.id)}">Inspect ${escapeHtml(compLabel)} →</button>` : ''}
        </div>
      </div>
      <h3>${escapeHtml(cleanDisplayName(r.title))}</h3>
      <p>${escapeHtml(r.summary)}</p>
      <p><strong>Remediation:</strong> ${escapeHtml(r.remediation)}</p>
      <div class="receipt-box">
        <div class="receipt-meta">
          <span>${escapeHtml(r.receipt.file)}:${r.receipt.line}</span>
          <span>${escapeHtml(r.receipt.evidenceType)}</span>
        </div>
        <div class="receipt-excerpt">${escapeHtml(r.receipt.excerpt)}</div>
      </div>
      <details class="fix-details no-print">
        <summary>View Before / After Fix Recipe (${escapeHtml(recipe.language)})</summary>
        <div class="fix-grid">
          <div class="fix-pane"><span class="muted" style="font-size:0.72rem;font-weight:700">BEFORE</span><pre>${escapeHtml(recipe.before)}</pre></div>
          <div class="fix-pane"><span style="color:var(--ok);font-size:0.72rem;font-weight:700">AFTER (RECOMMENDED)</span><pre>${escapeHtml(recipe.after)}</pre></div>
        </div>
      </details>
    </article>`;
  }

  function renderRisks() {
    const q = state.riskQuery.trim().toLowerCase();
    const list = state.atlas.risks.filter((r) => {
      if (state.riskSeverity !== 'all' && r.severity !== state.riskSeverity) return false;
      if (!q) return true;
      return (
        r.ruleId.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q) ||
        r.receipt.file.toLowerCase().includes(q) ||
        (r.category || '').toLowerCase().includes(q)
      );
    });
    $('#risk-formula').textContent =
      `ALM Readiness Score: ${state.atlas.stats.riskSummary.almReadinessScore}/100 (${state.atlas.stats.riskSummary.grade}) · Formula: ${state.atlas.stats.riskSummary.formula}`;
    const matchEl = $('#risk-match-count');
    if (matchEl) matchEl.textContent = `${list.length} of ${state.atlas.risks.length} findings`;

    if (list.length === 0) {
      $('#risk-list').innerHTML = '<p class="muted">No risk findings match the current filter.</p>';
      return;
    }

    if (state.groupRisksByRule) {
      const groups = new Map();
      for (const r of list) {
        if (!groups.has(r.ruleId)) groups.set(r.ruleId, []);
        groups.get(r.ruleId).push(r);
      }
      const sevOrder = { critical: 0, high: 1, medium: 2 };
      const sortedGroups = [...groups.entries()].sort(
        (a, b) =>
          (sevOrder[a[1][0].severity] ?? 9) - (sevOrder[b[1][0].severity] ?? 9) ||
          b[1].length - a[1].length
      );
      $('#risk-list').innerHTML = sortedGroups
        .map(([ruleId, items], idx) => {
          const topSev = items[0].severity;
          const openAttr = idx === 0 ? ' open' : '';
          return `<details class="rule-group sev-${topSev}"${openAttr}>
            <summary class="rule-group-summary">
              <span class="rule-group-left">
                <span class="sev-tag ${topSev}">${escapeHtml(topSev)}</span>
                <code>${escapeHtml(ruleId)}</code>
                <span class="muted" style="font-weight:400;font-size:0.82rem">${escapeHtml(items[0].category || 'alm')}</span>
              </span>
              <span class="count-chip">${items.length} ${items.length === 1 ? 'finding' : 'findings'}</span>
            </summary>
            <div class="rule-group-body">${items.map(renderRiskCardHtml).join('')}</div>
          </details>`;
        })
        .join('');
    } else {
      $('#risk-list').innerHTML = list.map(renderRiskCardHtml).join('');
    }

    $$('.copy-ai-fix').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const finding = state.atlas.risks.find((x) => x.id === btn.dataset.riskId);
        if (!finding || !navigator.clipboard) return;
        const recipe = buildFixRecipe(finding, state.atlas);
        await navigator.clipboard.writeText(recipe.aiRefactorPrompt);
        btn.textContent = '✓ Prompt Copied';
        setTimeout(() => { btn.textContent = '✨ Copy AI Refactor Prompt'; }, 1400);
      });
    });

    $$('.jump-node').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab('graph');
        selectComponent(btn.dataset.id);
        state.blastMode = true;
        $('#blast-mode').checked = true;
        renderGraph();
      });
    });
  }

  function renderDossier() {
    const empty = $('#dossier-empty');
    const content = $('#dossier-content');
    if (!state.selectedId || !state.nodesById.has(state.selectedId)) {
      empty.hidden = false;
      content.hidden = true;
      const st = state.atlas.stats;
      $('#overview-cards').innerHTML = `
        <div class="stat-card"><strong>${st.nodeCount}</strong><span>Indexed Components</span></div>
        <div class="stat-card"><strong>${st.edgeCount}</strong><span>Citation-Pinned Edges</span></div>
        <div class="stat-card"><strong>${st.evidenceCounts.declared}</strong><span>Declared XML/JSON</span></div>
        <div class="stat-card"><strong>${st.evidenceCounts.static_ref}</strong><span>Static Code Refs</span></div>
      `;
      return;
    }

    empty.hidden = true;
    content.hidden = false;
    const node = state.nodesById.get(state.selectedId);
    const blast = computeBlastRadius(node.id, state.blastDepth);
    const directEdges = state.atlas.edges.filter((e) => e.from === node.id || e.to === node.id);
    const risks = state.atlas.risks.filter((r) => r.componentId === node.id);

    $('#d-type-pill').textContent = node.type.replace('_', ' ');
    $('#d-title').textContent = cleanDisplayName(node.displayName);
    $('#d-title').title = node.displayName;
    $('#d-urn').textContent = node.urn;

    $('#d-metrics').innerHTML = `
      <div class="stat-card"><strong>${node.metrics.inDegree}</strong><span>Inbound</span></div>
      <div class="stat-card"><strong>${node.metrics.outDegree}</strong><span>Outbound</span></div>
      <div class="stat-card"><strong>${risks.length}</strong><span>Risks</span></div>
    `;

    const primaryReceipt = node.receipts?.[0];
    const metaRows = Object.entries(node.metadata || {})
      .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
      .map(([k, v]) => `<div><span class="muted">${escapeHtml(k)}:</span> <code>${escapeHtml(v)}</code></div>`)
      .join('');

    $('#d-meta').innerHTML = `
      ${metaRows}
      ${primaryReceipt ? `<div class="receipt-box">
        <div class="receipt-meta"><span>${escapeHtml(primaryReceipt.file)}:${primaryReceipt.line}</span><span>${escapeHtml(primaryReceipt.evidenceType)}</span></div>
        <div class="receipt-excerpt">${escapeHtml(primaryReceipt.excerpt)}</div>
      </div>` : ''}
    `;

    const riskSec = $('#d-risks-section');
    if (risks.length > 0) {
      riskSec.hidden = false;
      $('#d-risks').innerHTML = risks
        .map(
          (r) => `<div class="edge-card" style="border-left: 3px solid var(--${r.severity})">
            <div><span class="sev-tag ${r.severity}">${escapeHtml(r.severity)}</span> <strong>${escapeHtml(r.ruleId)}</strong></div>
            <div style="margin-top:0.25rem">${escapeHtml(r.title)}</div>
            <div class="muted" style="font-size:0.75rem;margin-top:0.2rem">${escapeHtml(r.receipt.file)}:${r.receipt.line}</div>
          </div>`
        )
        .join('');
    } else {
      riskSec.hidden = true;
    }

    $('#d-blast-count').textContent = String(blast.items.length);
    $('#d-blast').innerHTML =
      blast.items.length === 0
        ? '<p class="muted">No connected components within selected hop depth.</p>'
        : blast.items
            .map(
              (item) => `<div class="edge-card">
                <div><button type="button" class="edge-link" data-id="${escapeHtml(item.node.id)}">${escapeHtml(item.node.displayName)}</button></div>
                <div class="muted" style="font-size:0.73rem">Hop ${item.depth} · ${escapeHtml(item.edge.label)} · ${escapeHtml(item.edge.receipt.file)}:${item.edge.receipt.line}</div>
              </div>`
            )
            .join('');

    $('#d-edge-count').textContent = String(directEdges.length);
    $('#d-edges').innerHTML = directEdges
      .map((e) => {
        const otherId = e.from === node.id ? e.to : e.from;
        const other = state.nodesById.get(otherId);
        const dirArrow = e.from === node.id ? '→' : '←';
        return `<div class="edge-card">
          <div>${dirArrow} <button type="button" class="edge-link" data-id="${escapeHtml(otherId)}">${escapeHtml(other ? other.displayName : otherId)}</button></div>
          <div class="muted" style="font-size:0.73rem">${escapeHtml(e.label)} (${escapeHtml(e.evidenceType)})</div>
          <div class="receipt-box">
            <div class="receipt-meta"><span>${escapeHtml(e.receipt.file)}:${e.receipt.line}</span></div>
            <div class="receipt-excerpt">${escapeHtml(e.receipt.excerpt)}</div>
          </div>
        </div>`;
      })
      .join('');

    $$('.dossier .edge-link').forEach((btn) => {
      btn.addEventListener('click', () => selectComponent(btn.dataset.id));
    });
  }

  function renderExport() {
    const safeId = (id) => id.replace(/[^a-zA-Z0-9_]/g, '_');
    const safeLabel = (s) => String(s).replace(/"/g, "'");
    const lines = ['flowchart LR'];
    const coreNodes = state.atlas.nodes.filter((n) => n.type !== 'field');
    const coreSet = new Set(coreNodes.map((n) => n.id));
    for (const n of coreNodes) {
      const badge = n.metrics.riskCount ? ` [${n.metrics.riskCount} ${n.metrics.riskCount === 1 ? 'risk' : 'risks'}]` : '';
      lines.push(`  ${safeId(n.id)}["${safeLabel(n.displayName)}${badge}"]`);
    }
    const seen = new Set();
    for (const e of state.atlas.edges) {
      let from = e.from.startsWith('field:') ? `table:${e.from.slice(6).split('.')[0]}` : e.from;
      let to = e.to.startsWith('field:') ? `table:${e.to.slice(6).split('.')[0]}` : e.to;
      if (!coreSet.has(from) || !coreSet.has(to) || from === to) continue;
      const k = `${from}->${to}:${e.evidenceType}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const arrow = e.evidenceType === 'declared' ? '-->' : '-.->';
      lines.push(`  ${safeId(from)} ${arrow}|"${safeLabel(e.label)}"| ${safeId(to)}`);
    }
    $('#mermaid-out').textContent = lines.join('\n');

    $('#mcp-out').textContent = [
      '# Public Remote Streamable HTTP MCP (Cloudflare Workers — live, no auth required)',
      REMOTE_MCP_URL,
      '',
      '# Local stdio MCP (Claude Code / Codex / Antigravity on your own unpacked solution)',
      'claude mcp add --transport stdio dataverse-atlas -- node "/path/to/dataverse-solution-atlas/src/mcp-server.mjs" --atlas "/path/to/atlas.json"',
      '',
      '# JSON-RPC 2.0 quick test',
      `curl -X POST ${REMOTE_MCP_URL} -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    ].join('\n');
  }

  function selectComponent(id, { center = true } = {}) {
    state.selectedId = id;
    if (id && id.startsWith('field:')) {
      state.showFieldsInGraph = true;
      $('#toggle-fields').checked = true;
    }
    renderComponentList();
    renderGraph();
    if (center && id) centerOnNode(id);
    renderDossier();
  }

  function switchAuditSubTab(subName) {
    state.auditSubTab = subName;
    $$('.subtab-btn').forEach((b) => {
      const on = b.dataset.subtab === subName;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $$('#view-audit .subpanel').forEach((p) => {
      p.hidden = p.id !== `subpanel-${subName}`;
    });
  }

  function switchTab(tabName) {
    // Support legacy sub-view names cleanly (risks/architecture/whatif -> audit sub-tab)
    if (tabName === 'risks' || tabName === 'architecture' || tabName === 'whatif') {
      switchAuditSubTab(tabName);
      tabName = 'audit';
    }
    state.activeTab = tabName;
    $$('.tab-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tabName)));
    $$('.view-panel').forEach((p) => {
      p.hidden = p.id !== `view-${tabName}`;
    });
    const ws = $('#workspace');
    if (ws) ws.setAttribute('data-mode', tabName === 'graph' ? 'graph' : 'full');
    if (tabName === 'graph') fitGraphToView();
  }

  const ROLE_VERBS = ['Create', 'Read', 'Write', 'Delete', 'Append', 'AppendTo', 'Assign', 'Share'];

  function buildRoleMatrixRows() {
    const roles = (state.atlas?.nodes || []).filter((n) => n.type === 'security_role');
    const rows = [];
    for (const role of roles) {
      const byTable = new Map();
      for (const p of role.metadata?.privileges || []) {
        const tbl = String(p.table || '').toLowerCase();
        if (!tbl) continue;
        if (!byTable.has(tbl)) byTable.set(tbl, {});
        byTable.get(tbl)[p.verb] = p.level;
      }
      for (const [table, verbs] of [...byTable.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        rows.push({
          roleId: role.id,
          roleName: role.displayName,
          table,
          verbs,
          hasGlobalDelete: String(verbs.Delete || '').toLowerCase() === 'global',
        });
      }
    }
    return { roles, rows };
  }

  function renderDepthCell(verb, level) {
    if (!level) return '<span class="muted">—</span>';
    const norm = String(level).toLowerCase();
    const isDanger = verb === 'Delete' && norm === 'global';
    const meta =
      norm === 'global'
        ? { sym: '●', label: 'Global', cls: isDanger ? 'depth-danger' : 'depth-global' }
        : norm === 'deep'
          ? { sym: '◕', label: 'Deep', cls: 'depth-deep' }
          : norm === 'local'
            ? { sym: '◑', label: 'Local', cls: 'depth-local' }
            : norm === 'basic'
              ? { sym: '◔', label: 'Basic', cls: 'depth-basic' }
              : { sym: '○', label: level, cls: 'muted' };
    return `<span class="depth-badge ${meta.cls}" title="${escapeHtml(verb)}: ${escapeHtml(level)}">${meta.sym} ${escapeHtml(meta.label)}</span>`;
  }

  function renderRolesMatrix() {
    const wrap = $('#role-matrix-wrap');
    if (!wrap || !state.atlas) return;
    const { roles, rows } = buildRoleMatrixRows();
    if ($('#roles-tab-count')) $('#roles-tab-count').textContent = String(roles.length);

    const sel = $('#role-filter-select');
    if (sel) {
      const prev = state.roleFilter;
      sel.innerHTML =
        `<option value="all">All Security Roles (${roles.length})</option>` +
        roles.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.displayName)}</option>`).join('');
      sel.value = roles.some((r) => r.id === prev) ? prev : 'all';
      state.roleFilter = sel.value;
    }

    const q = state.roleTableQuery.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (state.roleFilter !== 'all' && r.roleId !== state.roleFilter) return false;
      if (state.roleGlobalDeleteOnly && !r.hasGlobalDelete) return false;
      if (q && !r.table.includes(q) && !r.roleName.toLowerCase().includes(q)) return false;
      return true;
    });

    const globalDeleteCount = rows.filter((r) => r.hasGlobalDelete).length;
    if ($('#roles-summary')) {
      $('#roles-summary').textContent =
        `${roles.length} Security ${roles.length === 1 ? 'Role' : 'Roles'} · ${rows.length} Table Privilege Rows · ${globalDeleteCount} Org-Wide (Global) Delete Grants`;
    }
    if ($('#role-match-count')) {
      $('#role-match-count').textContent = `${filtered.length} of ${rows.length} rows`;
    }

    if (filtered.length === 0) {
      wrap.innerHTML =
        '<p class="muted" style="padding:1rem;">No Security Role table privileges match the current filter.</p>';
      return;
    }

    const headerCells = ROLE_VERBS.map((v) => `<th>${v}</th>`).join('');
    const bodyRows = filtered
      .map((r) => {
        const tblNode = state.nodesById.get(`table:${r.table}`);
        const tblCell = tblNode
          ? `<button type="button" class="edge-link role-jump" data-id="${escapeHtml(tblNode.id)}">${escapeHtml(r.table)}</button>`
          : `<code>${escapeHtml(r.table)}</code>`;
        const roleCell = `<button type="button" class="edge-link role-jump" data-id="${escapeHtml(r.roleId)}">${escapeHtml(r.roleName)}</button>`;
        const verbCells = ROLE_VERBS.map((v) => `<td>${renderDepthCell(v, r.verbs[v])}</td>`).join('');
        return `<tr><td>${roleCell}</td><td>${tblCell}</td>${verbCells}</tr>`;
      })
      .join('');

    wrap.innerHTML = `<table class="role-matrix"><thead><tr><th>Security Role</th><th>Dataverse Table</th>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;

    $$('#role-matrix-wrap .role-jump').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab('graph');
        selectComponent(btn.dataset.id);
      });
    });
  }

  function renderArchitecture() {
    if (!state.atlas || !$('#arch-health-cards')) return;
    const health = computeHealthScore(state.atlas);
    const split = recommendSolutionSplit(state.atlas);
    state.lastHealth = health;
    state.lastSplit = split;

    const scoreColor = health.score >= 85 ? 'var(--ok)' : health.score >= 60 ? 'var(--high)' : 'var(--critical)';
    $('#arch-health-cards').innerHTML = `
      <div class="stat-card"><strong style="color:${scoreColor}">${health.score}/100 (${escapeHtml(health.letterGrade)})</strong><span>Architecture Health</span></div>
      <div class="stat-card"><strong>${health.almReadinessScore}/100</strong><span>ALM Readiness</span></div>
      <div class="stat-card"><strong style="color:${health.cycleCount > 0 ? 'var(--critical)' : 'var(--ok)'}">${health.cycleCount}</strong><span>Circular Dependencies</span></div>
      <div class="stat-card"><strong>${split.upwardViolationCount}</strong><span>Upward Layer Couplings</span></div>
      <div class="stat-card"><strong>${split.recommendedDeploymentOrder.length} Layers</strong><span>Recommended Split</span></div>
    `;
    if ($('#arch-subtitle')) {
      $('#arch-subtitle').textContent = `Formula: ${health.formula} · Recommended Managed Order: ${split.recommendedDeploymentOrder.join(' → ') || 'Single Solution'}`;
    }

    const cycEl = $('#arch-cycles');
    if (split.circularDependencies.cycleCount === 0) {
      cycEl.innerHTML = '<article class="risk-card" style="border-left-color:var(--ok)"><strong>No circular dependencies detected</strong> — component graph is acyclic.</article>';
    } else {
      cycEl.innerHTML = split.circularDependencies.cycles
        .map(
          (c) => `<article class="risk-card sev-critical">
            <div class="risk-card-top">
              <span class="sev-tag critical">${c.kind === 'self_loop' ? 'SELF-LOOP' : `CYCLE · ${c.size} NODES`}</span>
              <code>${escapeHtml(c.relations.join(' → '))}</code>
            </div>
            <h3>${escapeHtml(c.summary)}</h3>
            <div class="layer-card-pills">
              ${c.nodes.map((n) => `<button type="button" class="layer-comp-pill arch-jump" data-id="${escapeHtml(n.id)}">${escapeHtml(n.displayName)} (${escapeHtml(n.type)})</button>`).join('')}
            </div>
          </article>`
        )
        .join('');
    }

    const layersEl = $('#arch-split-layers');
    layersEl.innerHTML = split.layers
      .filter((l) => l.componentCount > 0)
      .map(
        (l) => `<article class="layer-card">
          <div class="risk-card-top">
            <strong>${escapeHtml(l.title)}</strong>
            <span class="count-chip">${l.componentCount}</span>
          </div>
          <p class="muted" style="font-size:0.78rem;margin:0.35rem 0;"><code>${escapeHtml(l.suggestedSolutionName)}</code> — ${escapeHtml(l.description)}</p>
          <div class="layer-card-pills">
            ${l.components
              .slice(0, 14)
              .map((c) => `<button type="button" class="layer-comp-pill arch-jump" data-id="${escapeHtml(c.id)}">${escapeHtml(cleanDisplayName(c.displayName))}</button>`)
              .join('')}
            ${l.components.length > 14 ? `<span class="muted" style="font-size:0.74rem;align-self:center">+${l.components.length - 14} more</span>` : ''}
          </div>
        </article>`
      )
      .join('');

    const upEl = $('#arch-upward-list');
    if (split.upwardViolationCount === 0) {
      upEl.innerHTML = '<article class="risk-card" style="border-left-color:var(--ok)"><strong>Clean Layer Boundaries</strong> — zero lower-layer components depend on higher presentation/automation layers.</article>';
    } else {
      upEl.innerHTML = split.upwardViolations
        .slice(0, 20)
        .map(
          (v) => `<article class="risk-card sev-high">
            <div class="risk-card-top">
              <span class="sev-tag high">UPWARD COUPLING</span>
              <code>${escapeHtml(v.relation)}</code>
            </div>
            <h3>${escapeHtml(v.fromName)} → ${escapeHtml(v.toName)}</h3>
            <p class="muted" style="margin:0.25rem 0 0">${escapeHtml(v.guidance)}</p>
          </article>`
        )
        .join('');
    }

    $$('#subpanel-architecture .arch-jump').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab('graph');
        selectComponent(btn.dataset.id);
      });
    });
  }

  function renderWhatIf() {
    if (!state.atlas || !$('#whatif-targets')) return;
    const ids = [...state.whatIfIds].filter((id) => state.nodesById.has(id));
    state.whatIfIds = new Set(ids);
    if ($('#whatif-tab-count')) $('#whatif-tab-count').textContent = String(ids.length);

    const hasTargets = ids.length > 0;
    if ($('#whatif-highlight-btn')) $('#whatif-highlight-btn').disabled = !hasTargets;
    if ($('#whatif-copy-md-btn')) $('#whatif-copy-md-btn').disabled = !hasTargets;
    if ($('#whatif-clear-btn')) $('#whatif-clear-btn').disabled = !hasTargets;

    $('#whatif-targets').innerHTML = hasTargets
      ? ids
          .map((id) => {
            const n = state.nodesById.get(id);
            return `<span class="whatif-chip">${escapeHtml(cleanDisplayName(n.displayName))} <small class="muted">(${escapeHtml(n.type)})</small><button type="button" class="whatif-rm" data-id="${escapeHtml(id)}" aria-label="Remove">×</button></span>`;
          })
          .join('')
      : '<p class="muted" style="margin:0">No targets selected yet. Search above or click <strong>+ What-If</strong> on any component dossier.</p>';

    $$('#whatif-targets .whatif-rm').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.whatIfIds.delete(btn.dataset.id);
        renderWhatIf();
      });
    });

    const sim = simulateWhatIfChange(state.atlas, ids, state.blastDepth);
    state.whatIfSimulation = sim;

    $('#whatif-summary').innerHTML = hasTargets
      ? `
        <div class="stat-card"><strong>${sim.targets.length}</strong><span>Change Targets</span></div>
        <div class="stat-card"><strong style="color:var(--high)">${sim.totalImpacted}</strong><span>Impacted Components</span></div>
        <div class="stat-card"><strong>${sim.teamGroups.length}</strong><span>Teams to Notify</span></div>
        <div class="stat-card"><strong style="color:${sim.relatedRisks.length ? 'var(--critical)' : 'var(--ok)'}">${sim.relatedRisks.length}</strong><span>Risks in Blast Zone</span></div>
      `
      : '';

    $('#whatif-teams').innerHTML = !hasTargets
      ? '<p class="muted">Add one or more components to generate a team-grouped sign-off checklist.</p>'
      : sim.teamGroups.length === 0
        ? '<article class="risk-card" style="border-left-color:var(--ok)"><strong>Zero downstream or upstream dependents found</strong> — safe to modify or deprecate independently.</article>'
        : sim.teamGroups
            .map(
              (tg) => `<article class="risk-card" style="border-left-color:var(--accent)">
                <div class="risk-card-top">
                  <strong>${escapeHtml(tg.label)}</strong>
                  <span class="count-chip">${tg.items.length} impacted</span>
                </div>
                <div class="layer-card-pills">
                  ${tg.items
                    .map(
                      (it) =>
                        `<button type="button" class="layer-comp-pill wi-jump" data-id="${escapeHtml(it.id)}" title="Hop ${it.depth} via ${escapeHtml(it.viaRelation)}">${escapeHtml(cleanDisplayName(it.displayName))} <small>(hop ${it.depth})</small></button>`
                    )
                    .join('')}
                </div>
              </article>`
            )
            .join('');

    $('#whatif-teardown').innerHTML = !hasTargets
      ? ''
      : sim.safeTeardownOrder
          .map(
            (st) => `<article class="risk-card" style="border-left-color:var(--high)">
              <div class="risk-card-top">
                <span class="sev-tag medium">STEP ${st.step}</span>
                <strong>${escapeHtml(st.phase)}</strong>
              </div>
              <p class="muted" style="margin:0.25rem 0 0.45rem;font-size:0.82rem">${escapeHtml(st.rationale)}</p>
              <div class="layer-card-pills">
                ${st.components.map((c) => `<button type="button" class="layer-comp-pill wi-jump" data-id="${escapeHtml(c.id)}">${escapeHtml(cleanDisplayName(c.displayName))}</button>`).join('')}
              </div>
            </article>`
          )
          .join('');

    $$('#subpanel-whatif .wi-jump').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab('graph');
        selectComponent(btn.dataset.id);
      });
    });
  }

  function renderAll() {
    renderTypeFilters();
    renderComponentList();
    renderGraph();
    renderArchitecture();
    renderWhatIf();
    renderRisks();
    renderRolesMatrix();
    renderDossier();
    renderExport();
  }

  function bindEvents() {
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $$('.subtab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchAuditSubTab(btn.dataset.subtab));
    });

    $('#toggle-empty-types')?.addEventListener('click', () => {
      state.showEmptyTypes = !state.showEmptyTypes;
      renderTypeFilters();
    });

    function openDevModal() {
      if ($('#dev-modal')) $('#dev-modal').hidden = false;
    }
    function closeDevModal() {
      if ($('#dev-modal')) $('#dev-modal').hidden = true;
    }
    $('#menu-open-dev-modal')?.addEventListener('click', openDevModal);
    $('#close-dev-modal')?.addEventListener('click', closeDevModal);
    $('#dev-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('#dev-modal')) closeDevModal();
    });

    $$('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.evidenceFilter = btn.dataset.evidence;
        $$('.seg-btn').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        renderGraph();
        renderDossier();
      });
    });

    $('#toggle-fields').addEventListener('change', (ev) => {
      state.showFieldsInGraph = ev.target.checked;
      renderGraph();
    });

    $('#search-input').addEventListener('input', (ev) => {
      state.searchQuery = ev.target.value;
      renderComponentList();
    });

    $('#blast-mode').addEventListener('change', (ev) => {
      state.blastMode = ev.target.checked;
      renderGraph();
    });

    $('#blast-depth').addEventListener('change', (ev) => {
      state.blastDepth = Number(ev.target.value) || 2;
      renderGraph();
      renderDossier();
    });

    $('#d-close').addEventListener('click', () => selectComponent(null));
    $('#d-focus-blast').addEventListener('click', () => {
      state.blastMode = !state.blastMode;
      $('#blast-mode').checked = state.blastMode;
      renderGraph();
    });

    $('#d-copy-urn').addEventListener('click', async () => {
      const node = state.nodesById.get(state.selectedId);
      if (node && navigator.clipboard) {
        await navigator.clipboard.writeText(node.urn);
        $('#d-copy-urn').textContent = 'Copied!';
        setTimeout(() => { $('#d-copy-urn').textContent = 'Copy URN'; }, 1200);
      }
    });

    $('#d-add-whatif')?.addEventListener('click', () => {
      if (!state.selectedId) return;
      state.whatIfIds.add(state.selectedId);
      renderWhatIf();
      showToast(`Added "${cleanDisplayName(state.nodesById.get(state.selectedId)?.displayName || state.selectedId)}" to What-If Simulator`);
    });

    $('#alm-badge')?.addEventListener('click', () => switchTab('architecture'));

    $('#copy-split-md-btn')?.addEventListener('click', async () => {
      if (!state.lastSplit || !state.lastHealth || !navigator.clipboard) return;
      await navigator.clipboard.writeText(formatSolutionSplitMarkdown(state.lastSplit, state.lastHealth));
      showToast('Copied 4-Layer Solution Split Blueprint (Markdown)');
    });

    // What-If Simulator picker & actions
    const wiInput = $('#whatif-search-input');
    const wiSug = $('#whatif-suggestions');
    wiInput?.addEventListener('input', () => {
      const q = wiInput.value.trim().toLowerCase();
      if (!q || !state.atlas) {
        wiSug.hidden = true;
        return;
      }
      const hits = state.atlas.nodes
        .filter((n) => !state.whatIfIds.has(n.id) && (n.displayName.toLowerCase().includes(q) || n.id.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)))
        .slice(0, 12);
      if (!hits.length) {
        wiSug.hidden = true;
        return;
      }
      wiSug.innerHTML = hits
        .map((n) => `<button type="button" class="whatif-sug-item" data-id="${escapeHtml(n.id)}"><span>${escapeHtml(cleanDisplayName(n.displayName))}</span><code class="muted">${escapeHtml(n.type)}</code></button>`)
        .join('');
      wiSug.hidden = false;
      $$('#whatif-suggestions .whatif-sug-item').forEach((b) => {
        b.addEventListener('click', () => {
          state.whatIfIds.add(b.dataset.id);
          wiInput.value = '';
          wiSug.hidden = true;
          renderWhatIf();
        });
      });
    });

    $('#whatif-highlight-btn')?.addEventListener('click', () => {
      const firstId = [...state.whatIfIds][0];
      if (!firstId) return;
      state.blastMode = true;
      $('#blast-mode').checked = true;
      switchTab('graph');
      selectComponent(firstId);
      showToast(`Highlighting What-If impact (${state.whatIfSimulation?.totalImpacted || 0} impacted components)`);
    });

    $('#whatif-copy-md-btn')?.addEventListener('click', async () => {
      if (!state.whatIfSimulation || !navigator.clipboard) return;
      await navigator.clipboard.writeText(formatWhatIfMarkdown(state.whatIfSimulation));
      showToast('Copied What-If CAB / Jira Impact Brief (Markdown)');
    });

    $('#whatif-clear-btn')?.addEventListener('click', () => {
      state.whatIfIds.clear();
      renderWhatIf();
    });

    // Global Command Palette (Ctrl+K / Cmd+K)
    function buildCmdItems(query) {
      const q = (query || '').trim().toLowerCase();
      const actions = [
        { kind: 'Action', title: 'Open Architecture Health & Solution Split Planner', run: () => switchTab('architecture') },
        { kind: 'Action', title: 'Open What-If Change & Deprecation Simulator', run: () => switchTab('whatif') },
        { kind: 'Action', title: 'Open Mermaid Diagram & MCP Setup', run: () => openDevModal() },
        { kind: 'Action', title: 'Export Self-Contained HTML Executive Report (.html)', run: () => $('#menu-export-html')?.click() },
        { kind: 'Action', title: 'Export High-Res Architecture Diagram (.png)', run: () => $('#menu-export-png')?.click() },
        { kind: 'Action', title: 'Export Architecture Diagram (.svg)', run: () => $('#menu-export-svg')?.click() },
        { kind: 'Action', title: 'Open Security Role Privilege Matrix', run: () => switchTab('roles') },
        { kind: 'Action', title: 'Load Demo: Risky Unmanaged Hotfix Diff', run: () => $('#demo-risky-diff-btn')?.click() },
        { kind: 'Action', title: 'Load Demo: Clean Managed Release (Grade A+)', run: () => $('#demo-clean-managed-btn')?.click() },
        { kind: 'Action', title: 'Toggle Dark / Light Engineering Theme', run: () => $('#theme-toggle')?.click() },
      ];

      const items = [];
      for (const act of actions) {
        if (!q || act.title.toLowerCase().includes(q) || act.kind.toLowerCase().includes(q)) items.push(act);
      }
      if (state.atlas) {
        for (const n of state.atlas.nodes) {
          const label = cleanDisplayName(n.displayName);
          if (!q || label.toLowerCase().includes(q) || n.id.toLowerCase().includes(q) || n.type.toLowerCase().includes(q)) {
            items.push({
              kind: n.type,
              title: `${label} (${n.id})`,
              run: () => {
                switchTab('graph');
                selectComponent(n.id);
              },
            });
          }
          if (items.length >= 26) break;
        }
        for (const r of state.atlas.risks || []) {
          if (items.length >= 34) break;
          if (!q || r.ruleId.toLowerCase().includes(q) || r.title.toLowerCase().includes(q)) {
            items.push({
              kind: `Risk · ${r.severity}`,
              title: `${r.ruleId}: ${r.title}`,
              run: () => {
                switchTab('risks');
                state.riskQuery = r.ruleId;
                if ($('#risk-search')) $('#risk-search').value = r.ruleId;
                renderRisks();
              },
            });
          }
        }
      }
      return items.slice(0, 24);
    }

    function renderCmdPalette() {
      const list = $('#cmd-results');
      if (!list) return;
      state.cmdItems = buildCmdItems($('#cmd-input')?.value || '');
      state.cmdIndex = Math.min(state.cmdIndex, Math.max(0, state.cmdItems.length - 1));
      list.innerHTML = state.cmdItems.length
        ? state.cmdItems
            .map(
              (it, idx) =>
                `<li class="cmd-item ${idx === state.cmdIndex ? 'active' : ''}" data-idx="${idx}" role="option"><span>${escapeHtml(it.title)}</span><span class="cmd-item-kind">${escapeHtml(it.kind)}</span></li>`
            )
            .join('')
        : '<li class="cmd-item muted">No matching components, risks, or commands.</li>';
      $$('#cmd-results .cmd-item[data-idx]').forEach((li) => {
        li.addEventListener('click', () => {
          const item = state.cmdItems[Number(li.dataset.idx)];
          closeCmdPalette();
          item?.run();
        });
      });
    }

    function openCmdPalette() {
      state.cmdOpen = true;
      state.cmdIndex = 0;
      $('#cmd-palette').hidden = false;
      $('#cmd-input').value = '';
      renderCmdPalette();
      $('#cmd-input').focus();
    }

    function closeCmdPalette() {
      state.cmdOpen = false;
      if ($('#cmd-palette')) $('#cmd-palette').hidden = true;
    }

    $('#cmd-k-btn')?.addEventListener('click', () => openCmdPalette());
    $('#cmd-palette')?.addEventListener('click', (ev) => {
      if (ev.target === $('#cmd-palette')) closeCmdPalette();
    });
    $('#cmd-input')?.addEventListener('input', () => {
      state.cmdIndex = 0;
      renderCmdPalette();
    });
    $('#cmd-input')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        state.cmdIndex = Math.min(state.cmdItems.length - 1, state.cmdIndex + 1);
        renderCmdPalette();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        state.cmdIndex = Math.max(0, state.cmdIndex - 1);
        renderCmdPalette();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        const item = state.cmdItems[state.cmdIndex];
        closeCmdPalette();
        item?.run();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeCmdPalette();
      }
    });

    $('#copy-mermaid').addEventListener('click', async () => {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText($('#mermaid-out').textContent);
        $('#copy-mermaid').textContent = 'Copied!';
        setTimeout(() => { $('#copy-mermaid').textContent = 'Copy Mermaid'; }, 1200);
      }
    });

    $('#copy-mcp').addEventListener('click', async () => {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText($('#mcp-out').textContent);
        $('#copy-mcp').textContent = 'Copied!';
        setTimeout(() => { $('#copy-mcp').textContent = 'Copy Command'; }, 1200);
      }
    });

    $('#probe-mcp').addEventListener('click', async () => {
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'solution_overview', arguments: {} },
      });
      const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
      const endpoint = isLocal ? './mcp' : REMOTE_MCP_URL;
      $('#mcp-probe-out').textContent = `Sending JSON-RPC 2.0 tools/call (solution_overview) to ${endpoint}…`;
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          throw new Error(`Unexpected response (${res.status}) from ${endpoint}`);
        }
        const data = await res.json();
        const text = data?.result?.content?.[0]?.text || JSON.stringify(data, null, 2);
        $('#mcp-probe-out').textContent = `// Live response from ${endpoint}\n` + JSON.stringify(JSON.parse(text), null, 2);
      } catch (err) {
        $('#mcp-probe-out').textContent = `MCP probe error (${endpoint}): ${err.message}`;
      }
    });

    // Browser-local .zip / atlas.json / unpacked folder loaders (100% client-side privacy)
    async function parseDroppedFile(file) {
      if (file.name.toLowerCase().endsWith('.zip')) {
        const buf = await file.arrayBuffer();
        const fileMap = await extractZipTextFiles(buf);
        return buildSolutionAtlasFromFiles(fileMap, file.name.replace(/\.zip$/i, ''));
      }
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !parsed.solution) {
        throw new Error('File does not look like a valid Dataverse Solution Atlas JSON or Solution .zip.');
      }
      return parsed;
    }

    function formatDiffMarkdown(diff) {
      const sign = diff.almScoreDelta > 0 ? `+${diff.almScoreDelta}` : String(diff.almScoreDelta);
      const lines = [
        `## Dataverse Solution Atlas — ALM Diff (${diff.base.uniqueName} v${diff.base.version} → v${diff.target.version})`,
        `- **ALM Score:** ${diff.base.almReadinessScore} → ${diff.target.almReadinessScore} (${sign})`,
        `- **Layer Transition:** \`${diff.managedTransition}\``,
        `- **Components:** +${diff.counts.addedNodes} added / −${diff.counts.removedNodes} removed`,
        `- **ALM Risks:** +${diff.counts.newRisks} new / −${diff.counts.resolvedRisks} resolved`,
        `- **Security Role Privilege Drift:** +${diff.counts.privilegeEscalations || 0} escalated / −${diff.counts.privilegeReductions || 0} tightened`,
      ];
      if (diff.rolePrivilegeDrifts?.length) {
        lines.push('', '### Security Role Privilege Drift');
        diff.rolePrivilegeDrifts.slice(0, 25).forEach((d) =>
          lines.push(`- [${d.direction.toUpperCase()}] \`${d.roleName}\` · \`${d.table}.${d.verb}\`: ${d.fromLevel} → ${d.toLevel}`)
        );
      }
      if (diff.newRisks.length) {
        lines.push('', '### New Risks');
        diff.newRisks.forEach((r) => lines.push(`- [${r.severity.toUpperCase()}] \`${r.ruleId}\` — ${r.title} (\`${r.receipt.file}:${r.receipt.line}\`)`));
      }
      if (diff.resolvedRisks.length) {
        lines.push('', '### Resolved Risks');
        diff.resolvedRisks.forEach((r) => lines.push(`- ~~[${r.severity.toUpperCase()}] \`${r.ruleId}\`~~ — ${r.title}`));
      }
      return lines.join('\n');
    }

    function renderDiffResult(diff) {
      state.lastDiff = diff;
      $('#copy-pr-md').hidden = false;
      const sign = diff.almScoreDelta > 0 ? `+${diff.almScoreDelta}` : String(diff.almScoreDelta);
      const transLabels = {
        unchanged: 'Unchanged',
        unmanaged_to_managed: 'Unmanaged → Managed',
        managed_to_unmanaged_warning: 'Managed → Unmanaged ⚠',
      };
      const transLabel = transLabels[diff.managedTransition] || diff.managedTransition;
      $('#diff-summary').innerHTML = `
        <div class="stat-card"><strong>${diff.base.almReadinessScore} → ${diff.target.almReadinessScore} (${sign})</strong><span>ALM Score Delta</span></div>
        <div class="stat-card"><strong>+${diff.counts.addedNodes} / −${diff.counts.removedNodes}</strong><span>Components</span></div>
        <div class="stat-card"><strong style="color:var(--critical)">+${diff.counts.newRisks}</strong><span>New Risks</span></div>
        <div class="stat-card"><strong style="color:var(--ok)">−${diff.counts.resolvedRisks}</strong><span>Resolved Risks</span></div>
        <div class="stat-card"><strong>+${diff.counts.privilegeEscalations || 0} / −${diff.counts.privilegeReductions || 0}</strong><span>Role Priv Drift</span></div>
        <div class="stat-card"><strong>${escapeHtml(transLabel)}</strong><span>Layer Transition</span></div>
      `;

      const blocks = [];
      for (const d of diff.rolePrivilegeDrifts || []) {
        const isEsc = d.direction === 'escalated';
        blocks.push(`<article class="risk-card ${isEsc ? 'sev-critical' : ''}" style="${isEsc ? '' : 'border-left-color:var(--ok)'}">
          <div class="risk-card-top">
            <span class="sev-tag ${isEsc ? 'critical' : ''}" style="${isEsc ? '' : 'color:var(--ok)'}">${isEsc ? (d.isCriticalDeleteEscalation ? 'PRIVILEGE ESCALATION · GLOBAL DELETE' : 'PRIVILEGE ESCALATION') : 'PRIVILEGE TIGHTENED'}</span>
            <code>${escapeHtml(d.table)}.${escapeHtml(d.verb)}</code>
          </div>
          <h3>${escapeHtml(d.roleName)}: ${escapeHtml(d.fromLevel)} → ${escapeHtml(d.toLevel)}</h3>
        </article>`);
      }
      for (const r of diff.newRisks) {
        blocks.push(`<article class="risk-card sev-critical">
          <div class="risk-card-top"><span class="sev-tag critical">NEW RISK · ${escapeHtml(r.severity)}</span><code>${escapeHtml(r.ruleId)}</code></div>
          <h3>${escapeHtml(r.title)}</h3>
          <p>${escapeHtml(r.receipt.file)}:${r.receipt.line} — ${escapeHtml(r.receipt.excerpt)}</p>
        </article>`);
      }
      for (const r of diff.resolvedRisks) {
        blocks.push(`<article class="risk-card" style="border-left-color:var(--ok)">
          <div class="risk-card-top"><span class="sev-tag" style="color:var(--ok)">RESOLVED · ${escapeHtml(r.severity)}</span><code>${escapeHtml(r.ruleId)}</code></div>
          <h3>${escapeHtml(r.title)}</h3>
          <p>${escapeHtml(r.receipt.file)}:${r.receipt.line}</p>
        </article>`);
      }
      for (const n of diff.addedNodes) {
        blocks.push(`<article class="risk-card" style="border-left-color:var(--accent)">
          <div class="risk-card-top"><span class="sev-tag medium">ADDED ${escapeHtml(n.type)}</span><code>${escapeHtml(n.urn)}</code></div>
          <h3>${escapeHtml(n.displayName)}</h3>
        </article>`);
      }
      $('#diff-details').innerHTML = blocks.length
        ? blocks.join('')
        : '<p class="muted">No differences detected between the two snapshots.</p>';
    }

    async function loadMultipleFiles(fileList) {
      const files = [...fileList];
      if (!files.length) return;
      const t0 = performance.now();
      showToast(`Unzipping & parsing ${files.length === 1 ? files[0].name : `${files.length} files`}…`, 0);
      await new Promise((r) => setTimeout(r, 16));
      if (files.length === 1) {
        const parsed = await parseDroppedFile(files[0]);
        applyAtlas(parsed, `Local file: ${files[0].name} (100% browser-local)`);
        const ms = Math.round(performance.now() - t0);
        showToast(`Loaded ${parsed.stats.nodeCount} nodes · ${parsed.stats.riskSummary.total} risks in ${ms}ms (100% browser-local)`);
      } else {
        const atlases = [];
        for (const f of files) atlases.push(await parseDroppedFile(f));
        const merged = mergeSolutionAtlases(atlases);
        applyAtlas(
          merged,
          `Multi-Solution Portfolio (${files.length} files · ${merged.portfolio.collisionCount} layer collisions)`
        );
        const ms = Math.round(performance.now() - t0);
        showToast(`Merged ${files.length} solutions (${merged.stats.nodeCount} nodes, ${merged.portfolio.collisionCount} layer collisions) in ${ms}ms`);
      }
      $('#reset-sample-btn').hidden = false;
    }

    function closeAllMenus() {
      $$('.menu-dropdown').forEach((d) => { d.open = false; });
    }
    document.addEventListener('click', (ev) => {
      if (!ev.target.closest('.menu-dropdown')) closeAllMenus();
    });
    $$('.menu-item').forEach((btn) => {
      btn.addEventListener('click', () => closeAllMenus());
    });

    $('#load-atlas-btn').addEventListener('click', () => $('#load-atlas-file').click());
    $('#load-atlas-file').addEventListener('change', async (ev) => {
      try {
        await loadMultipleFiles(ev.target.files || []);
      } catch (err) {
        $('#sol-subtitle').textContent = `Load error: ${err.message}`;
      } finally {
        ev.target.value = '';
      }
    });

    $('#portfolio-demo-btn')?.addEventListener('click', async () => {
      try {
        const [a1, a2] = await Promise.all([
          fetch('./data/atlas.json').then((r) => r.json()),
          fetch('./data/companion-atlas.json').then((r) => r.json()),
        ]);
        const merged = mergeSolutionAtlases([a1, a2]);
        applyAtlas(
          merged,
          `Portfolio Demo: 2 Solutions · ${merged.portfolio.collisionCount} cross-solution layer collisions`
        );
        $('#reset-sample-btn').hidden = false;
      } catch (err) {
        $('#sol-subtitle').textContent = `Portfolio demo error: ${err.message}`;
      }
    });

    // 1-Click Demo Scenario: Risky Unmanaged Hotfix Diff
    $('#demo-risky-diff-btn')?.addEventListener('click', () => {
      if (!state.atlas) return;
      const hotfix = structuredClone(state.atlas);
      hotfix.solution.version = '1.6.1.99';
      hotfix.solution.managed = false;
      hotfix.risks.unshift(
        {
          id: 'risk-demo-dom',
          ruleId: 'UNSUPPORTED_DOM_MANIPULATION',
          title: 'Unsupported DOM manipulation in form script (window.parent.document)',
          severity: 'high',
          category: 'maintainability',
          componentId: 'web_resource:contoso_opportunity_main_js',
          summary: 'Hotfix script accesses window.parent.document directly, which breaks across Unified Interface wave updates.',
          remediation: 'Use supported formContext.getControl() Client API instead.',
          receipt: { file: 'WebResources/contoso_opportunity_main.js', line: 42, excerpt: 'window.parent.document.getElementById("header_crmFormSelector")', evidenceType: 'static_ref' },
        },
        {
          id: 'risk-demo-retmult',
          ruleId: 'SYNC_PLUGIN_ON_RETRIEVE_MULTIPLE',
          title: 'Synchronous plugin step registered on RetrieveMultiple (opportunity)',
          severity: 'critical',
          category: 'performance',
          componentId: 'plugin_step:hotfix-retrievemultiple',
          summary: 'Runs synchronously on every view, subgrid, and OData list query against opportunity.',
          remediation: 'Enforce visibility with Security Roles or Column Security Profiles.',
          receipt: { file: 'SdkMessageProcessingSteps/HotfixRetrieveMultiple.xml', line: 12, excerpt: '<SdkMessageName>RetrieveMultiple</SdkMessageName>', evidenceType: 'declared' },
        }
      );
      for (const n of hotfix.nodes) {
        if (n.type === 'security_role' && Array.isArray(n.metadata?.privileges)) {
          n.metadata.privileges.push({ name: 'prvDeleteaccount', verb: 'Delete', table: 'account', level: 'Global' });
          break;
        }
      }
      hotfix.stats.riskSummary.critical += 1;
      hotfix.stats.riskSummary.high += 1;
      hotfix.stats.riskSummary.total = hotfix.risks.length;
      hotfix.stats.riskSummary.almReadinessScore = Math.max(0, state.atlas.stats.riskSummary.almReadinessScore - 28);
      hotfix.stats.healthScore = computeHealthScore(hotfix);
      switchTab('diff');
      renderDiffResult(diffAtlases(state.atlas, hotfix));
      showToast('Loaded Risky Unmanaged Hotfix Diff scenario (privilege escalation + new critical risks)');
    });

    // 1-Click Demo Scenario: Clean Managed Release (Grade A+)
    $('#demo-clean-managed-btn')?.addEventListener('click', () => {
      const cleanFiles = new Map([
        [
          'Other/Solution.xml',
          `<ImportExportXml><SolutionManifest><UniqueName>ContosoCleanManaged</UniqueName><LocalizedNames><LocalizedName description="Contoso Clean Managed Release" /></LocalizedNames><Version>2.0.0.0</Version><Managed>1</Managed><Publisher><UniqueName>contoso</UniqueName><CustomizationPrefix>contoso</CustomizationPrefix></Publisher></SolutionManifest></ImportExportXml>`,
        ],
        [
          'Entities/contoso_order/Entity.xml',
          `<Entity><Name>contoso_order</Name><EntityInfo><entity Name="contoso_order"><attributes><attribute PhysicalName="contoso_totalamount"><Type>money</Type></attribute><attribute PhysicalName="contoso_status"><Type>picklist</Type></attribute></attributes></entity></EntityInfo></Entity>`,
        ],
        [
          'environmentvariabledefinitions/contoso_ApiEndpoint/environmentvariabledefinition.xml',
          `<environmentvariabledefinition schemaname="contoso_ApiEndpoint"><displayname default="Order API Endpoint" /><defaultvalue>https://api.contoso.example</defaultvalue></environmentvariabledefinition>`,
        ],
        [
          'connectionreferences/contoso_dataverse/connectionreference.xml',
          `<connectionreference connectionreferencelogicalname="contoso_dataverse"><connectionreferencedisplayname>Dataverse Connection</connectionreferencedisplayname></connectionreference>`,
        ],
        [
          'SdkMessageProcessingSteps/ContosoOrderValidate.xml',
          `<SdkMessageProcessingStep Name="ContosoOrderValidate"><PluginTypeName>Contoso.Orders.OrderValidator</PluginTypeName><PrimaryEntity>contoso_order</PrimaryEntity><SdkMessageName>Update</SdkMessageName><Stage>20</Stage><Mode>1</Mode><StateCode>0</StateCode><AsyncAutoDelete>1</AsyncAutoDelete><FilteringAttributes>contoso_totalamount</FilteringAttributes></SdkMessageProcessingStep>`,
        ],
        [
          'WebResources/contoso_order_form.js',
          `function onLoad(executionContext) { const formContext = executionContext.getFormContext(); formContext.getAttribute("contoso_totalamount")?.setRequiredLevel("required"); }`,
        ],
        [
          'Roles/OrderClerk.xml',
          `<Role name="Contoso Order Clerk"><RolePrivileges><RolePrivilege name="prvReadcontoso_order" level="Local" /><RolePrivilege name="prvWritecontoso_order" level="Basic" /><RolePrivilege name="prvDeletecontoso_order" level="Basic" /></RolePrivileges></Role>`,
        ],
      ]);
      const cleanAtlas = buildSolutionAtlasFromFiles(cleanFiles, 'ContosoCleanManaged');
      applyAtlas(cleanAtlas, 'Demo: Clean Managed Release (100/100 Grade A+)');
      switchTab('architecture');
      $('#reset-sample-btn').hidden = false;
      showToast('Loaded Clean Managed Release (Health 100/100 · Grade A+)');
    });

    $('#load-folder-btn').addEventListener('click', () => $('#load-folder-input').click());
    $('#load-folder-input').addEventListener('change', async (ev) => {
      const fileList = [...(ev.target.files || [])];
      if (!fileList.length) return;
      try {
        const fileMap = new Map();
        const textExts = ['.xml', '.xaml', '.json', '.cs', '.js', '.ts', '.liquid', '.html'];
        for (const f of fileList) {
          const rel = (f.webkitRelativePath || f.name).replace(/^[^/]+\//, '');
          const isText = textExts.some((ext) => rel.toLowerCase().endsWith(ext));
          fileMap.set(rel, isText ? await f.text() : '');
        }
        const rootName = (fileList[0].webkitRelativePath || 'UnpackedFolder').split('/')[0];
        const atlas = buildSolutionAtlasFromFiles(fileMap, rootName);
        applyAtlas(atlas, `Local folder: ${rootName} (${fileList.length} files, browser-local)`);
        $('#reset-sample-btn').hidden = false;
      } catch (err) {
        $('#sol-subtitle').textContent = `Folder parse error: ${err.message}`;
      } finally {
        ev.target.value = '';
      }
    });

    $('#download-atlas-btn').addEventListener('click', () => {
      if (!state.atlas) return;
      const blob = new Blob([JSON.stringify(state.atlas, null, 2) + '\n'], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${state.atlas.solution.uniqueName || 'solution'}-atlas.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });

    $('#diff-load-btn').addEventListener('click', () => $('#diff-target-file').click());
    $('#diff-target-file').addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file || !state.atlas) return;
      try {
        const targetAtlas = await parseDroppedFile(file);
        renderDiffResult(diffAtlases(state.atlas, targetAtlas));
      } catch (err) {
        $('#diff-details').innerHTML = `<p class="muted">Diff error: ${escapeHtml(err.message)}</p>`;
      } finally {
        ev.target.value = '';
      }
    });

    $('#diff-demo-btn').addEventListener('click', () => {
      if (!state.atlas) return;
      const hardened = structuredClone(state.atlas);
      hardened.solution.version = '1.5.0.0';
      hardened.solution.managed = true;
      hardened.risks = hardened.risks.filter((r) => r.severity !== 'critical');
      for (const n of hardened.nodes) {
        if (n.type === 'security_role' && Array.isArray(n.metadata?.privileges)) {
          for (const p of n.metadata.privileges) {
            if (p.verb === 'Delete' && String(p.level).toLowerCase() === 'global') {
              p.level = 'Basic';
            }
          }
        }
      }
      hardened.stats.riskSummary.critical = 0;
      hardened.stats.riskSummary.total = hardened.risks.length;
      hardened.stats.riskSummary.almReadinessScore = Math.min(100, Math.max(45, state.atlas.stats.riskSummary.almReadinessScore + 65));
      hardened.nodes.push({
        id: 'env_var:contoso_discountpolicyurl',
        urn: 'dataverse:env_var/contoso_discountpolicyurl',
        type: 'env_var',
        name: 'contoso_DiscountPolicyUrl',
        displayName: 'Discount Policy API URL',
        layer: 'config',
        metrics: { inDegree: 0, outDegree: 0, riskCount: 0, directImpactCount: 0 },
      });
      renderDiffResult(diffAtlases(state.atlas, hardened));
    });

    $('#copy-pr-md').addEventListener('click', async () => {
      if (state.lastDiff && navigator.clipboard) {
        await navigator.clipboard.writeText(formatDiffMarkdown(state.lastDiff));
        $('#copy-pr-md').textContent = 'Copied PR Markdown!';
        setTimeout(() => { $('#copy-pr-md').textContent = 'Copy PR Markdown'; }, 1200);
      }
    });

    // Global drag-and-drop for .zip or atlas.json
    let dragDepth = 0;
    window.addEventListener('dragenter', (ev) => {
      ev.preventDefault();
      dragDepth++;
      $('#drop-overlay').hidden = false;
    });
    window.addEventListener('dragover', (ev) => ev.preventDefault());
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('#drop-overlay').hidden = true;
    });
    window.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      dragDepth = 0;
      $('#drop-overlay').hidden = true;
      try {
        await loadMultipleFiles(ev.dataTransfer?.files || []);
      } catch (err) {
        $('#sol-subtitle').textContent = `Drop error: ${err.message}`;
      }
    });

    $('#reset-sample-btn').addEventListener('click', () => {
      loadSampleAtlas();
      $('#reset-sample-btn').hidden = true;
    });

    $$('.risk-filters .chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.riskSeverity = btn.dataset.sev;
        $$('.risk-filters .chip-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderRisks();
      });
    });

    function triggerDownload(filename, content, mime) {
      const blob = new Blob([content], { type: mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    $('#menu-export-csv')?.addEventListener('click', () => {
      if (!state.atlas) return;
      triggerDownload(
        `${state.atlas.solution.uniqueName || 'solution'}-alm-risks.csv`,
        exportAuditCsv(state.atlas),
        'text/csv;charset=utf-8'
      );
    });

    $('#menu-export-md')?.addEventListener('click', () => {
      if (!state.atlas) return;
      triggerDownload(
        `${state.atlas.solution.uniqueName || 'solution'}-cab-audit.md`,
        exportAuditMarkdown(state.atlas),
        'text/markdown;charset=utf-8'
      );
    });

    $('#menu-export-sarif')?.addEventListener('click', () => {
      if (!state.atlas) return;
      triggerDownload(
        `${state.atlas.solution.uniqueName || 'solution'}.sarif`,
        exportAuditSarif(state.atlas),
        'application/sarif+json;charset=utf-8'
      );
    });

    $('#menu-print-cab')?.addEventListener('click', () => window.print());

    function exportHtmlExecutive() {
      if (!state.atlas) return;
      const html = exportExecutiveHtmlReport(state.atlas, state.lastDiff);
      triggerDownload(
        `${state.atlas.solution.uniqueName || 'solution'}-executive-report.html`,
        html,
        'text/html;charset=utf-8'
      );
      showToast('Downloaded Self-Contained Offline HTML Executive Report');
    }
    $('#menu-export-html')?.addEventListener('click', exportHtmlExecutive);
    $('#arch-export-html-btn')?.addEventListener('click', exportHtmlExecutive);

    function buildStandaloneGraphSvgString() {
      const svg = $('#graph-svg');
      if (!svg) return null;
      const clone = svg.cloneNode(true);
      const cs = getComputedStyle(document.documentElement);
      const bg = cs.getPropertyValue('--bg').trim() || '#0b1120';
      const elev = cs.getPropertyValue('--bg-elev').trim() || '#111b2e';
      const card = cs.getPropertyValue('--bg-card').trim() || '#17233a';
      const ink = cs.getPropertyValue('--ink').trim() || '#e2e8f0';
      const muted = cs.getPropertyValue('--muted').trim() || '#94a3b8';
      const border = cs.getPropertyValue('--border').trim() || '#243554';
      const borderStrong = cs.getPropertyValue('--border-strong').trim() || '#334e7b';
      const accent = cs.getPropertyValue('--accent').trim() || '#38bdf8';
      const high = cs.getPropertyValue('--high').trim() || '#fbbf24';
      const crit = cs.getPropertyValue('--critical').trim() || '#fb7185';
      const w = Math.max(1280, Math.round(state.layoutBounds.w + 48));
      const h = Math.max(680, Math.round(state.layoutBounds.h + 40));
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(w));
      clone.setAttribute('height', String(h));
      clone.setAttribute('viewBox', `-24 -18 ${w} ${h}`);
      const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      styleEl.textContent = `
        text { font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
        .lane-title { fill: ${muted}; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; }
        .lane-bg { fill: ${elev}; fill-opacity: 0.45; stroke: ${border}; stroke-dasharray: 4 4; }
        .edge-path { fill: none; stroke: ${borderStrong}; stroke-width: 1.6; }
        .edge-path.static_ref { stroke-dasharray: 5 4; stroke: ${high}; }
        .edge-path.highlighted { stroke: ${accent}; stroke-width: 2.5; }
        .node-rect { fill: ${card}; stroke: ${borderStrong}; stroke-width: 1.4; rx: 8; }
        .node-group.selected .node-rect { stroke: ${accent}; stroke-width: 2.6; }
        .node-group.impacted .node-rect { stroke: ${high}; stroke-width: 2; }
        .node-title { fill: ${ink}; font-size: 12px; font-weight: 600; }
        .node-sub { fill: ${muted}; font-size: 10px; }
        .risk-dot { fill: ${crit}; }
      `;
      const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bgRect.setAttribute('x', '-24');
      bgRect.setAttribute('y', '-18');
      bgRect.setAttribute('width', String(w));
      bgRect.setAttribute('height', String(h));
      bgRect.setAttribute('fill', bg);
      clone.insertBefore(bgRect, clone.firstChild);
      clone.insertBefore(styleEl, clone.firstChild);
      return { svgText: new XMLSerializer().serializeToString(clone), width: w, height: h };
    }

    $('#menu-export-svg')?.addEventListener('click', () => {
      const res = buildStandaloneGraphSvgString();
      if (!res) return;
      triggerDownload(
        `${state.atlas?.solution?.uniqueName || 'solution'}-architecture.svg`,
        res.svgText,
        'image/svg+xml;charset=utf-8'
      );
      showToast('Downloaded Vector SVG Architecture Diagram');
    });

    $('#menu-export-png')?.addEventListener('click', () => {
      const res = buildStandaloneGraphSvgString();
      if (!res) return;
      const scale = 2;
      const blob = new Blob([res.svgText], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = res.width * scale;
        canvas.height = res.height * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        canvas.toBlob((pngBlob) => {
          if (!pngBlob) return;
          const a = document.createElement('a');
          a.href = URL.createObjectURL(pngBlob);
          a.download = `${state.atlas?.solution?.uniqueName || 'solution'}-architecture.png`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          showToast('Downloaded High-Res 2x PNG Architecture Diagram');
        }, 'image/png');
      };
      img.src = url;
    });

    $('#risk-search')?.addEventListener('input', (ev) => {
      state.riskQuery = ev.target.value;
      renderRisks();
    });
    $('#risk-group-toggle')?.addEventListener('change', (ev) => {
      state.groupRisksByRule = ev.target.checked;
      renderRisks();
    });

    $('#role-filter-select')?.addEventListener('change', (ev) => {
      state.roleFilter = ev.target.value;
      renderRolesMatrix();
    });
    $('#role-table-search')?.addEventListener('input', (ev) => {
      state.roleTableQuery = ev.target.value;
      renderRolesMatrix();
    });
    $('#role-global-delete-only')?.addEventListener('change', (ev) => {
      state.roleGlobalDeleteOnly = ev.target.checked;
      renderRolesMatrix();
    });
    $('#export-roles-csv-btn')?.addEventListener('click', () => {
      if (!state.atlas) return;
      const { rows } = buildRoleMatrixRows();
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const header = ['Role', 'Table', ...ROLE_VERBS].map(esc).join(',');
      const lines = [
        header,
        ...rows.map((r) => [r.roleName, r.table, ...ROLE_VERBS.map((v) => r.verbs[v] || '')].map(esc).join(',')),
      ];
      triggerDownload(
        `${state.atlas.solution.uniqueName || 'solution'}-security-role-matrix.csv`,
        lines.join('\n') + '\n',
        'text/csv;charset=utf-8'
      );
    });

    // Resizable Left & Right Panels
    const workspace = $('#workspace');
    function wireResizer(handleId, cssVar, side, minPx, maxPx) {
      const handle = $(handleId);
      if (!handle || !workspace) return;
      handle.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        handle.classList.add('active');
        const onMove = (e) => {
          const rect = workspace.getBoundingClientRect();
          const raw = side === 'left' ? e.clientX - rect.left : rect.right - e.clientX;
          const clamped = Math.max(minPx, Math.min(maxPx, raw));
          workspace.style.setProperty(cssVar, `${Math.round(clamped)}px`);
        };
        const onUp = () => {
          handle.classList.remove('active');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }
    wireResizer('#resizer-left', '--left-rail', 'left', 200, 420);
    wireResizer('#resizer-right', '--right-rail', 'right', 260, 540);

    // Pan & Zoom (Drag + Mouse-Wheel + Fit)
    const stage = $('#graph-stage');
    let dragging = null;
    stage.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.node-group') || ev.target.closest('.lane-more-btn')) return;
      dragging = { x: ev.clientX, y: ev.clientY, vx: state.viewBox.x, vy: state.viewBox.y };
    });
    stage.addEventListener(
      'wheel',
      (ev) => {
        if (!ev.ctrlKey && Math.abs(ev.deltaY) < 4) return;
        ev.preventDefault();
        zoomBy(ev.deltaY > 0 ? 1.1 : 0.9);
      },
      { passive: false }
    );
    window.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const scale = state.viewBox.w / stage.clientWidth;
      state.viewBox.x = dragging.vx - (ev.clientX - dragging.x) * scale;
      state.viewBox.y = dragging.vy - (ev.clientY - dragging.y) * scale;
      $('#graph-svg').setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    });
    window.addEventListener('pointerup', () => { dragging = null; });

    function zoomBy(factor) {
      const cx = state.viewBox.x + state.viewBox.w / 2;
      const cy = state.viewBox.y + state.viewBox.h / 2;
      state.viewBox.w = Math.max(420, Math.min(3200, state.viewBox.w * factor));
      state.viewBox.h = Math.max(260, Math.min(2200, state.viewBox.h * factor));
      state.viewBox.x = cx - state.viewBox.w / 2;
      state.viewBox.y = cy - state.viewBox.h / 2;
      $('#graph-svg').setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    }
    $('#zoom-in').addEventListener('click', () => zoomBy(0.84));
    $('#zoom-out').addEventListener('click', () => zoomBy(1.18));
    $('#zoom-fit')?.addEventListener('click', () => fitGraphToView());
    $('#zoom-reset').addEventListener('click', () => {
      state.viewBox = { x: -30, y: -20, w: 1320, h: 740 };
      renderGraph();
    });

    // Theme toggle
    const savedTheme = localStorage.getItem('dataverse-atlas-theme');
    if (savedTheme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
      $('#theme-toggle').textContent = '☾';
    }
    $('#theme-toggle').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('dataverse-atlas-theme', next);
      $('#theme-toggle').textContent = next === 'light' ? '☾' : '☀';
    });

    // Keyboard shortcuts (including Ctrl+K / Cmd+K Command Palette)
    window.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        if (state.cmdOpen) closeCmdPalette();
        else openCmdPalette();
        return;
      }
      if (state.cmdOpen) return;
      const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if (ev.key === '/' && !inInput) {
        ev.preventDefault();
        if (state.activeTab === 'graph') $('#search-input')?.focus();
        else openCmdPalette();
      } else if (ev.key === 'Escape') {
        closeAllMenus();
        closeDevModal();
        selectComponent(null, { center: false });
      } else if ((ev.key === 'f' || ev.key === 'F') && !inInput) {
        fitGraphToView();
      } else if ((ev.key === 'b' || ev.key === 'B') && !inInput && state.selectedId) {
        state.blastMode = !state.blastMode;
        $('#blast-mode').checked = state.blastMode;
        renderGraph();
      }
    });
  }

  function applyAtlas(atlas, sourceNote = null) {
    state.atlas = atlas;
    state.nodesById = new Map(atlas.nodes.map((n) => [n.id, n]));
    state.selectedId = null;
    state.blastMode = false;
    state.whatIfIds.clear();
    state.whatIfSimulation = null;
    state.lastDiff = null;
    if ($('#diff-summary')) $('#diff-summary').innerHTML = '';
    if ($('#diff-details')) $('#diff-details').innerHTML = '<p class="muted">Compare the currently loaded solution against another <code>.zip</code> or <code>atlas.json</code>, or click <strong>Preview Hardened v1.5 Diff</strong>.</p>';
    if ($('#copy-pr-md')) $('#copy-pr-md').hidden = true;
    state.expandedLanes.clear();
    state.riskQuery = '';
    state.groupRisksByRule = atlas.risks.length > 15;
    if ($('#risk-search')) $('#risk-search').value = '';
    if ($('#risk-group-toggle')) $('#risk-group-toggle').checked = state.groupRisksByRule;
    $('#blast-mode').checked = false;

    $('#sol-title').textContent = atlas.solution.displayName || atlas.solution.uniqueName;
    const baseSub = `${atlas.solution.uniqueName} · v${atlas.solution.version} · ${atlas.solution.managed ? 'Managed' : 'Unmanaged'} · ${atlas.stats.nodeCount} nodes · ${atlas.stats.edgeCount} receipts`;
    $('#sol-subtitle').textContent = sourceNote ? `${baseSub} · ${sourceNote}` : baseSub;

    const alm = atlas.stats.riskSummary;
    const health = atlas.stats.healthScore || computeHealthScore(atlas);
    const almEl = $('#alm-badge');
    almEl.textContent = `Health ${health.score}/100 · ${health.letterGrade}`;
    almEl.title = `Architecture Health: ${health.score}/100 (Grade ${health.letterGrade}) · ALM Readiness: ${alm.almReadinessScore}/100 · Cycles: ${health.cycleCount} — Click to open Audit → Architecture`;
    almEl.className = 'alm-pill ' + (health.score >= 85 ? 'sev-ok' : health.score >= 60 ? 'sev-high' : 'sev-critical');
    $('#risk-tab-count').textContent = String(alm.total);
    if ($('#subtab-risk-count')) $('#subtab-risk-count').textContent = String(alm.total);

    const footerEl = $('#scope-footer');
    if (footerEl) {
      const dllCount = atlas.stats.compiledAssemblyCount || 0;
      const dllNote =
        dllCount > 0
          ? ` ⚠ ${dllCount} compiled .dll plugin ${dllCount === 1 ? 'assembly' : 'assemblies'} detected (C# source not embedded).`
          : '';
      footerEl.innerHTML =
        `Every edge carries a primary file:line receipt.${escapeHtml(dllNote)} · ` +
        `<a href="https://github.com/chamarairesh1982/dataverse-solution-atlas/blob/main/docs/wiki/Home.md" target="_blank" rel="noopener noreferrer">Usage Wiki</a> · ` +
        `<a href="https://github.com/chamarairesh1982/dataverse-solution-atlas/blob/main/docs/wiki/Testing-and-Microsoft-Benchmarks.md" target="_blank" rel="noopener noreferrer">Microsoft CoE Benchmarks</a>`;
    }

    renderAll();
    fitGraphToView();
  }

  async function loadSampleAtlas() {
    const res = await fetch('./data/atlas.json');
    if (!res.ok) throw new Error(`Failed to load ./data/atlas.json (${res.status})`);
    const atlas = await res.json();
    applyAtlas(atlas);
  }

  async function handleHostMessage(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.type === 'dataverse-atlas:load-atlas' && payload.atlas) {
      applyAtlas(payload.atlas, payload.sourceNote || 'Loaded from host extension');
      $('#reset-sample-btn').hidden = false;
      showToast(`Loaded ${payload.atlas.stats?.nodeCount || 0} nodes from host`);
      return;
    }
    if (payload.type === 'dataverse-atlas:load-zip' && payload.base64Zip) {
      const t0 = performance.now();
      const name = payload.fileName || 'Solution.zip';
      showToast(`Unzipping ${name} from host…`, 0);
      await new Promise((r) => setTimeout(r, 16));
      const binary = atob(payload.base64Zip);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const fileMap = await extractZipTextFiles(bytes.buffer);
      if (Array.isArray(payload.activeLayers) && payload.activeLayers.length > 0) {
        fileMap.set('Other/ActiveLayers.json', JSON.stringify({ value: payload.activeLayers }, null, 2));
      }
      if (Array.isArray(payload.compiledDllFindings) && payload.compiledDllFindings.length > 0) {
        fileMap.set('Other/CompiledDllFindings.json', JSON.stringify({ findings: payload.compiledDllFindings }, null, 2));
      }
      const parsed = buildSolutionAtlasFromFiles(fileMap, name.replace(/\.zip$/i, ''));
      applyAtlas(parsed, payload.sourceNote || `Host ZIP: ${name} (100% local)`);
      $('#reset-sample-btn').hidden = false;
      const ms = Math.round(performance.now() - t0);
      showToast(`Loaded ${parsed.stats.nodeCount} nodes · ${parsed.stats.riskSummary.total} risks in ${ms}ms`);
    }
  }

  function bindHostBridge() {
    window.addEventListener('message', (ev) => {
      handleHostMessage(ev.data).catch((err) => {
        $('#sol-subtitle').textContent = `Host load error: ${err.message}`;
      });
    });
    if (window.chrome?.webview) {
      window.chrome.webview.addEventListener('message', (ev) => {
        const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        handleHostMessage(data).catch((err) => {
          $('#sol-subtitle').textContent = `XrmToolBox load error: ${err.message}`;
        });
      });
    }
  }

  function notifyHostReady() {
    const msg = { type: 'dataverse-atlas:ready', version: '1.5.0' };
    try {
      if (window.chrome?.webview) {
        window.chrome.webview.postMessage(msg);
      } else if (typeof window.acquireVsCodeApi === 'function') {
        const vscode = window.acquireVsCodeApi();
        vscode.postMessage(msg);
      } else if (window.parent && window.parent !== window) {
        window.parent.postMessage(msg, '*');
      }
    } catch {
      // Standalone browser mode
    }
  }

  async function init() {
    bindEvents();
    bindHostBridge();
    await loadSampleAtlas();
    notifyHostReady();
  }

  init().catch((err) => {
    $('#sol-subtitle').textContent = `Load error: ${err.message}`;
  });
})();
