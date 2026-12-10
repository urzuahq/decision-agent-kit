import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isEntryPoint } from '../cli/entry.ts';

describe('isEntryPoint', () => {
  let dir: string;
  let file: string;
  let url: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'entry-')));
    file = join(dir, 'tool.ts');
    writeFileSync(file, '');
    url = pathToFileURL(file).href;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses import.meta.main where Node has it', () => {
    expect(isEntryPoint({ main: true, url }, '/elsewhere.ts')).toBe(true);
    expect(isEntryPoint({ main: false, url }, file)).toBe(false);
  });

  it('compares the script that was run where Node has no import.meta.main', () => {
    const other = join(dir, 'other.ts');
    writeFileSync(other, '');
    const link = join(dir, 'link.ts');
    symlinkSync(file, link);
    expect(isEntryPoint({ url }, file)).toBe(true);
    expect(isEntryPoint({ url }, link)).toBe(true);
    expect(isEntryPoint({ url }, other)).toBe(false);
  });
});
