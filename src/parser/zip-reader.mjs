/**
 * Zero-dependency browser & Node ZIP extractor using the standard Web Streams
 * `DecompressionStream('deflate-raw')` API (supports Stored=0 & Deflate=8 entries).
 * Parses Power Platform Solution `.zip` archives 100% client-side in memory.
 */

const TEXT_EXTS = new Set(['.xml', '.xaml', '.json', '.cs', '.js', '.ts', '.liquid', '.html', '.yaml', '.yml']);

const MSAPP_INNER_KEEP_RE =
  /(?:^|[\\/])(?:references[\\/]datasources\.json|properties\.json|controls[\\/]\d+\.json|src[\\/][^\\/]+\.fx\.yaml)$/i;

/**
 * Pure binary PE/.NET metadata & UTF-16LE user-string (#US) static scanner for
 * compiled PluginAssemblies/*.dll inside Managed solutions (never executes code).
 */
export function scanCompiledDllBytes(bytes, relPath) {
  const findings = [];
  if (!bytes || bytes.length < 64) return findings;

  // 1. Scan ASCII metadata strings (#Strings / TypeRef / MemberRef tables)
  const latin1 = new TextDecoder('latin1').decode(bytes);
  if (/\b(?:HttpClient|WebClient|HttpWebRequest)\b/.test(latin1)) {
    findings.push({
      ruleId: 'SYNC_HTTP_IN_PLUGIN',
      severity: 'critical',
      category: 'performance',
      assembly: relPath,
      title: `Compiled plugin assembly "${relPath}" references System.Net HTTP client`,
      summary: `Static binary metadata inspection of compiled assembly "${relPath}" detected an external HTTP client reference (HttpClient/WebClient/HttpWebRequest) without C# source.`,
      remediation: 'Offload outbound HTTP calls from synchronous plugins to Azure Service Bus, Dataverse Webhook, or an asynchronous Power Automate flow.',
      excerpt: 'IL/Metadata TypeRef: HttpClient / WebClient',
    });
  }
  if (/\bColumnSet\b/.test(latin1) && /\bset_AllColumns\b/.test(latin1)) {
    findings.push({
      ruleId: 'COLUMNSET_ALL_COLUMNS',
      severity: 'high',
      category: 'performance',
      assembly: relPath,
      title: `Compiled plugin assembly "${relPath}" sets ColumnSet.AllColumns`,
      summary: `Static binary metadata inspection of compiled assembly "${relPath}" detected ColumnSet.set_AllColumns (equivalent to new ColumnSet(true)).`,
      remediation: 'Replace new ColumnSet(true) with an explicit list of required Dataverse logical column names.',
      excerpt: 'IL/Metadata MemberRef: ColumnSet::set_AllColumns',
    });
  }

  // 2. Scan UTF-16LE user string (#US) heap for hardcoded Dynamics URLs
  const utf16 = new TextDecoder('utf-16le').decode(bytes);
  const urlRe = /https?:\/\/[a-z0-9-]+\.crm\d*\.dynamics\.com[^\x00-\x1f"'<>\s]{0,120}/gi;
  const seenUrls = new Set();
  let um;
  while ((um = urlRe.exec(utf16)) !== null) {
    const u = um[0];
    if (seenUrls.has(u.toLowerCase())) continue;
    seenUrls.add(u.toLowerCase());
    findings.push({
      ruleId: 'HARDCODED_ENVIRONMENT_URL',
      severity: 'critical',
      category: 'alm',
      assembly: relPath,
      title: `Hardcoded Dynamics 365 environment URL inside compiled DLL (${relPath})`,
      summary: `UTF-16LE user string heap of compiled plugin "${relPath}" embeds "${u}". Deploying across Dev → Test → Prod will route traffic to the wrong environment.`,
      remediation: 'Read the target URL from a Dataverse Environment Variable or Plugin Unsecure/Secure Configuration.',
      excerpt: u,
    });
  }

  return findings;
}

async function extractMsappInnerFiles(msappBytes, parentZipPath, result, decoder) {
  try {
    const view = new DataView(msappBytes.buffer, msappBytes.byteOffset, msappBytes.byteLength);
    let eocdOffset = -1;
    const minOffset = Math.max(0, msappBytes.length - 65557);
    for (let i = msappBytes.length - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) return;

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    let pos = cdOffset;

    for (let i = 0; i < totalEntries; i++) {
      if (pos + 46 > msappBytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
      const method = view.getUint16(pos + 10, true);
      const compressedSize = view.getUint32(pos + 20, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localHeaderOffset = view.getUint32(pos + 42, true);

      const innerRaw = decoder.decode(msappBytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;
      if (!MSAPP_INNER_KEEP_RE.test(innerRaw)) continue;

      if (localHeaderOffset + 30 > msappBytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const slice = msappBytes.subarray(dataStart, dataStart + compressedSize);

      let unpacked;
      if (method === 0) unpacked = slice;
      else if (method === 8) unpacked = await inflateRaw(slice);
      else continue;

      const cleanInner = innerRaw.replace(/\\/g, '/').replace(/^\/+/, '');
      result.set(`${parentZipPath}!${cleanInner}`, decoder.decode(unpacked));
    }
  } catch {
    // Tolerate malformed or encrypted inner .msapp gracefully
  }
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const chunks = [];
  const reader = ds.readable.getReader();
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function extractZipTextFiles(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (EOCD signature 0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory header not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const result = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue;
    const dotIdx = rawName.lastIndexOf('.');
    const ext = dotIdx >= 0 ? rawName.slice(dotIdx).toLowerCase() : '';

    if (!TEXT_EXTS.has(ext) && ext !== '.msapp' && ext !== '.dll') {
      result.set(rawName, '');
      continue;
    }

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = bytes.subarray(dataStart, dataStart + compressedSize);

    let unpacked;
    if (method === 0) {
      unpacked = slice;
    } else if (method === 8) {
      unpacked = await inflateRaw(slice);
    } else {
      continue;
    }

    if (ext === '.msapp') {
      result.set(rawName, '');
      await extractMsappInnerFiles(unpacked, rawName, result, decoder);
    } else if (ext === '.dll') {
      result.set(rawName, '');
      const dllFindings = scanCompiledDllBytes(unpacked, rawName);
      if (dllFindings.length > 0) {
        result.set(`${rawName}.dllscan.json`, JSON.stringify({ findings: dllFindings }, null, 2));
      }
    } else {
      result.set(rawName, decoder.decode(unpacked));
    }
  }

  return result;
}
