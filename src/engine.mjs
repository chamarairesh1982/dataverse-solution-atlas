/**
 * Node.js loader wrapper for Dataverse Solution Atlas engine.
 * Delegates query logic to pure runtime-agnostic `src/engine-core.mjs`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createAtlasEngineFromData } from './engine-core.mjs';

export function loadAtlasFile(atlasPath) {
  const abs = path.resolve(atlasPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Atlas JSON not found at ${abs}. Run "node src/cli.mjs build" first.`);
  }
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

export function createAtlasEngine(atlasOrPath) {
  const atlas = typeof atlasOrPath === 'string' ? loadAtlasFile(atlasOrPath) : atlasOrPath;
  return createAtlasEngineFromData(atlas);
}
