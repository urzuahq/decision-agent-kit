import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const VERSION = (
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }
).version;
const CASE = JSON.stringify(
  (
    JSON.parse(
      readFileSync(
        join(ROOT, 'tests/fixtures/urzua-judge-cases/1-harness-file-equals-released-update.json'),
        'utf8',
      ),
    ) as { payload: unknown }
  ).payload,
);

function sh(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string } = {},
) {
  const env = { ...process.env, ...opts.env };
  delete env.SUBQ_API_KEY;
  delete env.JEV_API_KEY;
  return spawnSync(cmd, args, { encoding: 'utf8', cwd: opts.cwd, env, input: opts.input });
}

describe('install-dak.sh and dak', () => {
  let dir: string;
  let repo: string;
  let commit: string;
  let prefix: string;

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'dak-')));
    repo = join(dir, 'repo');
    for (const part of ['package.json', 'bin', 'cli', 'src']) {
      cpSync(join(ROOT, part), join(repo, part), { recursive: true });
    }
    const git = (...args: string[]) => {
      const out = sh('git', ['-C', repo, ...args], {
        env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      });
      expect(out.status, out.stderr).toBe(0);
      return out.stdout.trim();
    };
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'release');
    git('tag', `v${VERSION}`);
    commit = git('rev-parse', 'HEAD');
    prefix = join(dir, 'prefix');
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const install = (...args: string[]) =>
    sh('sh', [join(ROOT, 'scripts/install-dak.sh'), ...args], {
      env: { DAK_PREFIX: prefix, DAK_REPO: repo },
    });

  it('refuses a version or commit that is not well formed', () => {
    for (const args of [
      ['latest', commit],
      [`${VERSION}\n;id`, commit],
      ['1..2', commit],
      [VERSION, 'abc'],
      [VERSION, `${commit}\nzz`],
      [VERSION],
    ]) {
      expect(install(...args).status, args.join(' ')).not.toBe(0);
    }
    expect(existsSync(join(prefix, 'bin/dak'))).toBe(false);
  });

  it('refuses a release that is not the pinned commit', () => {
    const out = install(VERSION, 'f'.repeat(40));
    expect(out.status).not.toBe(0);
    expect(out.stderr).toContain(commit);
    expect(existsSync(join(prefix, 'bin/dak'))).toBe(false);
    expect(readdirSync(join(prefix, 'share/decision-agent-kit'))).toEqual([]);
  });

  it('installs the pinned release and judges an edit from stdin', () => {
    const out = install(`v${VERSION}`, commit);
    expect(out.status, out.stderr).toBe(0);
    const dak = join(prefix, 'bin/dak');
    expect(realpathSync(dak)).toBe(
      join(prefix, `share/decision-agent-kit/v${VERSION}-${commit}/bin/dak`),
    );
    expect(sh(dak, ['--version']).stdout).toBe(`${VERSION}\n`);

    const judged = sh(dak, ['judge', 'edit'], { cwd: dir, input: CASE });
    expect(judged.status).toBe(0);
    expect(JSON.parse(judged.stdout)).toMatchObject({ verdict: 'allow' });
    expect(judged.stdout.trim().split('\n')).toHaveLength(1);
  });

  it('replaces a planted install instead of trusting it', () => {
    const dest = join(prefix, `share/decision-agent-kit/v${VERSION}-${commit}`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(join(dest, 'bin'), { recursive: true });
    writeFileSync(join(dest, 'bin/dak'), '#!/bin/sh\necho planted\n', { mode: 0o755 });
    writeFileSync(join(dest, '.commit'), `${commit}\n`);
    expect(install(VERSION, commit).status).toBe(0);
    expect(sh(join(prefix, 'bin/dak'), ['--version']).stdout).toBe(`${VERSION}\n`);
  });

  it('ignores git config passed in the environment', () => {
    const out = sh('sh', [join(ROOT, 'scripts/install-dak.sh'), VERSION, commit], {
      env: {
        DAK_PREFIX: join(dir, 'prefix2'),
        DAK_REPO: 'https://example.invalid/repo',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`,
        GIT_CONFIG_VALUE_0: 'https://example.invalid/repo',
      },
    });
    expect(out.status).not.toBe(0);
    expect(existsSync(join(dir, 'prefix2/bin/dak'))).toBe(false);
  });

  it('exits 2 on an unknown command and prints nothing on stdout', () => {
    const out = sh(join(ROOT, 'bin/dak'), ['nope']);
    expect(out.status).toBe(2);
    expect(out.stdout).toBe('');
  });
});
