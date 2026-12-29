#!/usr/bin/env node
/**
 * Builds the self-contained static Firebase Hosting / CDN bundle in `dist/`.
 * Zero external dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSolutionAtlas, writeSolutionAtlas } from '../src/parser/build-graph.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WEB_DIR = path.join(ROOT, 'web');
const SAMPLE_DIR = path.join(ROOT, 'sample-solution');
const DIST_DIR = path.join(ROOT, 'dist');
const DIST_DATA = path.join(DIST_DIR, 'data');
const DIST_LIB = path.join(DIST_DIR, 'lib');
const PARSER_DIR = path.join(ROOT, 'src', 'parser');

const SITE_URL = (process.env.ATLAS_SITE_URL || 'https://dataverse-solution-atlas.web.app').replace(/\/+$/, '');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ASSET_VER = encodeURIComponent(PKG.version || '1.1.0');

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(DIST_DATA, { recursive: true });
fs.mkdirSync(DIST_LIB, { recursive: true });

// 1. Copy web static assets (auto-versioning CSS/JS/ESM imports for clean browser cache busting)
for (const entry of fs.readdirSync(WEB_DIR, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const srcPath = path.join(WEB_DIR, entry.name);
  const dstPath = path.join(DIST_DIR, entry.name);
  if (entry.name === 'index.html') {
    let html = fs.readFileSync(srcPath, 'utf8');
    html = html.replace(/(href|src)="(\.\/(?:styles\.css|app\.js))(?:\?v=[^"]*)?"/g, `$1="$2?v=${ASSET_VER}"`);
    fs.writeFileSync(dstPath, html, 'utf8');
  } else if (entry.name === 'app.js') {
    let js = fs.readFileSync(srcPath, 'utf8');
    js = js.replace(/from\s+['"](\.\/lib\/[^'"]+\.mjs)(?:\?v=[^'"]*)?['"]/g, `from '$1?v=${ASSET_VER}'`);
    fs.writeFileSync(dstPath, js, 'utf8');
  } else {
    fs.copyFileSync(srcPath, dstPath);
  }
}

// 1b. Copy pure runtime-agnostic parser/ZIP/diff ES modules for 100% client-side browser parsing
const BROWSER_MODULES = [
  'xml-utils.mjs',
  'parse-solution-core.mjs',
  'risk-auditor.mjs',
  'architecture-advisor.mjs',
  'build-graph-core.mjs',
  'diff-atlas.mjs',
  'zip-reader.mjs',
  'report-export.mjs',
  'fix-recipes.mjs',
  'html-report.mjs',
  'merge-atlases.mjs',
];
for (const mod of BROWSER_MODULES) {
  let code = fs.readFileSync(path.join(PARSER_DIR, mod), 'utf8');
  code = code.replace(/from\s+['"](\.\/[^'"]+\.mjs)(?:\?v=[^'"]*)?['"]/g, `from '$1?v=${ASSET_VER}'`);
  fs.writeFileSync(path.join(DIST_LIB, mod), code, 'utf8');
}

// 2. Build deterministic SHA-256 sample atlas + companion service atlas for Multi-Solution Portfolio demo
const { manifest } = writeSolutionAtlas(SAMPLE_DIR, path.join(ROOT, 'data'));
fs.copyFileSync(path.join(ROOT, 'data', 'atlas.json'), path.join(DIST_DATA, 'atlas.json'));
fs.copyFileSync(path.join(ROOT, 'data', 'manifest.json'), path.join(DIST_DATA, 'manifest.json'));
const companionDir = path.join(ROOT, 'sample-solution-service');
if (fs.existsSync(companionDir)) {
  const companionAtlas = buildSolutionAtlas(companionDir);
  const companionJson = JSON.stringify(companionAtlas, null, 2) + '\n';
  fs.writeFileSync(path.join(ROOT, 'data', 'companion-atlas.json'), companionJson, 'utf8');
  fs.writeFileSync(path.join(DIST_DATA, 'companion-atlas.json'), companionJson, 'utf8');
}

// 3. Emit robots.txt and sitemap.xml
fs.writeFileSync(
  path.join(DIST_DIR, 'robots.txt'),
  `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`,
  'utf8'
);

fs.writeFileSync(
  path.join(DIST_DIR, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${SITE_URL}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`,
  'utf8'
);

console.log(`Built static hosting bundle in ${DIST_DIR}`);
console.log(`  Atlas SHA-256 : ${manifest.atlas.sha256}`);
console.log(`  Site URL      : ${SITE_URL}/`);
