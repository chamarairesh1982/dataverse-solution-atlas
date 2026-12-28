/**
 * Zero-dependency Read-Only Dataverse Web API v9.2 Metadata Connector.
 * Fetches live solution metadata using a Bearer token (`DATAVERSE_TOKEN` or Azure CLI)
 * and synthesizes an unpacked-solution virtual file map fed directly into
 * `buildSolutionAtlasFromFiles` — reusing all 17 component parsers and 19+ ALM rules.
 */
import { execFileSync } from 'node:child_process';
import { buildSolutionAtlasFromFiles } from '../parser/build-graph-core.mjs';

function xmlEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function resolveBearerToken({ envUrl, token, useAzCli = false } = {}) {
  if (token) return token;
  if (process.env.DATAVERSE_TOKEN) return process.env.DATAVERSE_TOKEN;
  if (useAzCli) {
    const cleanUrl = String(envUrl || '').replace(/\/+$/, '');
    const out = execFileSync(
      process.platform === 'win32' ? 'az.cmd' : 'az',
      ['account', 'get-access-token', '--resource', cleanUrl, '--query', 'accessToken', '-o', 'tsv'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    ).trim();
    if (out) return out;
  }
  throw new Error(
    'Missing Dataverse Bearer token. Set DATAVERSE_TOKEN env var or pass --use-az-cli after running "az login".'
  );
}

async function odataGet(baseUrl, pathAndQuery, token, fetchImpl = fetch) {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/data/v9.2/${pathAndQuery.replace(/^\/+/, '')}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
  });
  if (!res.ok) {
    throw new Error(`Dataverse Web API GET ${pathAndQuery} failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function fetchLiveDataverseSolution({
  envUrl,
  solutionName,
  token,
  useAzCli = false,
  fetchImpl = fetch,
}) {
  if (!envUrl) throw new Error('Missing --env <https://yourorg.crm4.dynamics.com>');
  if (!solutionName) throw new Error('Missing --solution <UniqueName>');

  const bearer = resolveBearerToken({ envUrl, token, useAzCli });

  // 1. Solution header
  const safeSol = solutionName.replace(/'/g, "''");
  const solResp = await odataGet(
    envUrl,
    `solutions?$filter=uniquename eq '${encodeURIComponent(safeSol)}'&$select=solutionid,uniquename,friendlyname,version,ismanaged,description&$expand=publisherid($select=uniquename,customizationprefix)`,
    bearer,
    fetchImpl
  );
  const sol = solResp.value?.[0];
  if (!sol) {
    throw new Error(`Solution "${solutionName}" not found in ${envUrl}.`);
  }

  // 2. Parallel read-only metadata queries (including msdyn_componentlayers for Active unmanaged overrides)
  const [entitiesResp, stepsResp, flowsResp, webResResp, customApisResp, envVarsResp, connRefsResp, activeLayersResp] =
    await Promise.all([
      odataGet(
        envUrl,
        'EntityDefinitions?$select=LogicalName,DisplayName&$expand=Attributes($select=LogicalName,AttributeType,DisplayName)',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'sdkmessageprocessingsteps?$select=name,stage,mode,filteringattributes,description&$expand=sdkmessageid($select=name),plugintypeid($select=typename),sdkmessagefilterid($select=primaryobjecttypecode)',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'workflows?$select=name,category,statecode,clientdata,xaml',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'webresourceset?$select=name,displayname,webresourcetype,content',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'customapis?$select=uniquename,displayname,boundentitylogicalname&$expand=PluginTypeId($select=typename)',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'environmentvariabledefinitions?$select=schemaname,displayname,defaultvalue',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      odataGet(
        envUrl,
        'connectionreferences?$select=connectionreferencelogicalname,connectionreferencedisplayname,connectorid',
        bearer,
        fetchImpl
      ).catch(() => ({ value: [] })),
      sol.ismanaged
        ? odataGet(
            envUrl,
            "msdyn_componentlayers?$filter=msdyn_solutionname eq 'Active'&$select=msdyn_name,msdyn_solutioncomponentname,msdyn_componentid,msdyn_order",
            bearer,
            fetchImpl
          ).catch(() => ({ value: [] }))
        : Promise.resolve({ value: [] }),
    ]);

  const fileMap = new Map();

  // Synthesize Other/Solution.xml
  fileMap.set(
    'Other/Solution.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<ImportExportXml>
  <SolutionManifest>
    <UniqueName>${xmlEsc(sol.uniquename)}</UniqueName>
    <LocalizedNames><LocalizedName description="${xmlEsc(sol.friendlyname || sol.uniquename)}" languagecode="1033" /></LocalizedNames>
    <Descriptions><Description description="${xmlEsc(sol.description || '')}" languagecode="1033" /></Descriptions>
    <Version>${xmlEsc(sol.version || '1.0.0.0')}</Version>
    <Managed>${sol.ismanaged ? '1' : '0'}</Managed>
    <Publisher>
      <UniqueName>${xmlEsc(sol.publisherid?.uniquename || '')}</UniqueName>
      <CustomizationPrefix>${xmlEsc(sol.publisherid?.customizationprefix || '')}</CustomizationPrefix>
    </Publisher>
  </SolutionManifest>
</ImportExportXml>`
  );

  // Synthesize Entities/*/Entity.xml
  for (const ent of entitiesResp.value || []) {
    const ln = String(ent.LogicalName || '').toLowerCase();
    if (!ln) continue;
    const disp = ent.DisplayName?.UserLocalizedLabel?.Label || ln;
    const attrsXml = (ent.Attributes || [])
      .map((a) => {
        const aln = String(a.LogicalName || '').toLowerCase();
        const adisp = a.DisplayName?.UserLocalizedLabel?.Label || aln;
        const atype = String(a.AttributeType || 'unknown').toLowerCase();
        return `        <attribute PhysicalName="${xmlEsc(aln)}"><Type>${xmlEsc(atype)}</Type><LogicalName>${xmlEsc(aln)}</LogicalName><DisplayNames><displayname description="${xmlEsc(adisp)}" languagecode="1033" /></DisplayNames></attribute>`;
      })
      .join('\n');
    fileMap.set(
      `Entities/${ln}/Entity.xml`,
      `<Entity><Name LocalizedName="${xmlEsc(disp)}">${xmlEsc(ln)}</Name><EntityInfo><entity Name="${xmlEsc(ln)}"><attributes>\n${attrsXml}\n</attributes></entity></EntityInfo></Entity>`
    );
  }

  // Synthesize SdkMessageProcessingSteps/*.xml
  for (const [i, st] of (stepsResp.value || []).entries()) {
    const pluginType = st.plugintypeid?.typename || st.name || `PluginStep${i}`;
    const msg = st.sdkmessageid?.name || 'Update';
    const ent = st.sdkmessagefilterid?.primaryobjecttypecode || 'none';
    fileMap.set(
      `SdkMessageProcessingSteps/Step_${i + 1}.xml`,
      `<SdkMessageProcessingStep Name="${xmlEsc(st.name || pluginType)}">
  <PluginTypeName>${xmlEsc(pluginType)}</PluginTypeName>
  <PrimaryEntity>${xmlEsc(ent)}</PrimaryEntity>
  <SdkMessageName>${xmlEsc(msg)}</SdkMessageName>
  <Stage>${xmlEsc(st.stage ?? 40)}</Stage>
  <Mode>${xmlEsc(st.mode ?? 0)}</Mode>
  <FilteringAttributes>${xmlEsc(st.filteringattributes || '')}</FilteringAttributes>
  <Description>${xmlEsc(st.description || '')}</Description>
</SdkMessageProcessingStep>`
    );
  }

  // Synthesize Workflows/*.json and *.xaml
  for (const [i, wf] of (flowsResp.value || []).entries()) {
    const safeName = String(wf.name || `Workflow_${i + 1}`).replace(/[^a-zA-Z0-9_-]+/g, '_');
    if (wf.clientdata) {
      const wrapped = wf.clientdata.trim().startsWith('{')
        ? JSON.stringify({
            name: safeName,
            properties: {
              displayName: wf.name || safeName,
              state: wf.statecode === 1 ? 'Activated' : 'Draft',
              ...(JSON.parse(wf.clientdata).properties || { definition: JSON.parse(wf.clientdata) }),
            },
          })
        : wf.clientdata;
      fileMap.set(`Workflows/${safeName}.json`, wrapped);
    } else if (wf.xaml) {
      fileMap.set(`Workflows/${safeName}.xaml`, wf.xaml);
    }
  }

  // Synthesize WebResources/*.js (webresourcetype 3 = JScript)
  for (const wr of webResResp.value || []) {
    if (!wr.name || !wr.content) continue;
    const isJs = wr.webresourcetype === 3 || /\.js$/i.test(wr.name);
    if (!isJs) continue;
    const decoded = Buffer.from(String(wr.content), 'base64').toString('utf8');
    const fname = wr.name.endsWith('.js') ? wr.name : `${wr.name}.js`;
    fileMap.set(`WebResources/${fname}`, decoded);
  }

  // Synthesize customapis/*/customapi.xml
  for (const ca of customApisResp.value || []) {
    if (!ca.uniquename) continue;
    fileMap.set(
      `customapis/${ca.uniquename}/customapi.xml`,
      `<customapi uniquename="${xmlEsc(ca.uniquename)}"><displayname default="${xmlEsc(ca.displayname || ca.uniquename)}" /><boundentitylogicalname>${xmlEsc(ca.boundentitylogicalname || '')}</boundentitylogicalname><plugintypeid><plugintypename>${xmlEsc(ca.PluginTypeId?.typename || '')}</plugintypename></plugintypeid></customapi>`
    );
  }

  // Synthesize environmentvariabledefinitions
  for (const ev of envVarsResp.value || []) {
    if (!ev.schemaname) continue;
    fileMap.set(
      `environmentvariabledefinitions/${ev.schemaname}/environmentvariabledefinition.xml`,
      `<environmentvariabledefinition schemaname="${xmlEsc(ev.schemaname)}"><displayname default="${xmlEsc(ev.displayname || ev.schemaname)}" /><defaultvalue>${xmlEsc(ev.defaultvalue || '')}</defaultvalue></environmentvariabledefinition>`
    );
  }

  // Synthesize connectionreferences
  for (const cr of connRefsResp.value || []) {
    if (!cr.connectionreferencelogicalname) continue;
    fileMap.set(
      `connectionreferences/${cr.connectionreferencelogicalname}/connectionreference.xml`,
      `<connectionreference connectionreferencelogicalname="${xmlEsc(cr.connectionreferencelogicalname)}"><connectionreferencedisplayname>${xmlEsc(cr.connectionreferencedisplayname || cr.connectionreferencelogicalname)}</connectionreferencedisplayname><connectorid>${xmlEsc(cr.connectorid || '')}</connectorid></connectionreference>`
    );
  }

  // Synthesize Other/ActiveLayers.json when unmanaged Active layers override a Managed solution
  if (Array.isArray(activeLayersResp?.value) && activeLayersResp.value.length > 0) {
    fileMap.set('Other/ActiveLayers.json', JSON.stringify({ value: activeLayersResp.value }, null, 2));
  }

  const atlas = buildSolutionAtlasFromFiles(fileMap, sol.uniquename);
  atlas.liveSource = {
    envUrl: envUrl.replace(/\/+$/, ''),
    fetchedAt: new Date().toISOString(),
    mode: 'dataverse-web-api-v9.2-readonly',
  };
  return atlas;
}
