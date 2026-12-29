/**
 * Pure runtime-agnostic parser for unpacked Microsoft Dynamics 365 / Power Platform
 * Solutions. Accepts a Map<relativePath, textContent> so it runs identically in:
 *   - Node.js CLI (`src/parser/parse-solution.mjs`)
 *   - Browser (drag-and-drop MySolution.zip or unpacked folder, 100% client-side)
 *   - Cloudflare Workers
 */
import {
  extractAllTags,
  extractAttr,
  extractFirstTag,
  extractSelfClosingTags,
  makeReceipt,
  normalizeRelPath,
  slugify,
  stripBom,
} from './xml-utils.mjs';

const STAGE_LABELS = {
  10: 'PreValidation',
  20: 'PreOperation',
  40: 'PostOperation',
};

const MODE_LABELS = {
  0: 'Synchronous',
  1: 'Asynchronous',
};

function getExt(relPath) {
  const idx = relPath.lastIndexOf('.');
  return idx >= 0 ? relPath.slice(idx).toLowerCase() : '';
}

function getBaseName(relPath, stripExt = '') {
  const clean = normalizeRelPath(relPath);
  const parts = clean.split('/');
  let name = parts[parts.length - 1] || clean;
  if (stripExt && name.toLowerCase().endsWith(stripExt.toLowerCase())) {
    name = name.slice(0, -stripExt.length);
  }
  return name;
}

function getParentDirName(relPath) {
  const parts = normalizeRelPath(relPath).split('/');
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0] || '';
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

/**
 * @param {Map<string, string>} rawFileMap - Map of relative paths -> UTF-8 contents
 * @param {string} fallbackName - Fallback solution name when Solution.xml is absent
 */
export function parseSolutionFiles(rawFileMap, fallbackName = 'UnpackedSolution') {
  const fileContents = new Map();
  const files = [];

  for (const [rawPath, content] of rawFileMap.entries()) {
    const relPath = normalizeRelPath(rawPath);
    const ext = getExt(relPath);
    files.push({ relPath, ext });
    if (['.xml', '.xaml', '.json', '.cs', '.js', '.ts', '.liquid', '.html', '.yaml', '.yml'].includes(ext)) {
      fileContents.set(relPath, stripBom(content));
    }
  }
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const nodes = new Map();
  const edges = [];
  const rawSources = [];
  const ribbonOrphans = [];
  const customApiIssues = [];
  const flowLoopCandidates = [];
  const globalDeletePrivileges = [];
  const prefixMismatches = [];
  const businessRuleConflicts = [];
  const missingConnectionRefs = [];
  const classicWorkflows = [];
  const disabledAutomations = [];

  function addNode(node) {
    if (!nodes.has(node.id)) {
      nodes.set(node.id, node);
    } else {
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
    uniqueName: fallbackName,
    displayName: fallbackName,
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
      if (prefix) solutionMeta.customizationPrefix = prefix.text.toLowerCase();
    }
    solutionMeta.sourceFile = solutionFile.relPath;
  }

  const expectedPrefix = solutionMeta.customizationPrefix ? `${solutionMeta.customizationPrefix}_` : '';
  const SYSTEM_PREFIXES = new Set(['address1', 'address2', 'address3', 'msdyn', 'mspp', 'adx', 'msfp']);

  function checkPrefix(logicalName, componentId, receipt, kindLabel) {
    if (!expectedPrefix || !logicalName.includes('_')) return;
    const prefix = logicalName.split('_')[0].toLowerCase();
    if (SYSTEM_PREFIXES.has(prefix)) return;
    if (!logicalName.toLowerCase().startsWith(expectedPrefix)) {
      prefixMismatches.push({
        componentId,
        logicalName,
        foundPrefix: `${prefix}_`,
        expectedPrefix,
        kindLabel,
        receipt,
      });
    }
  }

  // 2. Parse Tables & Fields (Entities/*/Entity.xml or customizations.xml)
  const knownTables = new Set();
  const knownFieldsByTable = new Map();
  const allKnownFields = new Map();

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
  const pendingPcfBindings = [];

  for (const ef of entityFiles) {
    const xml = fileContents.get(ef.relPath);
    rawSources.push({ relPath: ef.relPath, kind: 'entity_xml', content: xml });

    const entityBlocks = extractAllTags(xml, 'Entity', { caseSensitive: true });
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

      const displayName = (nameTag && extractAttr(nameTag.attrs, 'LocalizedName')) || logicalName;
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
      checkPrefix(logicalName, tableId, tableReceipt, 'custom table');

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
        checkPrefix(fieldName, fieldId, fieldReceipt, 'custom column');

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

      const ctrlDescs = extractAllTags(block.text, 'controlDescription');
      for (const cd of ctrlDescs) {
        const dataFieldTag = extractFirstTag(cd.text, 'datafieldname');
        const fieldName = dataFieldTag ? dataFieldTag.text.trim().toLowerCase() : null;
        const customCtrlBlocks = extractAllTags(cd.text, 'customControl');
        for (const cc of customCtrlBlocks) {
          const ctrlName = extractAttr(cc.attrs, 'name');
          if (!ctrlName) continue;
          pendingPcfBindings.push({
            tableId,
            tableName: logicalName,
            fieldName,
            controlName: ctrlName.trim(),
            receipt: makeReceipt(ef.relPath, xml, block.index + cd.index + cc.index, 'declared'),
          });
        }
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
  const envVarByLower = new Map();
  for (const evf of envVarFiles) {
    const xml = fileContents.get(evf.relPath);
    rawSources.push({ relPath: evf.relPath, kind: 'env_var', content: xml });
    const rootOpen = /<environmentvariabledefinition\b([^>]*)>/i.exec(xml);
    const schemaName = (rootOpen && extractAttr(rootOpen[1], 'schemaname')) || getParentDirName(evf.relPath);
    const dispTag = extractFirstTag(xml, 'displayname');
    const defaultValTag = extractFirstTag(xml, 'defaultvalue');
    const displayName = (dispTag && extractAttr(dispTag.attrs, 'default')) || schemaName;
    const receipt = makeReceipt(evf.relPath, xml, rootOpen ? rootOpen.index : 0, 'declared');
    const evId = `env_var:${schemaName}`;
    envVarByLower.set(schemaName.toLowerCase(), evId);

    addNode({
      id: evId,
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
    checkPrefix(schemaName, evId, receipt, 'environment variable');
  }

  // 3b. Parse Connection References (connectionreferences/**/connectionreference.xml OR monolithic customizations.xml)
  const connRefByLogical = new Map();
  const connRefSources = files.filter(
    (f) => /connectionreference\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  for (const crf of connRefSources) {
    const xml = fileContents.get(crf.relPath);
    const blocks = extractAllTags(xml, 'connectionreference');
    for (const blk of blocks) {
      const logicalName = (extractAttr(blk.attrs, 'connectionreferencelogicalname') || '').trim();
      if (!logicalName) continue;
      const dispTag = extractFirstTag(blk.text, 'connectionreferencedisplayname');
      const connTag = extractFirstTag(blk.text, 'connectorid');
      const crId = `connection_reference:${slugify(logicalName)}`;
      const rec = makeReceipt(crf.relPath, xml, blk.index, 'declared');
      connRefByLogical.set(logicalName.toLowerCase(), crId);

      addNode({
        id: crId,
        urn: `dataverse:connection_reference/${slugify(logicalName)}`,
        type: 'connection_reference',
        name: logicalName,
        displayName: (dispTag && dispTag.text) || logicalName,
        layer: 'config',
        metadata: {
          logicalName,
          connectorId: connTag ? connTag.text : '',
          file: crf.relPath,
        },
        receipts: [rec],
      });
      checkPrefix(logicalName, crId, rec, 'connection reference');
    }
  }

  // 4. Parse Security Roles (Roles/*.xml OR monolithic customizations.xml)
  const roleFiles = files.filter(
    (f) => /(^|\/)roles\/.*\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  for (const rf of roleFiles) {
    const xml = fileContents.get(rf.relPath);
    if (!/(^|\/)customizations\.xml$/i.test(rf.relPath)) {
      rawSources.push({ relPath: rf.relPath, kind: 'security_role', content: xml });
    }
    const roleBlocks = extractAllTags(xml, 'Role');
    for (const rb of roleBlocks) {
      const roleName = extractAttr(rb.attrs, 'name') || getBaseName(rf.relPath, '.xml');
      const roleId = `role:${slugify(roleName)}`;
      const roleReceipt = makeReceipt(rf.relPath, xml, rb.index, 'declared');
      const privileges = [];

      const privTags = extractSelfClosingTags(rb.text, 'RolePrivilege');
      for (const pt of privTags) {
        const pName = extractAttr(pt.attrs, 'name') || '';
        const pLevel = extractAttr(pt.attrs, 'level') || 'Unknown';
        const m = /^prv(Create|Read|Write|Delete|Append|AppendTo|Assign|Share)(.+)$/i.exec(pName);
        if (m) {
          const verb = m[1];
          const ent = m[2].toLowerCase();
          const privReceipt = makeReceipt(rf.relPath, xml, rb.index + pt.index, 'declared');
          privileges.push({ name: pName, verb, table: ent, level: pLevel });
          if (knownTables.has(ent)) {
            addEdge(roleId, `table:${ent}`, 'grants_privilege', privReceipt, `${verb} (${pLevel})`);
          }
          if (verb.toLowerCase() === 'delete' && pLevel.toLowerCase() === 'global') {
            globalDeletePrivileges.push({
              roleId,
              roleName,
              table: ent,
              privilegeName: pName,
              receipt: privReceipt,
            });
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
  }

  // 5. Parse Plugin Steps (SdkMessageProcessingSteps/*.xml OR monolithic customizations.xml)
  const stepFiles = files.filter(
    (f) => /sdkmessageprocessingsteps\/.*\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  const pluginStepMeta = [];

  for (const sf of stepFiles) {
    const xml = fileContents.get(sf.relPath);
    if (!/(^|\/)customizations\.xml$/i.test(sf.relPath)) {
      rawSources.push({ relPath: sf.relPath, kind: 'plugin_step', content: xml });
    }
    const stepBlocks = extractAllTags(xml, 'SdkMessageProcessingStep');
    for (const sb of stepBlocks) {
      const stepName = extractAttr(sb.attrs, 'Name') || getBaseName(sf.relPath, '.xml');
      const pluginTypeTag = extractFirstTag(sb.text, 'PluginTypeName');
      const entityTag = extractFirstTag(sb.text, 'PrimaryEntity');
      const msgTag = extractFirstTag(sb.text, 'SdkMessageName');
      const stageTag = extractFirstTag(sb.text, 'Stage');
      const modeTag = extractFirstTag(sb.text, 'Mode');
      const filterTag = extractFirstTag(sb.text, 'FilteringAttributes');
      const descTag = extractFirstTag(sb.text, 'Description');
      const stateTag = extractFirstTag(sb.text, 'StateCode');
      const autoDelTag = extractFirstTag(sb.text, 'AsyncAutoDelete');

      const pluginType = pluginTypeTag ? pluginTypeTag.text.trim() : stepName;
      const primaryEntity = entityTag ? entityTag.text.trim().toLowerCase() : 'none';
      const message = msgTag ? msgTag.text.trim() : 'Unknown';
      const stageNum = stageTag ? Number(stageTag.text) : null;
      const modeNum = modeTag ? Number(modeTag.text) : null;
      const stateCode = stateTag ? Number(stateTag.text) : null;
      const asyncAutoDelete = autoDelTag
        ? autoDelTag.text.trim() === '1' || autoDelTag.text.trim().toLowerCase() === 'true'
        : null;
      const filteringAttributes =
        filterTag && filterTag.text.trim()
          ? filterTag.text.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
          : [];

      const stepId = `plugin_step:${slugify(`${pluginType}-${message}-${primaryEntity}`)}`;
      const stepReceipt = makeReceipt(sf.relPath, xml, sb.index, 'declared');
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
        stateCode,
        asyncAutoDelete,
        filteringAttributes,
        description: descTag ? descTag.text : '',
        relPath: sf.relPath,
        xml,
        filterLineOffset: sb.index + (filterTag ? filterTag.index : 0),
        stepOffset: sb.index,
      };
      pluginStepMeta.push(stepInfo);

      if (stateCode === 1) {
        disabledAutomations.push({
          componentId: stepId,
          kind: 'Plugin Step',
          name: stepName,
          stateLabel: 'Disabled (StateCode=1)',
          receipt: makeReceipt(sf.relPath, xml, sb.index + (stateTag ? stateTag.index : 0), 'declared'),
        });
      }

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
          stateCode,
          asyncAutoDelete,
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
            makeReceipt(sf.relPath, xml, sb.index + (entityTag ? entityTag.index : 0), 'declared'),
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
              makeReceipt(sf.relPath, xml, sb.index + (filterTag ? filterTag.index : 0), 'declared'),
              'filtering attribute'
            );
          }
        }
      }
    }
  }

  // 6. Parse C# Plugin Source Files
  const csFiles = files.filter((f) => f.ext === '.cs');
  for (const csf of csFiles) {
    const code = fileContents.get(csf.relPath);
    rawSources.push({ relPath: csf.relPath, kind: 'plugin_cs', content: code });

    const nsMatch = /\bnamespace\s+([A-Za-z0-9_.]+)/.exec(code);
    const classMatch =
      /\bclass\s+([A-Za-z0-9_]+)\s*:\s*[^\r\n{]*IPlugin/.exec(code) || /\bclass\s+([A-Za-z0-9_]+)/.exec(code);
    if (!classMatch) continue;

    const className = classMatch[1];
    const fullTypeName = nsMatch ? `${nsMatch[1]}.${className}` : className;
    const codeId = `plugin_code:${slugify(fullTypeName)}`;
    const codeReceipt = makeReceipt(csf.relPath, code, classMatch.index, 'declared');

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

    const tableRefRe =
      /\b(?:Retrieve|RetrieveMultiple|new\s+Entity|new\s+QueryExpression|new\s+EntityReference)\s*\(\s*"([a-z0-9_]+)"/gi;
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

    const fieldCallRe = /GetAttributeValue\s*<[^>]+>\s*\(\s*"([a-z0-9_]+)"\s*\)|\[\s*"([a-z0-9_]+)"\s*\]/gi;
    let fm;
    while ((fm = fieldCallRe.exec(code)) !== null) {
      const fname = (fm[1] || fm[2] || '').toLowerCase();
      if (!fname || fname === 'target') continue;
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
          addEdge(codeId, `field:${t}.${fname}`, 'reads_field', makeReceipt(csf.relPath, code, cm.index, 'static_ref'), 'ColumnSet read');
        }
      }
    }
  }

  // 7. Parse Power Automate Cloud Flows
  const flowFiles = files.filter((f) => /workflows\/.*\.json$/i.test(f.relPath));
  const pendingChildFlows = [];
  for (const ff of flowFiles) {
    const raw = fileContents.get(ff.relPath);
    rawSources.push({ relPath: ff.relPath, kind: 'cloud_flow', content: raw });

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    const flowName = parsed.name || getBaseName(ff.relPath, '.json');
    const displayName = parsed.properties?.displayName || flowName;
    const flowId = `cloud_flow:${slugify(flowName)}`;
    const flowReceipt = makeReceipt(ff.relPath, raw, 0, 'declared');
    const triggers = parsed.properties?.definition?.triggers || {};
    const actions = parsed.properties?.definition?.actions || {};

    const triggerSummaries = [];
    const referencedTables = new Set();
    const triggeredUpdateTables = new Map(); // table -> { hasFilter, hasCondition, trigKey }
    const writtenTables = [];

    for (const [trigKey, trigObj] of Object.entries(triggers)) {
      const params = trigObj?.inputs?.parameters || {};
      const entityName = (params['subscriptionRequest/entityname'] || '').toLowerCase();
      const filterAttr = params['subscriptionRequest/filteringattributes'];
      const msgCode = params['subscriptionRequest/message'];
      const filterList =
        typeof filterAttr === 'string'
          ? filterAttr.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
          : [];
      const hasCondition = Array.isArray(trigObj?.conditions) && trigObj.conditions.length > 0;

      triggerSummaries.push({
        name: trigKey,
        entity: entityName || null,
        messageCode: msgCode ?? null,
        filteringAttributes: filterList,
      });

      if (entityName && knownTables.has(entityName)) {
        referencedTables.add(entityName);
        if (msgCode === 3 || msgCode === 4 || msgCode === 5 || String(trigKey).toLowerCase().includes('modified')) {
          triggeredUpdateTables.set(entityName, { hasFilter: filterList.length > 0, hasCondition, trigKey });
        }
        const idx = Math.max(0, raw.indexOf(`"${entityName}"`));
        addEdge(flowId, `table:${entityName}`, 'triggers_on_table', makeReceipt(ff.relPath, raw, idx, 'declared'), `flow trigger (${trigKey})`);
      }

      if (filterList.length > 0 && entityName) {
        const idx = Math.max(0, raw.indexOf('filteringattributes'));
        for (const fa of filterList) {
          if (knownFieldsByTable.get(entityName)?.has(fa)) {
            addEdge(flowId, `field:${entityName}.${fa}`, 'filters_on_field', makeReceipt(ff.relPath, raw, idx, 'declared'), 'trigger filter');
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
          const rec = makeReceipt(ff.relPath, raw, idx, 'declared');
          writtenTables.push({ table: resolved, actKey, receipt: rec });
          addEdge(flowId, `table:${resolved}`, 'writes_table', rec, `action: ${actKey}`);
        }
      }
    }

    // Detect self-trigger infinite loop hazard
    for (const wt of writtenTables) {
      const trigInfo = triggeredUpdateTables.get(wt.table);
      if (trigInfo && !trigInfo.hasFilter && !trigInfo.hasCondition) {
        flowLoopCandidates.push({
          flowId,
          flowName: displayName,
          table: wt.table,
          triggerName: trigInfo.trigKey,
          actionName: wt.actKey,
          receipt: wt.receipt,
        });
      }
    }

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

    const envRefRe = /parameters\(\s*'([^']+)'\s*\)/g;
    let em;
    while ((em = envRefRe.exec(raw)) !== null) {
      const rawParam = em[1].trim();
      if (!rawParam || rawParam.startsWith('$')) continue;
      // Match both direct parameters('contoso_MyVar') and Power Automate Display Name (schema_name) format
      const parenMatch = /\(([A-Za-z0-9_]+)\)\s*$/.exec(rawParam);
      const schemaCandidate = (parenMatch ? parenMatch[1] : rawParam).toLowerCase();
      const evId = envVarByLower.get(schemaCandidate);
      if (evId && nodes.has(evId)) {
        addEdge(flowId, evId, 'uses_env_var', makeReceipt(ff.relPath, raw, em.index, 'declared'), 'uses env var');
      }
    }

    // Track Child-Flow invocations via workflowReferenceName (resolved in second pass once all flows are indexed)
    const childFlowRe = /"workflowReferenceName"\s*:\s*"([0-9a-f-]{36})"/gi;
    let cfm;
    while ((cfm = childFlowRe.exec(raw)) !== null) {
      pendingChildFlows.push({
        fromFlowId: flowId,
        targetGuid: cfm[1].toLowerCase(),
        receipt: makeReceipt(ff.relPath, raw, cfm.index, 'declared'),
      });
    }

    // Connection Reference bindings in Cloud Flow
    const flowConnRefs = parsed.properties?.connectionReferences || {};
    for (const crObj of Object.values(flowConnRefs)) {
      const logical = crObj?.connection?.connectionReferenceLogicalName;
      if (!logical) continue;
      const idx = Math.max(0, raw.indexOf(logical));
      const rec = makeReceipt(ff.relPath, raw, idx, 'declared');
      const matchedCrId = connRefByLogical.get(logical.toLowerCase());
      if (matchedCrId) {
        addEdge(flowId, matchedCrId, 'uses_connection_ref', rec, 'connection reference');
      } else {
        missingConnectionRefs.push({
          flowId,
          flowName: displayName,
          missingRef: logical,
          receipt: rec,
        });
      }
    }

    const flowState = parsed.properties?.state || 'Unknown';
    if (['stopped', 'draft', 'suspended', 'off'].includes(String(flowState).toLowerCase())) {
      const idx = Math.max(0, raw.indexOf('"state"'));
      disabledAutomations.push({
        componentId: flowId,
        kind: 'Cloud Flow',
        name: displayName,
        stateLabel: String(flowState),
        receipt: makeReceipt(ff.relPath, raw, idx, 'declared'),
      });
    }

    addNode({
      id: flowId,
      urn: `dataverse:cloud_flow/${slugify(flowName)}`,
      type: 'cloud_flow',
      name: flowName,
      displayName,
      layer: 'automation',
      metadata: {
        state: flowState,
        file: ff.relPath,
        triggers: triggerSummaries,
        actionCount: Object.keys(actions).length,
      },
      receipts: [flowReceipt],
    });
  }

  // 8. Parse WebResources
  const jsFiles = files.filter((f) => /webresources\/.*\.(js|ts)$/i.test(f.relPath));
  const webResourceByName = new Map();
  const jsReferencedFields = new Map(); // fieldId -> Array<{ wrId, receipt }>

  for (const jf of jsFiles) {
    const code = fileContents.get(jf.relPath);
    rawSources.push({ relPath: jf.relPath, kind: 'web_resource', content: code });
    const fileName = getBaseName(jf.relPath);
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

    const boundTables = new Set(
      pendingFormLibraries.filter((fl) => fl.libName.toLowerCase() === fileName.toLowerCase()).map((fl) => fl.tableName)
    );

    const webApiRe =
      /Xrm\.WebApi\.(?:retrieveRecord|retrieveMultipleRecords|updateRecord|createRecord)\s*\(\s*["']([a-z0-9_]+)["']([^;\r\n]*)/gi;
    let wm;
    while ((wm = webApiRe.exec(code)) !== null) {
      const tbl = wm[1].toLowerCase();
      if (knownTables.has(tbl)) {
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
        const fieldId = `field:${t}.${fname}`;
        const rec = makeReceipt(jf.relPath, code, cfm.index, 'static_ref');
        addEdge(wrId, fieldId, 'reads_field', rec, 'client form script');
        if (!jsReferencedFields.has(fieldId)) jsReferencedFields.set(fieldId, []);
        jsReferencedFields.get(fieldId).push({ wrId, receipt: rec });
      }
    }
  }

  for (const fl of pendingFormLibraries) {
    const wrId = webResourceByName.get(fl.libName.toLowerCase());
    if (wrId) {
      addEdge(fl.tableId, wrId, 'loads_web_resource', fl.receipt, 'form library');
    }
  }

  // 9. Parse Business Process Flows, Business Rules & Calculated Formulas (*.xaml)
  const xamlFiles = files.filter((f) => f.ext === '.xaml');

  for (const xf of xamlFiles) {
    const xaml = fileContents.get(xf.relPath);

    // 9a. Dataverse Calculated / Rollup field formulas live under Formulas/<entity>-<field>.xaml
    if (/(^|\/)formulas\/[^/]+\.xaml$/i.test(xf.relPath)) {
      const base = getBaseName(xf.relPath, '.xaml');
      const dashIdx = base.indexOf('-');
      if (dashIdx > 0) {
        const ent = base.slice(0, dashIdx).toLowerCase();
        const col = base.slice(dashIdx + 1).toLowerCase();
        const fieldId = `field:${ent}.${col}`;
        if (nodes.has(fieldId)) {
          const rec = makeReceipt(xf.relPath, xaml, 0, 'declared');
          const fnNode = nodes.get(fieldId);
          fnNode.metadata.hasCalculatedFormula = true;
          fnNode.receipts.push(rec);
        }
      }
      continue;
    }

    const isBusinessRule =
      /<[\w:]*BusinessRule\b/i.test(xaml) ||
      /Microsoft\.Crm\.Workflow\.ClientActivities/i.test(xaml) ||
      /businessrule/i.test(xf.relPath);

    if (isBusinessRule) {
      rawSources.push({ relPath: xf.relPath, kind: 'business_rule', content: xaml });
      const brOpen = /<[\w:]*BusinessRule\b([^>]*)>/i.exec(xaml);
      const brUnique = (brOpen && extractAttr(brOpen[1], 'UniqueName')) || getBaseName(xf.relPath, '.xaml');
      const brName = (brOpen && extractAttr(brOpen[1], 'Name')) || brUnique;
      const primaryEnt = (brOpen && extractAttr(brOpen[1], 'PrimaryEntity'))?.toLowerCase() || '';
      const brScope = (brOpen && extractAttr(brOpen[1], 'Scope')) || 'Entity';
      const brId = `business_rule:${slugify(brUnique)}`;
      const brReceipt = makeReceipt(xf.relPath, xaml, brOpen ? brOpen.index : 0, 'declared');

      addNode({
        id: brId,
        urn: `dataverse:business_rule/${slugify(brUnique)}`,
        type: 'business_rule',
        name: brUnique,
        displayName: brName,
        layer: 'client_ui',
        metadata: { primaryEntity: primaryEnt || null, scope: brScope, file: xf.relPath },
        receipts: [brReceipt],
      });

      if (primaryEnt && knownTables.has(primaryEnt)) {
        addEdge(brId, `table:${primaryEnt}`, 'governs_table', brReceipt, `Business Rule (${brScope})`);
      }

      const actionTags = [
        ...extractSelfClosingTags(xaml, '[\\w:]*SetAttributeValue'),
        ...extractSelfClosingTags(xaml, '[\\w:]*SetFieldRequiredLevel'),
        ...extractSelfClosingTags(xaml, '[\\w:]*SetVisibility'),
        ...extractSelfClosingTags(xaml, '[\\w:]*ConditionField'),
      ];

      for (const at of actionTags) {
        const fn = (extractAttr(at.attrs, 'AttributeName') || extractAttr(at.attrs, 'FieldName') || '').toLowerCase();
        if (!fn || !primaryEnt || !knownFieldsByTable.get(primaryEnt)?.has(fn)) continue;
        const fieldId = `field:${primaryEnt}.${fn}`;
        const rec = makeReceipt(xf.relPath, xaml, at.index, 'declared');
        const isAction = !/ConditionField/i.test(at.raw);
        addEdge(brId, fieldId, isAction ? 'mutates_field' : 'reads_field', rec, isAction ? 'Business Rule action' : 'Business Rule condition');

        if (isAction && jsReferencedFields.has(fieldId)) {
          businessRuleConflicts.push({
            componentId: brId,
            ruleName: brName,
            fieldId,
            webResources: [...new Set(jsReferencedFields.get(fieldId).map((x) => x.wrId))],
            receipt: rec,
          });
        }
      }
      continue;
    }

    rawSources.push({ relPath: xf.relPath, kind: 'bpf_xaml', content: xaml });
    const procOpen = /<[\w:]*ProcessDefinition\b([^>]*)>/i.exec(xaml);
    const stageBlocks = extractAllTags(xaml, '[\\w:]*StageStep');

    // Classic XAML Workflow (no ProcessDefinition / StageStep, uses Microsoft.Crm.Workflow.Activities or mxswa:Workflow)
    const isClassicXaml =
      !procOpen &&
      stageBlocks.length === 0 &&
      (/Microsoft\.Crm\.Workflow\.Activities/i.test(xaml) || /<mxswa:Workflow\b/i.test(xaml));
    if (isClassicXaml) {
      const wfName = getBaseName(xf.relPath, '.xaml');
      const wfId = `bpf:${slugify(wfName)}`;
      const wfRec = makeReceipt(xf.relPath, xaml, 0, 'declared');
      classicWorkflows.push({
        componentId: wfId,
        name: wfName,
        categoryLabel: 'Classic XAML Workflow',
        receipt: wfRec,
      });
      addNode({
        id: wfId,
        urn: `dataverse:bpf/${slugify(wfName)}`,
        type: 'bpf',
        name: wfName,
        displayName: `${wfName} (Classic Workflow)`,
        layer: 'automation',
        metadata: { classicWorkflow: true, file: xf.relPath },
        receipts: [wfRec],
      });
      continue;
    }

    const bpfUnique = (procOpen && extractAttr(procOpen[1], 'UniqueName')) || getBaseName(xf.relPath, '.xaml');
    const bpfName = (procOpen && extractAttr(procOpen[1], 'Name')) || bpfUnique;
    const primaryEnt = (procOpen && extractAttr(procOpen[1], 'PrimaryEntity'))?.toLowerCase() || null;
    const bpfId = `bpf:${slugify(bpfUnique)}`;
    const bpfReceipt = makeReceipt(xf.relPath, xaml, procOpen ? procOpen.index : 0, 'declared');

    const stages = [];
    for (const sb of stageBlocks) {
      const stageName = extractAttr(sb.attrs, 'Name') || 'Stage';
      const stageEntity = (extractAttr(sb.attrs, 'EntityName') || primaryEnt || '').toLowerCase();
      const stageFields = [];

      if (stageEntity && knownTables.has(stageEntity)) {
        addEdge(bpfId, `table:${stageEntity}`, 'stages_on_table', makeReceipt(xf.relPath, xaml, sb.index, 'declared'), `BPF stage: ${stageName}`);
      }

      const ctrlTags = extractSelfClosingTags(sb.text, '[\\w:]*Control');
      for (const ct of ctrlTags) {
        const df = (extractAttr(ct.attrs, 'DataFieldName') || '').toLowerCase();
        if (!df) continue;
        stageFields.push(df);
        if (stageEntity && knownFieldsByTable.get(stageEntity)?.has(df)) {
          addEdge(bpfId, `field:${stageEntity}.${df}`, 'requires_stage_field', makeReceipt(xf.relPath, xaml, sb.index + ct.index, 'declared'), `BPF step (${stageName})`);
        }
      }
      stages.push({ name: stageName, entity: stageEntity, fields: stageFields });
    }

    addNode({
      id: bpfId,
      urn: `dataverse:bpf/${slugify(bpfUnique)}`,
      type: 'bpf',
      name: bpfUnique,
      displayName: bpfName,
      layer: 'automation',
      metadata: {
        primaryEntity: primaryEnt,
        stageCount: stages.length,
        stages,
        file: xf.relPath,
      },
      receipts: [bpfReceipt],
    });
  }

  // 9b. Parse Workflow XML metadata (Workflows/*.xml or customizations.xml <Workflow>) for Classic Workflows, Dialogs & Disabled Flows/Rules
  const wfXmlFiles = files.filter(
    (f) => /(^|\/)workflows\/.*\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  const seenClassicWf = new Set(classicWorkflows.map((c) => c.name.toLowerCase()));
  for (const wxf of wfXmlFiles) {
    const xml = fileContents.get(wxf.relPath);
    const wfBlocks = extractAllTags(xml, 'Workflow');
    for (const wb of wfBlocks) {
      const wfName = extractAttr(wb.attrs, 'Name') || getBaseName(wxf.relPath, '.xml');
      const catTag = extractFirstTag(wb.text, 'Category');
      const stateTag = extractFirstTag(wb.text, 'StateCode');
      const catNum = catTag ? Number(catTag.text.trim()) : null;
      const stateNum = stateTag ? Number(stateTag.text.trim()) : null;
      const rec = makeReceipt(wxf.relPath, xml, wb.index, 'declared');

      if ((catNum === 0 || catNum === 1) && !seenClassicWf.has(wfName.toLowerCase())) {
        seenClassicWf.add(wfName.toLowerCase());
        const wfId = `bpf:${slugify(wfName)}`;
        const categoryLabel = catNum === 1 ? 'Legacy Dialog (Category=1)' : 'Classic Workflow (Category=0)';
        classicWorkflows.push({
          componentId: wfId,
          name: wfName,
          categoryLabel,
          receipt: rec,
        });
        if (!nodes.has(wfId)) {
          addNode({
            id: wfId,
            urn: `dataverse:bpf/${slugify(wfName)}`,
            type: 'bpf',
            name: wfName,
            displayName: `${wfName} (${catNum === 1 ? 'Legacy Dialog' : 'Classic Workflow'})`,
            layer: 'automation',
            metadata: { classicWorkflow: true, category: catNum, stateCode: stateNum, file: wxf.relPath },
            receipts: [rec],
          });
        }
      }

      if (stateNum === 0 && (catNum === 2 || catNum === 5)) {
        const kind = catNum === 5 ? 'Cloud Flow' : 'Business Rule';
        const cid = catNum === 5 ? `cloud_flow:${slugify(wfName)}` : `business_rule:${slugify(wfName)}`;
        disabledAutomations.push({
          componentId: nodes.has(cid) ? cid : `file:${wxf.relPath}`,
          kind,
          name: wfName,
          stateLabel: 'Draft / Off (StateCode=0)',
          receipt: makeReceipt(wxf.relPath, xml, wb.index + (stateTag ? stateTag.index : 0), 'declared'),
        });
      }
    }
  }

  // 10. Parse Custom APIs
  const customApiFiles = files.filter((f) => /customapi\.xml$/i.test(f.relPath));
  const pluginCodeByType = new Map(
    [...nodes.values()]
      .filter((n) => n.type === 'plugin_code')
      .map((n) => [n.metadata.fullTypeName.toLowerCase(), n.id])
  );

  for (const caf of customApiFiles) {
    const xml = fileContents.get(caf.relPath);
    rawSources.push({ relPath: caf.relPath, kind: 'custom_api', content: xml });
    const rootOpen = /<customapi\b([^>]*)>/i.exec(xml);
    if (!rootOpen) continue;

    const uniqueName = extractAttr(rootOpen[1], 'uniquename') || getParentDirName(caf.relPath);
    const dispTag = extractFirstTag(xml, 'displayname');
    const displayName = (dispTag && extractAttr(dispTag.attrs, 'default')) || uniqueName;
    const boundEntTag = extractFirstTag(xml, 'boundentitylogicalname');
    const boundEntity = boundEntTag ? boundEntTag.text.trim().toLowerCase() : '';
    const pluginTypeTag = extractFirstTag(xml, 'plugintypename');
    const pluginTypeName = pluginTypeTag ? pluginTypeTag.text.trim() : '';
    const reqParams = extractAllTags(xml, 'customapirequestparameter').map((p) => extractAttr(p.attrs, 'uniquename')).filter(Boolean);
    const respProps = extractAllTags(xml, 'customapiresponseproperty').map((p) => extractAttr(p.attrs, 'uniquename')).filter(Boolean);

    const apiId = `custom_api:${slugify(uniqueName)}`;
    const apiReceipt = makeReceipt(caf.relPath, xml, rootOpen.index, 'declared');

    addNode({
      id: apiId,
      urn: `dataverse:custom_api/${slugify(uniqueName)}`,
      type: 'custom_api',
      name: uniqueName,
      displayName,
      layer: 'server_logic',
      metadata: {
        boundEntity: boundEntity || 'global',
        pluginTypeName: pluginTypeName || null,
        requestParameters: reqParams,
        responseProperties: respProps,
        file: caf.relPath,
      },
      receipts: [apiReceipt],
    });

    if (boundEntity && knownTables.has(boundEntity)) {
      addEdge(apiId, `table:${boundEntity}`, 'bound_to_table', makeReceipt(caf.relPath, xml, boundEntTag.index, 'declared'), 'bound Custom API');
    }

    const matchedCodeId = pluginTypeName ? pluginCodeByType.get(pluginTypeName.toLowerCase()) : null;
    if (matchedCodeId) {
      addEdge(apiId, matchedCodeId, 'executes_code', makeReceipt(caf.relPath, xml, pluginTypeTag.index, 'declared'), 'Custom API handler');
    } else {
      customApiIssues.push({
        apiId,
        uniqueName,
        pluginTypeName,
        receipt: makeReceipt(caf.relPath, xml, pluginTypeTag ? pluginTypeTag.index : rootOpen.index, 'declared'),
      });
    }
  }

  // 11. Parse RibbonDiffXml (Entities/*/RibbonDiff.xml OR monolithic customizations.xml)
  const ribbonFiles = files.filter(
    (f) => /ribbondiff\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  for (const rf of ribbonFiles) {
    const xml = fileContents.get(rf.relPath);
    if (!/(^|\/)customizations\.xml$/i.test(rf.relPath)) {
      rawSources.push({ relPath: rf.relPath, kind: 'ribbon_diff', content: xml });
    }
    const entityMatch = /(?:^|\/)entities\/([^/]+)\/ribbondiff\.xml$/i.exec(rf.relPath);
    const parentTable = entityMatch ? entityMatch[1].toLowerCase() : null;

    const cmdDefs = extractAllTags(xml, 'CommandDefinition');
    for (const cd of cmdDefs) {
      const cmdIdAttr = extractAttr(cd.attrs, 'Id');
      if (!cmdIdAttr) continue;
      const ribId = `ribbon_command:${slugify(cmdIdAttr)}`;
      const ribReceipt = makeReceipt(rf.relPath, xml, cd.index, 'declared');
      const shortName = cmdIdAttr.split('.').slice(-2).join('.');
      const jsFns = extractSelfClosingTags(cd.text, 'JavaScriptFunction');
      const linkedFns = [];

      for (const jf of jsFns) {
        const fnName = extractAttr(jf.attrs, 'FunctionName') || '';
        const libRaw = extractAttr(jf.attrs, 'Library') || '';
        const libName = libRaw.replace(/^\$webresource:/i, '').trim();
        linkedFns.push({ functionName: fnName, library: libName });

        const wrId = webResourceByName.get(libName.toLowerCase());
        const jsReceipt = makeReceipt(rf.relPath, xml, cd.index + jf.index, 'declared');
        if (wrId) {
          addEdge(ribId, wrId, 'invokes_web_resource', jsReceipt, fnName ? `JS: ${fnName}` : 'ribbon JS');
        } else if (libName) {
          ribbonOrphans.push({
            componentId: ribId,
            commandId: cmdIdAttr,
            missingLibrary: libName,
            receipt: jsReceipt,
          });
        }
      }

      addNode({
        id: ribId,
        urn: `dataverse:ribbon_command/${slugify(cmdIdAttr)}`,
        type: 'ribbon_command',
        name: cmdIdAttr,
        displayName: `Ribbon: ${shortName}`,
        layer: 'client_ui',
        metadata: { commandId: cmdIdAttr, entity: parentTable, functions: linkedFns, file: rf.relPath },
        receipts: [ribReceipt],
      });

      if (parentTable && knownTables.has(parentTable)) {
        addEdge(`table:${parentTable}`, ribId, 'defines_ribbon_command', ribReceipt, 'ribbon command');
      }
    }
  }

  // 12. Parse PCF Controls
  const pcfFiles = files.filter((f) => /controlmanifest\.xml$/i.test(f.relPath));
  const pcfByFullName = new Map();

  for (const pf of pcfFiles) {
    const xml = fileContents.get(pf.relPath);
    rawSources.push({ relPath: pf.relPath, kind: 'pcf_manifest', content: xml });
    const ctrlOpen = /<control\b([^>]*)>/i.exec(xml);
    if (!ctrlOpen) continue;

    const ns = extractAttr(ctrlOpen[1], 'namespace') || '';
    const ctor = extractAttr(ctrlOpen[1], 'constructor') || getParentDirName(pf.relPath);
    const version = extractAttr(ctrlOpen[1], 'version') || '0.0.0';
    const displayName = extractAttr(ctrlOpen[1], 'display-name-key') || ctor;
    const fullName = ns ? `${ns}.${ctor}` : ctor;
    const pcfId = `pcf_control:${slugify(fullName)}`;
    const pcfReceipt = makeReceipt(pf.relPath, xml, ctrlOpen.index, 'declared');
    pcfByFullName.set(fullName.toLowerCase(), pcfId);

    const props = extractSelfClosingTags(xml, 'property').map((p) => ({
      name: extractAttr(p.attrs, 'name'),
      type: extractAttr(p.attrs, 'of-type'),
      usage: extractAttr(p.attrs, 'usage'),
    }));

    addNode({
      id: pcfId,
      urn: `dataverse:pcf_control/${slugify(fullName)}`,
      type: 'pcf_control',
      name: fullName,
      displayName: `${displayName} (PCF)`,
      layer: 'client_ui',
      metadata: { fullName, version, properties: props, file: pf.relPath },
      receipts: [pcfReceipt],
    });
  }

  for (const pb of pendingPcfBindings) {
    const pcfId = pcfByFullName.get(pb.controlName.toLowerCase());
    if (!pcfId) continue;
    addEdge(pb.tableId, pcfId, 'uses_pcf_control', pb.receipt, 'form PCF binding');
    if (pb.fieldName && knownFieldsByTable.get(pb.tableName)?.has(pb.fieldName)) {
      addEdge(pcfId, `field:${pb.tableName}.${pb.fieldName}`, 'renders_field', pb.receipt, 'PCF bound column');
    }
  }

  // 13. Parse Model-Driven App Modules (AppModules/**/AppModule.xml OR monolithic customizations.xml)
  const appModuleFiles = files.filter(
    (f) => /appmodule\.xml$/i.test(f.relPath) || /(^|\/)customizations\.xml$/i.test(f.relPath)
  );
  for (const amf of appModuleFiles) {
    const xml = fileContents.get(amf.relPath);
    if (!/(^|\/)customizations\.xml$/i.test(amf.relPath)) {
      rawSources.push({ relPath: amf.relPath, kind: 'app_module', content: xml });
    }
    const appBlocks = extractAllTags(xml, 'AppModule');
    for (const blk of appBlocks) {
      const uNameTag = extractFirstTag(blk.text, 'UniqueName');
      const locTag = extractSelfClosingTags(blk.text, 'LocalizedName')[0];
      const uniqueName = (uNameTag && uNameTag.text) || getParentDirName(amf.relPath);
      if (!uniqueName || uniqueName === 'customizations.xml') continue;
      const displayName = (locTag && extractAttr(locTag.attrs, 'description')) || uniqueName;
      const appId = `app_module:${slugify(uniqueName)}`;
      const appReceipt = makeReceipt(amf.relPath, xml, blk.index + (uNameTag ? uNameTag.index : 0), 'declared');

      const compTags = extractSelfClosingTags(blk.text, 'AppModuleComponent');
      const exposedTables = [];
      for (const ct of compTags) {
        const compType = extractAttr(ct.attrs, 'type');
        const schemaName = (extractAttr(ct.attrs, 'schemaName') || '').toLowerCase();
        if (compType === '1' && schemaName && knownTables.has(schemaName)) {
          exposedTables.push(schemaName);
          addEdge(appId, `table:${schemaName}`, 'exposes_table', makeReceipt(amf.relPath, xml, blk.index + ct.index, 'declared'), 'app module table');
        }
      }

      addNode({
        id: appId,
        urn: `dataverse:app_module/${slugify(uniqueName)}`,
        type: 'app_module',
        name: uniqueName,
        displayName: `${displayName} (App)`,
        layer: 'client_ui',
        metadata: { uniqueName, exposedTables, file: amf.relPath },
        receipts: [appReceipt],
      });
    }
  }

  // 13b. Parse Canvas Apps (<CanvasApp> in customizations.xml + nested .msapp DataSources/Power Fx)
  const canvasByUnique = new Map();
  const canvasSources = files.filter((f) => /(^|\/)customizations\.xml$/i.test(f.relPath));
  for (const cf of canvasSources) {
    const xml = fileContents.get(cf.relPath);
    const canvasBlocks = extractAllTags(xml, 'CanvasApp');
    for (const cb of canvasBlocks) {
      const nameTag = extractFirstTag(cb.text, 'Name');
      const dispTag = extractFirstTag(cb.text, 'DisplayName');
      const uniqueName = nameTag ? nameTag.text.trim() : '';
      if (!uniqueName) continue;
      const caId = `canvas_app:${slugify(uniqueName)}`;
      const rec = makeReceipt(cf.relPath, xml, cb.index, 'declared');
      canvasByUnique.set(uniqueName.toLowerCase(), caId);
      addNode({
        id: caId,
        urn: `dataverse:canvas_app/${slugify(uniqueName)}`,
        type: 'canvas_app',
        name: uniqueName,
        displayName: `${(dispTag && dispTag.text) || uniqueName} (Canvas)`,
        layer: 'client_ui',
        metadata: { uniqueName, file: cf.relPath, connectors: [], dataSources: [] },
        receipts: [rec],
      });
    }
  }

  // Index Cloud Flows by trailing Dataverse Workflow GUID for Child-Flow & Canvas-App flow edges
  const flowIdByGuid = new Map();
  for (const n of nodes.values()) {
    if (n.type !== 'cloud_flow') continue;
    const gm = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.json)?$/i.exec(n.metadata?.file || n.name || '');
    if (gm) flowIdByGuid.set(gm[1].toLowerCase(), n.id);
  }
  for (const cfCall of pendingChildFlows) {
    const targetId = flowIdByGuid.get(cfCall.targetGuid);
    if (targetId && targetId !== cfCall.fromFlowId) {
      addEdge(cfCall.fromFlowId, targetId, 'invokes_child_flow', cfCall.receipt, 'child flow');
    }
  }

  // 13c. Parse nested .msapp!References/DataSources.json & .msapp!Src/*.fx.yaml
  const msappDsFiles = files.filter((f) => /\.msapp!references\/datasources\.json$/i.test(f.relPath));
  for (const dsf of msappDsFiles) {
    const raw = fileContents.get(dsf.relPath);
    if (!raw) continue;
    const parentAppPath = dsf.relPath.split('!')[0];
    const baseMsapp = getBaseName(parentAppPath, '.msapp').replace(/_DocumentUri$/i, '');
    let caId = canvasByUnique.get(baseMsapp.toLowerCase());
    if (!caId) {
      // Match CanvasApp uniqueName prefix if DocumentUri has suffix
      for (const [uname, id] of canvasByUnique.entries()) {
        if (baseMsapp.toLowerCase().startsWith(uname) || uname.startsWith(baseMsapp.toLowerCase())) {
          caId = id;
          break;
        }
      }
    }
    if (!caId) {
      caId = `canvas_app:${slugify(baseMsapp)}`;
      addNode({
        id: caId,
        urn: `dataverse:canvas_app/${slugify(baseMsapp)}`,
        type: 'canvas_app',
        name: baseMsapp,
        displayName: `${baseMsapp} (Canvas)`,
        layer: 'client_ui',
        metadata: { uniqueName: baseMsapp, file: parentAppPath, connectors: [], dataSources: [] },
        receipts: [makeReceipt(dsf.relPath, raw, 0, 'declared')],
      });
      canvasByUnique.set(baseMsapp.toLowerCase(), caId);
    }

    const caNode = nodes.get(caId);
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.DataSources) ? parsed.DataSources : [];
      const seenTables = new Set();
      const connectors = new Set(caNode?.metadata?.connectors || []);
      const dataSources = new Set(caNode?.metadata?.dataSources || []);

      for (const ds of list) {
        if (ds?.Type === 'NativeCDSDataSourceInfo' && ds.LogicalName) {
          const tbl = String(ds.LogicalName).toLowerCase();
          dataSources.add(tbl);
          if (knownTables.has(tbl) && !seenTables.has(tbl)) {
            seenTables.add(tbl);
            const idx = Math.max(0, raw.indexOf(`"${ds.LogicalName}"`));
            addEdge(caId, `table:${tbl}`, 'uses_table', makeReceipt(dsf.relPath, raw, idx, 'declared'), 'Canvas App DataSource');
          }
        } else if (ds?.Type === 'ServiceInfo') {
          if (ds.Name) connectors.add(ds.Name);
          if (ds.WorkflowEntityId) {
            const wfId = flowIdByGuid.get(String(ds.WorkflowEntityId).toLowerCase());
            if (wfId) {
              const idx = Math.max(0, raw.indexOf(ds.WorkflowEntityId));
              addEdge(caId, wfId, 'invokes_flow', makeReceipt(dsf.relPath, raw, idx, 'declared'), 'Canvas App Flow');
            }
          }
        }
      }
      if (caNode) {
        caNode.metadata.connectors = [...connectors].sort();
        caNode.metadata.dataSources = [...dataSources].sort();
      }
    } catch {
      // Ignore malformed inner DataSources.json
    }
  }

  // 13d. Parse nested .msapp!Src/*.fx.yaml & .msapp!Controls/*.json Power Fx formulas
  const fxFiles = files.filter((f) => /\.msapp!src\/[^/]+\.fx\.yaml$/i.test(f.relPath));
  for (const fxf of fxFiles) {
    const fx = fileContents.get(fxf.relPath);
    if (!fx) continue;
    const parentAppPath = fxf.relPath.split('!')[0];
    const baseMsapp = getBaseName(parentAppPath, '.msapp').replace(/_DocumentUri$/i, '');
    const caId = canvasByUnique.get(baseMsapp.toLowerCase()) || `canvas_app:${slugify(baseMsapp)}`;
    rawSources.push({ relPath: fxf.relPath, kind: 'power_fx', componentId: caId, content: fx });
    const caNode = nodes.get(caId);
    const appTables = caNode?.metadata?.dataSources || [];
    for (const tbl of appTables) {
      const fields = knownFieldsByTable.get(tbl);
      if (!fields) continue;
      for (const col of fields) {
        if (col.length < 4) continue;
        const re = new RegExp(`\\b${col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        const m = re.exec(fx);
        if (m) {
          addEdge(caId, `field:${tbl}.${col}`, 'uses_field', makeReceipt(fxf.relPath, fx, m.index, 'static_ref'), 'Power Fx formula');
        }
      }
    }
  }

  // 13e. Parse embedded Microsoft .msapp!Controls/*.json InvariantScript Power Fx formulas
  const msappCtrlFiles = files.filter((f) => /\.msapp!controls\/\d+\.json$/i.test(f.relPath));
  for (const cf of msappCtrlFiles) {
    const raw = fileContents.get(cf.relPath);
    if (!raw || !raw.includes('InvariantScript')) continue;
    const parentAppPath = cf.relPath.split('!')[0];
    const baseMsapp = getBaseName(parentAppPath, '.msapp').replace(/_DocumentUri$/i, '');
    let caId = canvasByUnique.get(baseMsapp.toLowerCase());
    if (!caId) {
      for (const [uname, id] of canvasByUnique.entries()) {
        if (baseMsapp.toLowerCase().startsWith(uname) || uname.startsWith(baseMsapp.toLowerCase())) {
          caId = id;
          break;
        }
      }
    }
    const scriptChunks = [];
    const invRe = /"InvariantScript"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let im;
    while ((im = invRe.exec(raw)) !== null) {
      const s = im[1];
      if (!s || s.length < 8) continue;
      try {
        scriptChunks.push(JSON.parse(`"${s}"`));
      } catch {
        scriptChunks.push(s.replace(/\\n/g, '\n').replace(/\\"/g, '"'));
      }
    }
    if (scriptChunks.length > 0) {
      rawSources.push({
        relPath: cf.relPath,
        kind: 'power_fx',
        componentId: caId || `canvas_app:${slugify(baseMsapp)}`,
        content: scriptChunks.join('\n'),
      });
    }
  }

  // 16. Parse Active Unmanaged Layer Overrides (Other/ActiveLayers.json from fetch-live or XrmToolBox)
  const activeLayerOverrides = [];
  const activeLayerFile = files.find((f) => /(^|\/)activelayers\.json$/i.test(f.relPath));
  if (activeLayerFile) {
    const raw = fileContents.get(activeLayerFile.relPath);
    try {
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.value) ? parsed.value : [];
      for (const item of items) {
        const compName = String(item.msdyn_name || item.componentName || item.name || '').trim();
        const compType = String(item.msdyn_solutioncomponentname || item.componentType || 'Component').trim();
        const compId = String(item.msdyn_componentid || item.componentId || '').trim();
        if (!compName) continue;
        const idx = Math.max(0, raw.indexOf(compName));
        const matchedNode = [...nodes.values()].find(
          (n) =>
            n.name.toLowerCase() === compName.toLowerCase() ||
            n.id.toLowerCase().endsWith(`:${compName.toLowerCase()}`)
        );
        activeLayerOverrides.push({
          componentId: matchedNode ? matchedNode.id : `active_layer:${slugify(compName)}`,
          componentName: compName,
          componentType: compType,
          dataverseComponentId: compId || null,
          receipt: makeReceipt(activeLayerFile.relPath, raw, idx, 'declared'),
        });
      }
    } catch {
      // Ignore malformed ActiveLayers.json
    }
  }

  // 17. Track compiled Plugin Assemblies (*.dll) & load binary audit findings (XrmToolBox or zip-reader)
  const compiledAssemblies = files
    .filter((f) => f.ext === '.dll')
    .map((f) => f.relPath)
    .sort();

  const compiledDllFindings = [];
  const dllScanFiles = files.filter(
    (f) => /(^|\/)compileddllfindings\.json$/i.test(f.relPath) || /\.dll\.dllscan\.json$/i.test(f.relPath)
  );
  for (const dsf of dllScanFiles) {
    const raw = fileContents.get(dsf.relPath);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.findings) ? parsed.findings : [];
      for (const item of list) {
        if (!item?.ruleId) continue;
        const asmPath = item.assembly || dsf.relPath.replace(/\.dllscan\.json$/i, '');
        compiledDllFindings.push({
          ...item,
          assembly: asmPath,
          receipt: {
            file: asmPath,
            line: 1,
            excerpt: item.excerpt || `Compiled binary audit (${asmPath})`,
            evidenceType: 'static_ref',
          },
        });
      }
    } catch {
      // Ignore malformed DLL scan JSON
    }
  }

  // 14. Parse Power Pages Web Templates (*.liquid / WebTemplates/*.html)
  const portalFiles = files.filter(
    (f) => f.ext === '.liquid' || (/(webtemplates|powerpagecomponents)/i.test(f.relPath) && f.ext === '.html')
  );
  for (const pf of portalFiles) {
    const content = fileContents.get(pf.relPath);
    rawSources.push({ relPath: pf.relPath, kind: 'power_page', content });
    const fileName = getBaseName(pf.relPath);
    const pageId = `power_page:${slugify(fileName)}`;
    const pageReceipt = makeReceipt(pf.relPath, content, 0, 'declared');

    addNode({
      id: pageId,
      urn: `dataverse:power_page/${slugify(fileName)}`,
      type: 'power_page',
      name: fileName,
      displayName: `Power Page: ${fileName}`,
      layer: 'client_ui',
      metadata: { file: pf.relPath },
      receipts: [pageReceipt],
    });

    // Extract FetchXML <entity name="..."> and <attribute name="...">
    const entityBlocks = extractAllTags(content, 'entity');
    for (const eb of entityBlocks) {
      const entName = (extractAttr(eb.attrs, 'name') || '').toLowerCase();
      if (!entName || !knownTables.has(entName)) continue;
      addEdge(pageId, `table:${entName}`, 'queries_table', makeReceipt(pf.relPath, content, eb.index, 'static_ref'), 'Liquid FetchXML');

      const attrTags = extractSelfClosingTags(eb.text, 'attribute');
      for (const at of attrTags) {
        const fn = (extractAttr(at.attrs, 'name') || '').toLowerCase();
        if (fn && knownFieldsByTable.get(entName)?.has(fn)) {
          addEdge(pageId, `field:${entName}.${fn}`, 'reads_field', makeReceipt(pf.relPath, content, eb.index + at.index, 'static_ref'), 'FetchXML column');
        }
      }
    }
  }

  // 15. Parse Dataverse Service Endpoints / Webhooks (ServiceEndpoints/*.xml)
  const endpointFiles = files.filter((f) => /serviceendpoints\/.*\.xml$/i.test(f.relPath));
  for (const epf of endpointFiles) {
    const xml = fileContents.get(epf.relPath);
    rawSources.push({ relPath: epf.relPath, kind: 'service_endpoint', content: xml });
    const rootOpen = /<ServiceEndpoint\b([^>]*)>/i.exec(xml);
    if (!rootOpen) continue;
    const epName = extractAttr(rootOpen[1], 'Name') || getBaseName(epf.relPath, '.xml');
    const urlTag = extractFirstTag(xml, 'Url');
    const epId = `service_endpoint:${slugify(epName)}`;
    const epReceipt = makeReceipt(epf.relPath, xml, rootOpen.index, 'declared');

    addNode({
      id: epId,
      urn: `dataverse:service_endpoint/${slugify(epName)}`,
      type: 'service_endpoint',
      name: epName,
      displayName: epName,
      layer: 'config',
      metadata: { url: urlTag ? urlTag.text : '', file: epf.relPath },
      receipts: [epReceipt],
    });
  }

  return {
    solutionMeta,
    nodes,
    edges,
    pluginStepMeta,
    ribbonOrphans,
    customApiIssues,
    flowLoopCandidates,
    globalDeletePrivileges,
    prefixMismatches,
    businessRuleConflicts,
    missingConnectionRefs,
    classicWorkflows,
    disabledAutomations,
    activeLayerOverrides,
    compiledAssemblies,
    compiledDllFindings,
    rawSources,
    fileCount: files.length,
  };
}
