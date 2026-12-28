/**
 * Zero-dependency XML & source-location utilities that preserve exact
 * file + 1-indexed line receipts for every extracted Dataverse artifact.
 * Uses cached binary-search line-offset tables (O(log L)) so 30,000-line
 * Microsoft customizations.xml files parse in milliseconds.
 */

const LINE_INDEX_CACHE = new Map();
const MAX_CACHE_ENTRIES = 64;

function getLineStarts(content) {
  let starts = LINE_INDEX_CACHE.get(content);
  if (starts) return starts;
  starts = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  if (LINE_INDEX_CACHE.size >= MAX_CACHE_ENTRIES) {
    const firstKey = LINE_INDEX_CACHE.keys().next().value;
    LINE_INDEX_CACHE.delete(firstKey);
  }
  LINE_INDEX_CACHE.set(content, starts);
  return starts;
}

export function normalizeRelPath(relPath) {
  return String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function stripBom(text) {
  const s = String(text ?? '');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function lineAtOffset(content, offset) {
  if (!content || offset <= 0) return 1;
  const starts = getLineStarts(content);
  const clamped = Math.min(offset, content.length);
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= clamped) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

export function excerptAtLine(content, lineNumber, maxLen = 140) {
  if (!content) return '';
  const starts = getLineStarts(content);
  const idx = Math.max(0, Math.min(lineNumber - 1, starts.length - 1));
  const start = starts[idx];
  const end = idx + 1 < starts.length ? starts[idx + 1] - 1 : content.length;
  const raw = content.slice(start, end).replace(/\r$/, '').trim();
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
