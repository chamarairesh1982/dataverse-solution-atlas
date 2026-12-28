/**
 * Zero-dependency parser for unpacked Microsoft Dynamics 365 / Power Platform
 * Solutions (`pac solution unpack` / SolutionPackager layout).
 *
 * Strictly separates `declared` metadata receipts (XML/JSON manifests) from
 * `static_ref` code references (C# plugins, WebResource JS, Power Automate expressions).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  extractAllTags,
  extractAttr,
  extractFirstTag,
  extractSelfClosingTags,
  makeReceipt,
  normalizeRelPath,
  slugify,
} from './xml-utils.mjs';

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', '.vs']);

const STAGE_LABELS = {
  10: 'PreValidation',
  20: 'PreOperation',
  40: 'PostOperation',
};

const MODE_LABELS = {
  0: 'Synchronous',
  1: 'Asynchronous',
};

function walkFiles(rootDir, currentDir = rootDir, out = []) {
  if (!fs.existsSync(currentDir)) return out;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      walkFiles(rootDir, path.join(currentDir, entry.name), out);
    } else if (entry.isFile()) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = normalizeRelPath(path.relative(rootDir, fullPath));
      out.push({ fullPath, relPath, ext: path.extname(entry.name).toLowerCase() });
    }
  }
  return out;
}

function singularizeEntitySet(rawName, knownTables) {
  const clean = String(rawName || '').toLowerCase().trim();
  if (!clean) return null;
  if (knownTables.has(clean)) return clean;
  if (clean.endsWith('ies')) {
    const candidate = clean.slice(0, -3) + 'y';
    if (knownTables.has(candidate)) return candidate;
  }
  if (clean.endsWith('es')) {
    const candidate = clean.slice(0, -2);
    if (knownTables.has(candidate)) return candidate;
  }
  if (clean.endsWith('s')) {
    const candidate = clean.slice(0, -1);
    if (knownTables.has(candidate)) return candidate;
  }
  return clean;
}

export function parseSolutionDirectory(sourceDir) {
  const absRoot = path.resolve(sourceDir);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`Solution directory not found: ${absRoot}`);
  }

  const files = walkFiles(absRoot);
  const fileContents = new Map();
  for (const f of files) {
    if (['.xml', '.json', '.cs', '.js', '.ts'].includes(f.ext)) {
      fileContents.set(f.relPath, fs.readFileSync(f.fullPath, 'utf8'));
    }
  }

  const nodes = new Map();
  const edges = [];
  const rawSources = [];

  function addNode(node) {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
    } else {
      // Merge richer metadata if a placeholder node was created earlier
      const prev = nodes.get(node.id);
      nodes.set(node.id, {
        ...prev,
        ...node,
        metadata: { ...(prev.metadata || {}), ...(node.metadata || {}) },
        receipts: [...(prev.receipts || []), ...(node.receipts || [])],
      });
    }
  }

  function addEdge(from, to, relation, receipt, label = null) {
    edges.push({
      id: `${from}--${relation}-->${to}@${receipt.file}:${receipt.line}`,
      from,
      to,
      relation,
      label: label || relation.replace(/_/g, ' '),
      evidenceType: receipt.evidenceType,
      receipt,
    });
  }

  // 1. Parse Solution.xml
  const solutionMeta = {
    uniqueName: path.basename(absRoot),
    displayName: path.basename(absRoot),
    description: '',
    version: '0.0.0.0',
    managed: false,
    publisher: '',
    customizationPrefix: '',
    sourceFile: null,
  };

  const solutionFile = files.find((f) => /(^|\/)solution\.xml$/i.test(f.relPath));
  if (solutionFile) {
    const xml = fileContents.get(solutionFile.relPath);
    const manifestBlock = extractFirstTag(xml, 'SolutionManifest');
    const scope = manifestBlock ? manifestBlock.text : xml;
    const uName = extractFirstTag(scope, 'UniqueName');
    const ver = extractFirstTag(scope, 'Version');
    const managed = extractFirstTag(scope, 'Managed');
    const locName = extractSelfClosingTags(scope, 'LocalizedName')[0];
    const descTag = extractSelfClosingTags(scope, 'Description')[0];
    const pubBlock = extractFirstTag(scope, 'Publisher');

    if (uName) solutionMeta.uniqueName = uName.text;
    if (locName) solutionMeta.displayName = extractAttr(locName.attrs, 'description') || solutionMeta.uniqueName;
    if (descTag) solutionMeta.description = extractAttr(descTag.attrs, 'description') || '';
    if (ver) solutionMeta.version = ver.text;
    if (managed) solutionMeta.managed = managed.text === '1' || managed.text.toLowerCase() === 'true';
    if (pubBlock) {
      const pubName = extractFirstTag(pubBlock.text, 'UniqueName');
      const prefix = extractFirstTag(pubBlock.text, 'CustomizationPrefix');
      if (pubName) solutionMeta.publisher = pubName.text;
      if (prefix) solutionMeta.customizationPrefix = prefix.text;
    }
    solutionMeta.sourceFile = solutionFile.relPath;
  }

  // 2. Parse Tables & Fields (Entities/*/Entity.xml or customizations.xml)
  const knownTables = new Set();
  const knownFieldsByTable = new Map(); // table -> Set(field)
  const allKnownFields = new Map(); // fieldLogicalName -> Set(table)

  function registerField(tableName, fieldName) {
    if (!knownFieldsByTable.has(tableName)) knownFieldsByTable.set(tableName, new Set());
    knownFieldsByTable.get(tableName).add(fieldName);
    if (!allKnownFields.has(fieldName)) allKnownFields.set(fieldName, new Set());
    allKnownFields.get(fieldName).add(tableName);
  }

  const entityFiles = files.filter(
    (f) => /(^|\/)entity\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );

  const pendingFormLibraries = [];
  const pendingLookups = [];

  for (const ef of entityFiles) {
    const xml = fileContents.get(ef.relPath);
    rawSources.push({ relPath: ef.relPath, kind: 'entity_xml', content: xml });

    const entityBlocks = extractAllTags(xml, 'Entity');
    const blocksToInspect = entityBlocks.length ? entityBlocks : [{ text: xml, index: 0 }];

    for (const block of blocksToInspect) {
      const nameTag = extractFirstTag(block.text, 'Name');
      const innerEntityTag = extractFirstTag(block.text, 'entity');
      const logicalName = (
        (nameTag && nameTag.text) ||
        (innerEntityTag && extractAttr(innerEntityTag.attrs, 'Name')) ||
        ''
      )
        .trim()
        .toLowerCase();

      if (!logicalName) continue;

      const displayName =
        (nameTag && extractAttr(nameTag.attrs, 'LocalizedName')) ||
        logicalName;

      const tableOffset = block.index + (nameTag ? nameTag.index : 0);
      const tableReceipt = makeReceipt(ef.relPath, xml, tableOffset, 'declared');
      const tableId = `table:${logicalName}`;
      knownTables.add(logicalName);

      addNode({
        id: tableId,
        urn: `dataverse:table/${slugify(logicalName)}`,
        type: 'table',
        name: logicalName,
        displayName,
        layer: 'schema',
        metadata: {
          logicalName,
          isCustom: logicalName.includes('_'),
        },
        receipts: [tableReceipt],
      });

      // Attributes
      const attrBlocks = extractAllTags(block.text, 'attribute');
      for (const ab of attrBlocks) {
        const logTag = extractFirstTag(ab.text, 'LogicalName') || extractFirstTag(ab.text, 'Name');
        const physName = extractAttr(ab.attrs, 'PhysicalName');
        const fieldName = ((logTag && logTag.text) || physName || '').trim().toLowerCase();
        if (!fieldName) continue;

        const typeTag = extractFirstTag(ab.text, 'Type');
        const dispSelf = extractSelfClosingTags(ab.text, 'displayname')[0];
        const fieldDisplay = (dispSelf && extractAttr(dispSelf.attrs, 'description')) || fieldName;
        const fieldType = (typeTag && typeTag.text.toLowerCase()) || 'unknown';
        const refEntityTag = extractFirstTag(ab.text, 'ReferencedEntityName');

        const fieldOffset = block.index + ab.index;
        const fieldReceipt = makeReceipt(ef.relPath, xml, fieldOffset, 'declared');
        const fieldId = `field:${logicalName}.${fieldName}`;
        registerField(logicalName, fieldName);

        addNode({
          id: fieldId,
          urn: `dataverse:field/${slugify(logicalName)}.${slugify(fieldName)}`,
          type: 'field',
          name: `${logicalName}.${fieldName}`,
          displayName: `${fieldDisplay} (${logicalName}.${fieldName})`,
          layer: 'schema',
          metadata: {
            table: logicalName,
            logicalName: fieldName,
            dataType: fieldType,
            isCustom: fieldName.includes('_'),
            referencedTable: refEntityTag ? refEntityTag.text.toLowerCase() : null,
          },
          receipts: [fieldReceipt],
        });

        addEdge(tableId, fieldId, 'contains_field', fieldReceipt, 'contains field');

        if (refEntityTag && refEntityTag.text) {
          pendingLookups.push({
            fromFieldId: fieldId,
            fromTableId: tableId,
            targetTable: refEntityTag.text.trim().toLowerCase(),
            receipt: makeReceipt(ef.relPath, xml, block.index + ab.index + refEntityTag.index, 'declared'),
          });
        }
      }

      // Form Libraries (Entity -> WebResource)
      const libraryTags = extractSelfClosingTags(block.text, 'Library');
      for (const lib of libraryTags) {
        const libName = extractAttr(lib.attrs, 'name');
        if (!libName) continue;
        pendingFormLibraries.push({
          tableId,
          tableName: logicalName,
          libName: libName.trim(),
          receipt: makeReceipt(ef.relPath, xml, block.index + lib.index, 'declared'),
        });
      }
    }
  }

  for (const lk of pendingLookups) {
    const targetId = `table:${lk.targetTable}`;
    if (!nodes.has(targetId)) {
      addNode({
        id: targetId,
        urn: `dataverse:table/${slugify(lk.targetTable)}`,
        type: 'table',
        name: lk.targetTable,
        displayName: lk.targetTable,
        layer: 'schema',
        metadata: { logicalName: lk.targetTable, externalRef: true },
        receipts: [lk.receipt],
      });
      knownTables.add(lk.targetTable);
    }
    addEdge(lk.fromFieldId, targetId, 'lookup_to', lk.receipt, 'lookup target');
  }

  // 3. Parse Environment Variables
  const envVarFiles = files.filter((f) => /environmentvariabledefinition\.xml$/i.test(f.relPath));
  for (const evf of envVarFiles) {
    const xml = fileContents.get(evf.relPath);
    rawSources.push({ relPath: evf.relPath, kind: 'env_var', content: xml });
    const rootOpen = /<environmentvariabledefinition\b([^>]*)>/i.exec(xml);
    const schemaName =
      (rootOpen && extractAttr(rootOpen[1], 'schemaname')) ||
      path.basename(path.dirname(evf.relPath));
    const dispTag = extractFirstTag(xml, 'displayname');
    const defaultValTag = extractFirstTag(xml, 'defaultvalue');
    const displayName =
      (dispTag && extractAttr(dispTag.attrs, 'default')) || schemaName;
    const receipt = makeReceipt(evf.relPath, xml, rootOpen ? rootOpen.index : 0, 'declared');

    addNode({
      id: `env_var:${schemaName}`,
      urn: `dataverse:env_var/${slugify(schemaName)}`,
      type: 'env_var',
      name: schemaName,
      displayName,
      layer: 'config',
      metadata: {
        schemaName,
        hasDefaultValue: Boolean(defaultValTag && defaultValTag.text),
      },
      receipts: [receipt],
    });
  }

  // 4. Parse Security Roles
  const roleFiles = files.filter((f) => /(^|\/)roles\/.*\.xml$/i.test(f.relPath));
  for (const rf of roleFiles) {
    const xml = fileContents.get(rf.relPath);
    rawSources.push({ relPath: rf.relPath, kind: 'security_role', content: xml });
    const roleOpen = /<Role\b([^>]*)>/i.exec(xml);
    if (!roleOpen) continue;
    const roleName = extractAttr(roleOpen[1], 'name') || path.basename(rf.relPath, '.xml');
    const roleId = `role:${slugify(roleName)}`;
    const roleReceipt = makeReceipt(rf.relPath, xml, roleOpen.index, 'declared');
    const privileges = [];

    const privTags = extractSelfClosingTags(xml, 'RolePrivilege');
    for (const pt of privTags) {
      const pName = extractAttr(pt.attrs, 'name') || '';
      const pLevel = extractAttr(pt.attrs, 'level') || 'Unknown';
      const m = /^prv(Create|Read|Write|Delete|Append|AppendTo|Assign|Share)(.+)$/i.exec(pName);
      if (m) {
        const verb = m[1];
        const ent = m[2].toLowerCase();
        privileges.push({ name: pName, verb, table: ent, level: pLevel });
        if (knownTables.has(ent)) {
          addEdge(
            roleId,
            `table:${ent}`,
            'grants_privilege',
            makeReceipt(rf.relPath, xml, pt.index, 'declared'),
            `${verb} (${pLevel})`
          );
        }
      }
    }

    addNode({
      id: roleId,
      urn: `dataverse:role/${slugify(roleName)}`,
      type: 'security_role',
      name: roleName,
      displayName: roleName,
      layer: 'security',
      metadata: { privilegeCount: privileges.length, privileges },
      receipts: [roleReceipt],
    });
  }

  // 5. Parse Plugin Steps (SdkMessageProcessingSteps/*.xml)
  const stepFiles = files.filter((f) => /sdkmessageprocessingsteps\/.*\.xml$/i.test(f.relPath));
  const pluginStepMeta = [];

  for (const sf of stepFiles) {
    const xml = fileContents.get(sf.relPath);
    rawSources.push({ relPath: sf.relPath, kind: 'plugin_step', content: xml });
    const rootOpen = /<SdkMessageProcessingStep\b([^>]*)>/i.exec(xml);
    if (!rootOpen) continue;

    const stepName = extractAttr(rootOpen[1], 'Name') || path.basename(sf.relPath, '.xml');
    const pluginTypeTag = extractFirstTag(xml, 'PluginTypeName');
    const entityTag = extractFirstTag(xml, 'PrimaryEntity');
    const msgTag = extractFirstTag(xml, 'SdkMessageName');
    const stageTag = extractFirstTag(xml, 'Stage');
    const modeTag = extractFirstTag(xml, 'Mode');
    const filterTag = extractFirstTag(xml, 'FilteringAttributes');
    const descTag = extractFirstTag(xml, 'Description');

    const pluginType = pluginTypeTag ? pluginTypeTag.text.trim() : stepName;
    const primaryEntity = entityTag ? entityTag.text.trim().toLowerCase() : 'none';
    const message = msgTag ? msgTag.text.trim() : 'Unknown';
    const stageNum = stageTag ? Number(stageTag.text) : null;
    const modeNum = modeTag ? Number(modeTag.text) : null;
    const filteringAttributes = filterTag && filterTag.text.trim()
      ? filterTag.text.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : [];

    const stepId = `plugin_step:${slugify(`${pluginType}-${message}-${primaryEntity}`)}`;
    const stepReceipt = makeReceipt(sf.relPath, xml, rootOpen.index, 'declared');
    const stepInfo = {
      id: stepId,
      stepName,
      pluginType,
      primaryEntity,
      message,
      stage: STAGE_LABELS[stageNum] || String(stageNum ?? 'Unknown'),
      stageCode: stageNum,
      mode: MODE_LABELS[modeNum] || String(modeNum ?? 'Unknown'),
      modeCode: modeNum,
      filteringAttributes,
      description: descTag ? descTag.text : '',
      relPath: sf.relPath,
      xml,
      filterLineOffset: filterTag ? filterTag.index : rootOpen.index,
    };
    pluginStepMeta.push(stepInfo);

    addNode({
      id: stepId,
      urn: `dataverse:plugin_step/${slugify(`${pluginType}-${message}-${primaryEntity}`)}`,
      type: 'plugin_step',
      name: stepName,
      displayName: `${pluginType.split('.').pop()} (${message} ${primaryEntity})`,
      layer: 'server_logic',
      metadata: {
        pluginType,
        primaryEntity,
        message,
        stage: stepInfo.stage,
        mode: stepInfo.mode,
        filteringAttributes,
        description: stepInfo.description,
      },
      receipts: [stepReceipt],
    });

    if (primaryEntity && primaryEntity !== 'none') {
      const targetTableId = `table:${primaryEntity}`;
      if (nodes.has(targetTableId)) {
        addEdge(
          stepId,
          targetTableId,
          'triggers_on_table',
          makeReceipt(sf.relPath, xml, entityTag ? entityTag.index : rootOpen.index, 'declared'),
          `${stepInfo.stage} ${message} (${stepInfo.mode})`
        );
      }
      for (const fa of filteringAttributes) {
        const fid = `field:${primaryEntity}.${fa}`;
        if (nodes.has(fid)) {
          addEdge(
            stepId,
            fid,
            'filters_on_field',
            makeReceipt(sf.relPath, xml, filterTag ? filterTag.index : rootOpen.index, 'declared'),
            'filtering attribute'
          );
        }
      }
    }
  }

  // 6. Parse C# Plugin Source Files (*.cs)
  const csFiles = files.filter((f) => f.ext === '.cs');
  for (const csf of csFiles) {
    const code = fileContents.get(csf.relPath);
    rawSources.push({ relPath: csf.relPath, kind: 'plugin_cs', content: code });

    const nsMatch = /\bnamespace\s+([A-Za-z0-9_.]+)/.exec(code);
    const classMatch = /\bclass\s+([A-Za-z0-9_]+)\s*:\s*[^\r\n{]*IPlugin/.exec(code) || /\bclass\s+([A-Za-z0-9_]+)/.exec(code);
    if (!classMatch) continue;

    const className = classMatch[1];
    const fullTypeName = nsMatch ? `${nsMatch[1]}.${className}` : className;
    const codeId = `plugin_code:${slugify(fullTypeName)}`;
    const codeReceipt = makeReceipt(csf.relPath, code, classMatch.index, 'declared');

    // Determine primary entity from any matching plugin step
    const matchedSteps = pluginStepMeta.filter(
      (s) => s.pluginType.toLowerCase() === fullTypeName.toLowerCase() || s.pluginType.endsWith(`.${className}`)
    );
    const primaryTables = new Set(matchedSteps.map((s) => s.primaryEntity).filter((e) => e && e !== 'none'));

    addNode({
      id: codeId,
      urn: `dataverse:plugin_code/${slugify(fullTypeName)}`,
      type: 'plugin_code',
      name: fullTypeName,
      displayName: `${className}.cs`,
      layer: 'server_logic',
      metadata: {
        fullTypeName,
        className,
        file: csf.relPath,
        isSynchronousStep: matchedSteps.some((s) => s.modeCode === 0),
        registeredSteps: matchedSteps.map((s) => s.id),
      },
      receipts: [codeReceipt],
    });

    for (const ms of matchedSteps) {
      addEdge(ms.id, codeId, 'executes_code', codeReceipt, 'executes plugin class');
    }

    // Static references to tables in C#: Retrieve("table", ...), new Entity("table", ...), QueryExpression("table")
    const tableRefRe = /\b(?:Retrieve|RetrieveMultiple|new\s+Entity|new\s+QueryExpression|new\s+EntityReference)\s*\(\s*"([a-z0-9_]+)"/gi;
    let tm;
    const referencedTables = new Set(primaryTables);
    while ((tm = tableRefRe.exec(code)) !== null) {
      const tbl = tm[1].toLowerCase();
      if (knownTables.has(tbl)) {
        referencedTables.add(tbl);
        const rel = /new\s+Entity/i.test(tm[0]) ? 'writes_table' : 'reads_table';
        addEdge(codeId, `table:${tbl}`, rel, makeReceipt(csf.relPath, code, tm.index, 'static_ref'), rel.replace('_', ' '));
      }
    }

    // Static references to fields in C#: GetAttributeValue<...>("field"), target["field"], new ColumnSet("f1", "f2")
    const fieldCallRe = /GetAttributeValue\s*<[^>]+>\s*\(\s*"([a-z0-9_]+)"\s*\)|\[\s*"([a-z0-9_]+)"\s*\]/gi;
    let fm;
    while ((fm = fieldCallRe.exec(code)) !== null) {
      const fname = (fm[1] || fm[2] || '').toLowerCase();
      if (!fname || fname === 'target') continue;
      // Resolve field against primary/referenced tables first, then unambiguous global known fields
      const candidateTables = [...referencedTables].filter((t) => knownFieldsByTable.get(t)?.has(fname));
      const resolvedTables =
        candidateTables.length > 0
          ? candidateTables
          : allKnownFields.get(fname)?.size === 1
            ? [...allKnownFields.get(fname)]
            : [];
      for (const t of resolvedTables) {
        const isWrite = code.slice(fm.index, fm.index + fm[0].length + 4).includes('=');
        const rel = isWrite ? 'writes_field' : 'reads_field';
        addEdge(codeId, `field:${t}.${fname}`, rel, makeReceipt(csf.relPath, code, fm.index, 'static_ref'), rel.replace('_', ' '));
      }
    }

    const colSetRe = /new\s+ColumnSet\s*\(([^)]+)\)/gi;
    let cm;
    while ((cm = colSetRe.exec(code)) !== null) {
      const argsStr = cm[1];
      const strRe = /"([a-z0-9_]+)"/gi;
      let sm;
      while ((sm = strRe.exec(argsStr)) !== null) {
        const fname = sm[1].toLowerCase();
        const candidateTables = [...referencedTables].filter((t) => knownFieldsByTable.get(t)?.has(fname));
        for (const t of candidateTables) {
          addEdge(
            codeId,
            `field:${t}.${fname}`,
            'reads_field',
            makeReceipt(csf.relPath, code, cm.index, 'static_ref'),
            'ColumnSet read'
          );
        }
      }
    }
  }

  // 7. Parse Power Automate Cloud Flows (Workflows/*.json)
  const flowFiles = files.filter((f) => /workflows\/.*\.json$/i.test(f.relPath));
  for (const ff of flowFiles) {
    const raw = fileContents.get(ff.relPath);
    rawSources.push({ relPath: ff.relPath, kind: 'cloud_flow', content: raw });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    const flowName = parsed.name || path.basename(ff.relPath, '.json');
    const displayName = parsed.properties?.displayName || flowName;
    const flowId = `cloud_flow:${slugify(flowName)}`;
    const flowReceipt = makeReceipt(ff.relPath, raw, 0, 'declared');
    const triggers = parsed.properties?.definition?.triggers || {};
    const actions = parsed.properties?.definition?.actions || {};

    const triggerSummaries = [];
    const referencedTables = new Set();

    for (const [trigKey, trigObj] of Object.entries(triggers)) {
      const params = trigObj?.inputs?.parameters || {};
      const entityName = (params['subscriptionRequest/entityname'] || '').toLowerCase();
      const filterAttr = params['subscriptionRequest/filteringattributes'];
      const msgCode = params['subscriptionRequest/message'];
      triggerSummaries.push({
        name: trigKey,
        entity: entityName || null,
        messageCode: msgCode ?? null,
        filteringAttributes: typeof filterAttr === 'string'
          ? filterAttr.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
          : [],
      });

      if (entityName && knownTables.has(entityName)) {
        referencedTables.add(entityName);
        const idx = Math.max(0, raw.indexOf(`"${entityName}"`));
        addEdge(
          flowId,
          `table:${entityName}`,
          'triggers_on_table',
          makeReceipt(ff.relPath, raw, idx, 'declared'),
          `flow trigger (${trigKey})`
        );
      }

      if (typeof filterAttr === 'string' && filterAttr.trim() && entityName) {
        const idx = Math.max(0, raw.indexOf('filteringattributes'));
        for (const fa of filterAttr.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
          if (knownFieldsByTable.get(entityName)?.has(fa)) {
            addEdge(
              flowId,
              `field:${entityName}.${fa}`,
              'filters_on_field',
              makeReceipt(ff.relPath, raw, idx, 'declared'),
              'trigger filter'
            );
          }
        }
      }
    }

    for (const [actKey, actObj] of Object.entries(actions)) {
      const params = actObj?.inputs?.parameters || {};
      if (params.entityName) {
        const resolved = singularizeEntitySet(params.entityName, knownTables);
        if (resolved && knownTables.has(resolved)) {
          referencedTables.add(resolved);
          const idx = Math.max(0, raw.indexOf(`"${params.entityName}"`));
          addEdge(
            flowId,
            `table:${resolved}`,
            'writes_table',
            makeReceipt(ff.relPath, raw, idx, 'declared'),
            `action: ${actKey}`
          );
        }
      }
    }

    // Expressions referencing fields: triggerOutputs()?['body/field'] or item/field
    const bodyFieldRe = /body\/([a-z0-9_]+)|"item\/([a-z0-9_]+)(?:@odata\.bind)?"/gi;
    let bfm;
    while ((bfm = bodyFieldRe.exec(raw)) !== null) {
      const fname = (bfm[1] || bfm[2] || '').toLowerCase();
      if (!fname) continue;
      const candidateTables = [...referencedTables].filter((t) => knownFieldsByTable.get(t)?.has(fname));
      for (const t of candidateTables) {
        const rel = bfm[2] ? 'writes_field' : 'reads_field';
        addEdge(flowId, `field:${t}.${fname}`, rel, makeReceipt(ff.relPath, raw, bfm.index, 'static_ref'), `flow ${rel.replace('_', ' ')}`);
      }
    }

    // Environment Variable references: parameters('envVarName')
    const envRefRe = /parameters\(\s*'([A-Za-z0-9_]+)'\s*\)/g;
    let em;
    while ((em = envRefRe.exec(raw)) !== null) {
      const evId = `env_var:${em[1]}`;
      if (nodes.has(evId)) {
        addEdge(flowId, evId, 'uses_env_var', makeReceipt(ff.relPath, raw, em.index, 'declared'), 'uses env var');
      }
    }

    addNode({
      id: flowId,
      urn: `dataverse:cloud_flow/${slugify(flowName)}`,
      type: 'cloud_flow',
      name: flowName,
      displayName,
      layer: 'automation',
      metadata: {
        state: parsed.properties?.state || 'Unknown',
        file: ff.relPath,
        triggers: triggerSummaries,
        actionCount: Object.keys(actions).length,
      },
      receipts: [flowReceipt],
    });
  }

  // 8. Parse WebResources (*.js)
  const jsFiles = files.filter((f) => /webresources\/.*\.(js|ts)$/i.test(f.relPath));
  const webResourceByName = new Map();

  for (const jf of jsFiles) {
    const code = fileContents.get(jf.relPath);
    rawSources.push({ relPath: jf.relPath, kind: 'web_resource', content: code });
    const fileName = path.basename(jf.relPath);
    const wrId = `web_resource:${slugify(fileName)}`;
    webResourceByName.set(fileName.toLowerCase(), wrId);

    const receipt = makeReceipt(jf.relPath, code, 0, 'declared');
    addNode({
      id: wrId,
      urn: `dataverse:web_resource/${slugify(fileName)}`,
      type: 'web_resource',
      name: fileName,
      displayName: fileName,
      layer: 'client_ui',
      metadata: {
        file: jf.relPath,
        usesDeprecatedXrmPage: /\bXrm\.Page\b/.test(code),
      },
      receipts: [receipt],
    });

    // Find bound tables from Entity.xml FormLibraries
    const boundTables = new Set(
      pendingFormLibraries
        .filter((fl) => fl.libName.toLowerCase() === fileName.toLowerCase())
        .map((fl) => fl.tableName)
    );

    // Xrm.WebApi calls
    const webApiRe = /Xrm\.WebApi\.(?:retrieveRecord|retrieveMultipleRecords|updateRecord|createRecord)\s*\(\s*["']([a-z0-9_]+)["']([^;\r\n]*)/gi;
    let wm;
    const extraTables = new Set(boundTables);
    while ((wm = webApiRe.exec(code)) !== null) {
      const tbl = wm[1].toLowerCase();
      if (knownTables.has(tbl)) {
        extraTables.add(tbl);
        const rel = /update|create/i.test(wm[0]) ? 'writes_table' : 'reads_table';
        addEdge(wrId, `table:${tbl}`, rel, makeReceipt(jf.relPath, code, wm.index, 'static_ref'), `Xrm.WebApi ${rel.replace('_', ' ')}`);

        const selectMatch = /\$select=([a-z0-9_,]+)/i.exec(wm[2] || '');
        if (selectMatch) {
          for (const f of selectMatch[1].split(',').map((s) => s.trim().toLowerCase())) {
            if (knownFieldsByTable.get(tbl)?.has(f)) {
              addEdge(wrId, `field:${tbl}.${f}`, 'reads_field', makeReceipt(jf.relPath, code, wm.index, 'static_ref'), 'WebApi $select');
            }
          }
        }
      }
    }

    // getAttribute("field") / getControl("field")
    const clientFieldRe = /\.(?:getAttribute|getControl)\s*\(\s*["']([a-z0-9_]+)["']\s*\)/gi;
    let cfm;
    while ((cfm = clientFieldRe.exec(code)) !== null) {
      const fname = cfm[1].toLowerCase();
      const candidateTables = [...boundTables].filter((t) => knownFieldsByTable.get(t)?.has(fname));
      const resolved =
        candidateTables.length > 0
          ? candidateTables
          : allKnownFields.get(fname)?.size === 1
            ? [...allKnownFields.get(fname)]
            : [];
      for (const t of resolved) {
        addEdge(wrId, `field:${t}.${fname}`, 'reads_field', makeReceipt(jf.relPath, code, cfm.index, 'static_ref'), 'client form script');
      }
    }
  }

  // Link Entity FormLibraries -> WebResources
  for (const fl of pendingFormLibraries) {
    const wrId = webResourceByName.get(fl.libName.toLowerCase());
    if (wrId) {
      addEdge(fl.tableId, wrId, 'loads_web_resource', fl.receipt, 'form library');
    }
  }

  return {
    solutionMeta,
    nodes,
    edges,
    pluginStepMeta,
    rawSources,
    fileCount: files.length,
  };
}
