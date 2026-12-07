import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_NAME, SERVER_VERSION } from '../src/version.js';

const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

/** Keeps the three places that carry the version and registry name in sync before a release. */
describe('release metadata', () => {
  const pkg = read('package.json');
  const server = read('server.json');

  it('uses one version everywhere', () => {
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
  });

  it('matches the npm package and MCP Registry names', () => {
    expect(SERVER_NAME).toBe(pkg.name);
    expect(server.packages[0].identifier).toBe(pkg.name);
    expect(server.name).toBe(pkg.mcpName);
    expect(server.description.length).toBeLessThanOrEqual(100);
  });
});
