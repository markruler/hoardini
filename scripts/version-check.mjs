import { readFileSync } from 'node:fs';

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const manifest = readJson('manifest.json');
const packageJson = readJson('package.json');
const packageLock = readJson('package-lock.json');
const versions = {
  'manifest.json': manifest.version,
  'package.json': packageJson.version,
  'package-lock.json': packageLock.version,
  'package-lock.json root package': packageLock.packages?.['']?.version
};
const semanticVersion = /^\d+\.\d+\.\d+$/;

for (const [source, version] of Object.entries(versions)) {
  if (!semanticVersion.test(version || '')) throw new Error(`${source} has an invalid semantic version: ${version}`);
}

if (new Set(Object.values(versions)).size !== 1) {
  throw new Error(`Version mismatch: ${Object.entries(versions).map(([source, version]) => `${source}=${version}`).join(', ')}`);
}

console.log(`Version check passed: ${manifest.version}`);
