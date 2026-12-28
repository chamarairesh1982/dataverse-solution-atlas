#!/usr/bin/env node
/**
 * Syncs the built zero-dependency static Web Explorer (`dist/`) into:
 *   - integrations/xrmtoolbox/wwwroot/     (embedded offline inside WebView2)
 *   - integrations/vscode-extension/media/ (embedded offline inside VS Code Webview)
 *
 * Ensures XrmToolBox, VS Code, and Firebase Hosting always run the exact same UI & parser.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');

const TARGETS = [
  path.join(ROOT, 'integrations', 'xrmtoolbox', 'wwwroot'),
  path.join(ROOT, 'integrations', 'vscode-extension', 'media'),
];

function copyDir(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

if (!fs.existsSync(DIST_DIR)) {
  console.error('dist/ not found. Run `node scripts/build-web.mjs` first.');
  process.exit(1);
}

for (const target of TARGETS) {
  copyDir(DIST_DIR, target);
  console.log(`Synced dist/ -> ${path.relative(ROOT, target)}`);
}
