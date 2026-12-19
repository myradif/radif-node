import { existsSync, readFileSync } from 'node:fs';

const kitFolder = [new URL('../../conformance/', import.meta.url), new URL('../../../conformance/', import.meta.url)]
  .find((folder) => existsSync(folder));

/** Reads one file of the shared conformance kit, in `conformance/` inside the package or beside it. */
export function loadConformance(name) {
  if (!kitFolder) throw new Error('no conformance/ folder in the package or beside it');
  return JSON.parse(readFileSync(new URL(`${name}.json`, kitFolder), 'utf8'));
}
