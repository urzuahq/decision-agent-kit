import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function version(path: string): unknown {
  const manifest = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')) as {
    version?: unknown;
  };
  return manifest.version;
}

describe('release version', () => {
  it('is the same in package.json and both plugin manifests', () => {
    const versions = {
      'package.json': version('package.json'),
      '.claude-plugin/plugin.json': version('.claude-plugin/plugin.json'),
      '.codex-plugin/plugin.json': version('.codex-plugin/plugin.json'),
    };
    expect(versions['package.json']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(new Set(Object.values(versions)), JSON.stringify(versions)).toHaveProperty('size', 1);
  });
});
