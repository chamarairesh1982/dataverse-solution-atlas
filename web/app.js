/**
 * Interactive browser explorer for Dataverse Solution Atlas.
 * Zero external libraries — deterministic swimlane SVG layout, pan/zoom,
 * blast-radius isolation, exact file:line receipts, Mermaid & live HTTP MCP probe.
 */
(function () {
  const TYPE_META = {
    web_resource: { label: 'Web Resources', lane: 0, colorVar: '--type-web_resource' },
    ribbon_command: { label: 'Ribbon Commands', lane: 0, colorVar: '--type-ribbon_command' },
    pcf_control: { label: 'PCF Controls', lane: 0, colorVar: '--type-pcf_control' },
    table: { label: 'Tables', lane: 1, colorVar: '--type-table' },
    field: { label: 'Columns', lane: 1, colorVar: '--type-field' },
    plugin_step: { label: 'Plugin Steps', lane: 2, colorVar: '--type-plugin_step' },
    custom_api: { label: 'Custom APIs', lane: 2, colorVar: '--type-custom_api' },
    plugin_code: { label: 'C# Plugins', lane: 3, colorVar: '--type-plugin_code' },
    cloud_flow: { label: 'Cloud Flows', lane: 3, colorVar: '--type-cloud_flow' },
    bpf: { label: 'BPFs', lane: 3, colorVar: '--type-bpf' },
    env_var: { label: 'Env Vars', lane: 4, colorVar: '--type-env_var' },
    security_role: { label: 'Security Roles', lane: 4, colorVar: '--type-security_role' },
  };

  const LANES = [
    'Client UI',
    'Dataverse Schema',
    'Event Pipeline',
    'Server & Automation',
    'Config & Security',
  ];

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
    viewBox: { x: -30, y: -20, w: 1320, h: 680 },
    positions: new Map(),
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

  function computeLayout(visibleNodes) {
    const laneGroups = Array.from({ length: LANES.length }, () => []);
    for (const n of visibleNodes) {
      const laneIdx = TYPE_META[n.type]?.lane ?? 1;
      laneGroups[laneIdx].push(n);
    }

    const laneWidth = 248;
    const nodeW = 212;
    const nodeH = 54;
    const gapY = 22;
    const topPad = 56;
    const positions = new Map();
    let maxHeight = 560;

    laneGroups.forEach((group, laneIdx) => {
      group.sort((a, b) => a.type.localeCompare(b.type) || a.displayName.localeCompare(b.displayName));
      const x = laneIdx * laneWidth + 18;
      group.forEach((node, idx) => {
        const y = topPad + idx * (nodeH + gapY);
        positions.set(node.id, { x, y, w: nodeW, h: nodeH, laneIdx });
        if (y + nodeH + 50 > maxHeight) maxHeight = y + nodeH + 50;
      });
    });

    state.positions = positions;
    return { laneWidth, maxHeight };
  }

  function renderTypeFilters() {
    const counts = state.atlas.stats.typeCounts || {};
    const html = Object.entries(TYPE_META)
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
        return `<li>
          <button type="button" class="comp-item${sel}" data-id="${escapeHtml(n.id)}">
            <span class="comp-item-main">
              <span class="type-dot" style="background: var(${meta.colorVar})"></span>
              <span class="comp-name" title="${escapeHtml(n.displayName)}">${escapeHtml(n.displayName)}</span>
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
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const { laneWidth, maxHeight } = computeLayout(visibleNodes);

    const blast = state.selectedId ? computeBlastRadius(state.selectedId, state.blastDepth) : null;
    const isIsolating = Boolean(state.blastMode && state.selectedId && blast);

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
      parts.push(`<rect class="lane-bg" x="${lx}" y="8" width="${laneWidth - 12}" height="${maxHeight - 16}" rx="10"></rect>`);
      parts.push(`<text class="lane-title" x="${lx + 14}" y="32">${escapeHtml(title)}</text>`);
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
    for (const n of visibleNodes) {
      const pos = state.positions.get(n.id);
      if (!pos) continue;
      const meta = TYPE_META[n.type] || { colorVar: '--accent', label: n.type };
      const isSelected = n.id === state.selectedId;
      const isImpacted = Boolean(blast && !isSelected && blast.nodeIds.has(n.id));
      const isDimmed = isIsolating && !isSelected && !isImpacted;
      const cls = ['node-group', isSelected ? 'selected' : '', isImpacted ? 'impacted' : '', isDimmed ? 'dimmed' : '']
        .filter(Boolean)
        .join(' ');

      const shortTitle = n.displayName.length > 26 ? n.displayName.slice(0, 25) + '…' : n.displayName;
      const subText = `${n.type.replace('_', ' ')} · ${n.metrics.directImpactCount} impact`;

      parts.push(`<g class="${cls}" data-id="${escapeHtml(n.id)}" transform="translate(${pos.x},${pos.y})">
        <rect class="node-rect" width="${pos.w}" height="${pos.h}"></rect>
        <rect x="0" y="0" width="5" height="${pos.h}" rx="3" fill="var(${meta.colorVar})"></rect>
        <text class="node-title" x="14" y="23">${escapeHtml(shortTitle)}</text>
        <text class="node-sub" x="14" y="40">${escapeHtml(subText)}</text>
        ${n.metrics.riskCount > 0 ? `<circle cx="${pos.w - 14}" cy="14" r="8" fill="var(--critical)"></circle><text x="${pos.w - 14}" y="18" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">${n.metrics.riskCount}</text>` : ''}
      </g>`);
    }

    svg.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    svg.innerHTML = parts.join('');

    $$('#graph-svg .node-group').forEach((g) => {
      g.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectComponent(g.dataset.id);
      });
    });
  }

  function renderRisks() {
    const list = state.atlas.risks.filter(
      (r) => state.riskSeverity === 'all' || r.severity === state.riskSeverity
    );
    $('#risk-formula').textContent =
      `ALM Readiness Score: ${state.atlas.stats.riskSummary.almReadinessScore}/100 (${state.atlas.stats.riskSummary.grade}) · Formula: ${state.atlas.stats.riskSummary.formula}`;

    $('#risk-list').innerHTML = list
      .map((r) => {
        const comp = state.nodesById.get(r.componentId);
        return `<article class="risk-card sev-${r.severity}">
          <div class="risk-card-top">
            <div>
              <span class="sev-tag ${r.severity}">${escapeHtml(r.severity)}</span>
              <code style="margin-left:0.4rem;font-size:0.76rem;color:var(--muted)">${escapeHtml(r.ruleId)}</code>
            </div>
            ${comp ? `<button type="button" class="mini-btn jump-node" data-id="${escapeHtml(comp.id)}">Inspect ${escapeHtml(comp.displayName)} →</button>` : ''}
          </div>
          <h3>${escapeHtml(r.title)}</h3>
          <p>${escapeHtml(r.summary)}</p>
          <p><strong>Remediation:</strong> ${escapeHtml(r.remediation)}</p>
          <div class="receipt-box">
            <div class="receipt-meta">
              <span>${escapeHtml(r.receipt.file)}:${r.receipt.line}</span>
              <span>${escapeHtml(r.receipt.evidenceType)}</span>
            </div>
            <div class="receipt-excerpt">${escapeHtml(r.receipt.excerpt)}</div>
          </div>
        </article>`;
      })
      .join('');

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
    $('#d-title').textContent = node.displayName;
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
      '# Local stdio MCP (Claude Code / Codex / Antigravity)',
      'claude mcp add --transport stdio dataverse-atlas -- node "/path/to/dataverse-solution-atlas/src/mcp-server.mjs" --atlas "/path/to/atlas.json"',
      '',
      '# Remote Cloudflare Worker Streamable HTTP MCP (deploy via `cd worker && npx wrangler deploy`)',
      `POST ${window.location.origin}/mcp`,
      '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    ].join('\n');
  }

  function selectComponent(id) {
    state.selectedId = id;
    if (id && id.startsWith('field:')) {
      state.showFieldsInGraph = true;
      $('#toggle-fields').checked = true;
    }
    renderComponentList();
    renderGraph();
    renderDossier();
  }

  function switchTab(tabName) {
    $$('.tab-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tabName)));
    $$('.view-panel').forEach((p) => {
      p.hidden = p.id !== `view-${tabName}`;
    });
  }

  function renderAll() {
    renderTypeFilters();
    renderComponentList();
    renderGraph();
    renderRisks();
    renderDossier();
    renderExport();
  }

  function bindEvents() {
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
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
      try {
        const res = await fetch('./mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'solution_overview', arguments: {} },
          }),
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
          $('#mcp-probe-out').textContent = [
            'Static CDN Mode (Firebase Hosting / GitHub Pages):',
            'This site is running as a pure static app without a live Node.js backend.',
            '',
            'To run the live Streamable HTTP MCP endpoint + explorer locally:',
            '  git clone https://github.com/chamarairesh1982/dataverse-solution-atlas',
            '  cd dataverse-solution-atlas',
            '  node src/cli.mjs build && node src/cli.mjs serve --port 4180',
            '',
            'Or load your own locally generated atlas.json right here using "⬆ Load atlas.json" (100% client-side, nothing leaves your browser).',
          ].join('\n');
          return;
        }
        const data = await res.json();
        const text = data?.result?.content?.[0]?.text || JSON.stringify(data, null, 2);
        $('#mcp-probe-out').textContent = JSON.stringify(JSON.parse(text), null, 2);
      } catch (err) {
        $('#mcp-probe-out').textContent = `MCP probe error: ${err.message}`;
      }
    });

    // Browser-local atlas.json loader (100% client-side privacy)
    $('#load-atlas-btn').addEventListener('click', () => $('#load-atlas-file').click());
    $('#load-atlas-file').addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !parsed.solution) {
          throw new Error('File does not look like a valid Dataverse Solution Atlas JSON.');
        }
        applyAtlas(parsed, `Local file: ${file.name} (browser-local, not uploaded)`);
        $('#reset-sample-btn').hidden = false;
      } catch (err) {
        $('#sol-subtitle').textContent = `Load error: ${err.message}`;
      } finally {
        ev.target.value = '';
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

    // Pan & Zoom
    const stage = $('#graph-stage');
    let dragging = null;
    stage.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.node-group')) return;
      dragging = { x: ev.clientX, y: ev.clientY, vx: state.viewBox.x, vy: state.viewBox.y };
    });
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
      state.viewBox.w = Math.max(420, Math.min(2600, state.viewBox.w * factor));
      state.viewBox.h = Math.max(260, Math.min(1800, state.viewBox.h * factor));
      state.viewBox.x = cx - state.viewBox.w / 2;
      state.viewBox.y = cy - state.viewBox.h / 2;
      $('#graph-svg').setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    }
    $('#zoom-in').addEventListener('click', () => zoomBy(0.84));
    $('#zoom-out').addEventListener('click', () => zoomBy(1.18));
    $('#zoom-reset').addEventListener('click', () => {
      state.viewBox = { x: -30, y: -20, w: 1320, h: 680 };
      renderGraph();
    });

    // Theme toggle
    const savedTheme = localStorage.getItem('dataverse-atlas-theme');
    if (savedTheme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
      $('#theme-toggle').textContent = '☾ Dark';
    }
    $('#theme-toggle').addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('dataverse-atlas-theme', next);
      $('#theme-toggle').textContent = next === 'light' ? '☾ Dark' : '☀ Light';
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (ev) => {
      if (ev.key === '/' && document.activeElement !== $('#search-input')) {
        ev.preventDefault();
        $('#search-input').focus();
      } else if (ev.key === 'Escape') {
        selectComponent(null);
      }
    });
  }

  function applyAtlas(atlas, sourceNote = null) {
    state.atlas = atlas;
    state.nodesById = new Map(atlas.nodes.map((n) => [n.id, n]));
    state.selectedId = null;
    state.blastMode = false;
    $('#blast-mode').checked = false;

    $('#sol-title').textContent = atlas.solution.displayName || atlas.solution.uniqueName;
    const baseSub = `${atlas.solution.uniqueName} · v${atlas.solution.version} · ${atlas.solution.managed ? 'Managed' : 'Unmanaged'} · ${atlas.stats.nodeCount} nodes · ${atlas.stats.edgeCount} receipts`;
    $('#sol-subtitle').textContent = sourceNote ? `${baseSub} · ${sourceNote}` : baseSub;

    const alm = atlas.stats.riskSummary;
    const almEl = $('#alm-badge');
    almEl.textContent = `ALM ${alm.almReadinessScore}/100 · ${alm.grade}`;
    almEl.className = 'alm-pill ' + (alm.almReadinessScore >= 85 ? 'sev-ok' : alm.almReadinessScore >= 60 ? 'sev-high' : 'sev-critical');
    $('#risk-tab-count').textContent = String(alm.total);

    renderAll();
  }

  async function loadSampleAtlas() {
    const res = await fetch('./data/atlas.json');
    if (!res.ok) throw new Error(`Failed to load ./data/atlas.json (${res.status})`);
    const atlas = await res.json();
    applyAtlas(atlas);
  }

  async function init() {
    bindEvents();
    await loadSampleAtlas();
  }

  init().catch((err) => {
    $('#sol-subtitle').textContent = `Load error: ${err.message}`;
  });
})();
