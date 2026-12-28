/**
 * Node.js filesystem wrapper for building & writing SHA-256-verified Atlas files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseSolutionDirectory } from './parse-solution.mjs';
import { parseSolutionFiles } from './parse-solution-core.mjs';
import { assembleAtlasFromParsed, computeBlastRadius } from './build-graph-core.mjs';
import { applyPolicyConfig } from './policy-engine.mjs';
import { extractZipTextFiles } from './zip-reader.mjs';

export { computeBlastRadius };

export function buildSolutionAtlas(sourceDir, policyConfig = null) {
  const parsed = parseSolutionDirectory(sourceDir);
  const atlas = assembleAtlasFromParsed(parsed);
  if (policyConfig) {
    return applyPolicyConfig(atlas, parsed.rawSources, policyConfig);
  }
  return atlas;
}

export async function buildSolutionAtlasFromPath(sourcePath, policyConfig = null) {
  const absPath = path.resolve(sourcePath);
  const stat = fs.statSync(absPath);
  if (stat.isFile() && absPath.toLowerCase().endsWith('.zip')) {
    const buf = fs.readFileSync(absPath);
    const fileMap = await extractZipTextFiles(buf);
    const fallbackName = path.basename(absPath, path.extname(absPath));
    const parsed = parseSolutionFiles(fileMap, fallbackName);
    const atlas = assembleAtlasFromParsed(parsed);
    return policyConfig ? applyPolicyConfig(atlas, parsed.rawSources, policyConfig) : atlas;
  }
  return buildSolutionAtlas(absPath, policyConfig);
}

export function writeAtlasObject(atlas, outDir) {
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const atlasJson = JSON.stringify(atlas, null, 2) + '\n';
  const atlasSha256 = crypto.createHash('sha256').update(atlasJson).digest('hex');
  const atlasPath = path.join(absOut, 'atlas.json');
  fs.writeFileSync(atlasPath, atlasJson, 'utf8');

  const manifest = {
    schemaVersion: 5,
    solutionUniqueName: atlas.solution.uniqueName,
    solutionVersion: atlas.solution.version,
    atlas: {
      file: 'atlas.json',
      bytes: Buffer.byteLength(atlasJson, 'utf8'),
      sha256: atlasSha256,
    },
    stats: atlas.stats,
  };
  const manifestPath = path.join(absOut, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { atlas, manifest, atlasPath, manifestPath };
}

export function writeSolutionAtlas(sourceDir, outDir, policyConfig = null) {
  const atlas = buildSolutionAtlas(sourceDir, policyConfig);
  return writeAtlasObject(atlas, outDir);
}

export async function writeSolutionAtlasFromPath(sourcePath, outDir, policyConfig = null) {
  const atlas = await buildSolutionAtlasFromPath(sourcePath, policyConfig);
  return writeAtlasObject(atlas, outDir);
}
