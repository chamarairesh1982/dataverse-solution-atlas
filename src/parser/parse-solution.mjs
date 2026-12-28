/**
 * Node.js directory walker wrapper around pure `parseSolutionFiles`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeRelPath } from './xml-utils.mjs';
import { parseSolutionFiles } from './parse-solution-core.mjs';

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', '.vs', '.wrangler']);

function walkFiles(rootDir, currentDir = rootDir, out = new Map()) {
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
      const ext = path.extname(entry.name).toLowerCase();
      if (['.xml', '.xaml', '.json', '.cs', '.js', '.ts', '.liquid', '.html', '.yaml', '.yml'].includes(ext)) {
        out.set(relPath, fs.readFileSync(fullPath, 'utf8'));
      } else {
        out.set(relPath, '');
      }
    }
  }
  return out;
}

export function parseSolutionDirectory(sourceDir) {
  const absRoot = path.resolve(sourceDir);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`Solution directory not found: ${absRoot}`);
  }
  const fileMap = walkFiles(absRoot);
  return parseSolutionFiles(fileMap, path.basename(absRoot));
}
