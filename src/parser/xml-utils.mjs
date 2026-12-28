/**
 * Zero-dependency XML & source-location utilities that preserve exact
 * file + 1-indexed line receipts for every extracted Dataverse artifact.
 */

export function normalizeRelPath(relPath) {
  return String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function lineAtOffset(content, offset) {
  if (!content || offset <= 0) return 1;
  let line = 1;
  const limit = Math.min(offset, content.length);
  for (let i = 0; i < limit; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

export function excerptAtLine(content, lineNumber, maxLen = 140) {
  const lines = content.split(/\r?\n/);
  const raw = (lines[lineNumber - 1] ?? '').trim();
  if (raw.length <= maxLen) return raw;
  return raw.slice(0, maxLen - 1).trimEnd() + '…';
}

export function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractFirstTag(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = re.exec(xml);
  if (!m) return null;
  return {
    attrs: m[1] || '',
    text: decodeXmlEntities(m[2].trim()),
    index: m.index,
    raw: m[0],
  };
}

export function extractAllTags(xml, tagName, { caseSensitive = false } = {}) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, caseSensitive ? 'g' : 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push({
      attrs: m[1] || '',
      text: m[2],
      index: m.index,
      raw: m[0],
    });
  }
  return results;
}

export function extractSelfClosingTags(xml, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*?)\\/>`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    results.push({
      attrs: m[1] || '',
      index: m.index,
      raw: m[0],
    });
  }
  return results;
}

export function extractAttr(attrsText, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = re.exec(attrsText || '');
  return m ? decodeXmlEntities(m[1]) : null;
}

export function slugify(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function makeReceipt(file, content, offset, evidenceType = 'declared') {
  const line = lineAtOffset(content, offset);
  return {
    file: normalizeRelPath(file),
    line,
    excerpt: excerptAtLine(content, line),
    evidenceType,
  };
}
