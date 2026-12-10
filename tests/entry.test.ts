import { spawnSync } from 'node:child_process';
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

  it('matches when the module URL is itself a symlink', () => {
    const link = join(dir, 'link.ts');
    symlinkSync(file, link);
    expect(isEntryPoint({ url: pathToFileURL(link).href }, link)).toBe(true);
  });

  it('is false, and does not throw, when the script is not a file', () => {
    expect(isEntryPoint({ url }, join(dir, 'missing'))).toBe(false);
    expect(isEntryPoint({ url }, '')).toBe(false);
  });
});

describe('the commands', () => {
  it('run when launched', () => {
    const launch = (command: string, args: string[]) =>
      spawnSync(process.execPath, [join(import.meta.dirname, '..', 'cli', command), ...args], {
        input: 'not json',
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: tmpdir() },
      });
    expect(launch('hook.ts', []).stderr).toContain('stop check skipped: input is not JSON');
    const judge = launch('judge.ts', ['check']);
    expect(judge.status).toBe(2);
    expect(judge.stdout).toContain('"status":"not-run"');
  });
});
