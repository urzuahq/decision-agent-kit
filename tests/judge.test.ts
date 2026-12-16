import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as nodeSleep } from 'node:timers/promises';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TIMEOUT_MS, nodeGit, run, type Deps } from '../cli/judge.ts';
import type { Fetch } from '../src/decision/client.ts';
import { PROVIDERS } from '../src/decision/providers.ts';
import { FILE_DIFF_CHARS, MAX_FILES, TOTAL_DIFF_CHARS } from '../src/features/judge/change.ts';
import {
  JUDGE_QUESTION,
  PROMPT_VERSION,
  type Report as BareReport,
} from '../src/features/judge/judge.ts';

type Report = Omit<BareReport, 'verdict'> & {
  verdict: NonNullable<BareReport['verdict']>;
  id: string | null;
  summary: { thresholds: unknown[] } & Record<string, unknown>;
};

const KEY = 'test-key-DO-NOT-LEAK-123';

type Sent = {
  url: string;
  authorization: string;
  body: {
    model: string;
    state: Record<string, unknown>;
    questions: Record<string, { type: string }>;
  };
};

let dir: string;
let repo: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  }).trim();
}

function commit(files: Record<string, string>, message: string): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dak-judge-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function answering(
  score: number | ((state: Record<string, unknown>) => number),
  sent: Sent[] = [],
): Fetch {
  return async (url, init) => {
    const body = JSON.parse(init.body) as Sent['body'];
    sent.push({ url, authorization: init.headers.authorization ?? '', body });
    const value = typeof score === 'number' ? score : score(body.state);
    const answers = Object.fromEntries(
      Object.keys(body.questions).map((name) => [
        name,
        {
          type: 'choice',
          choice: value >= 0.5 ? 'needs_person' : 'safe',
          probabilities: { safe: 1 - value, needs_person: value },
        },
      ]),
    );
    return {
      status: 200,
      ok: true,
      text: JSON.stringify({ answers, usage: { input_tokens: 11 } }),
    };
  };
}

function deps(overrides: Partial<Deps> = {}): Deps {
  return {
    env: { SUBQ_API_KEY: KEY },
    cwd: repo,
    version: '9.9.9',
    fetch: answering(0.1),
    sleep: (ms) => (ms === TIMEOUT_MS ? new Promise(() => {}) : Promise.resolve()),
    now: () => new Date('2026-12-10T00:00:00Z'),
    git: nodeGit,
    runCommand: async () => ({ exitCode: 1, stdout: '' }),
    readFile: () => '',
    ...overrides,
  };
}

function twoCommits(): { base: string; head: string } {
  const base = commit({ 'src/a.ts': 'export const a = 1;\n' }, 'base');
  const head = commit({ 'src/a.ts': 'export const a = 2;\n', 'docs/n.md': 'note\n' }, 'head');
  return { base, head };
}

async function judge(
  args: string[],
  d: Deps,
): Promise<{ report: Report; exitCode: number; stdout: string }> {
  const out = await run(args, d);
  return {
    report: JSON.parse(out.stdout) as Report,
    exitCode: out.exitCode,
    stdout: out.stdout,
  };
}

describe('judge', () => {
  it('passes a change whose needs-a-person probability is under the threshold', async () => {
    const { base, head } = twoCommits();
    const sent: Sent[] = [];
    const { report, exitCode } = await judge(
      ['--base', base, '--head', head],
      deps({ fetch: answering(0.1, sent) }),
    );
    expect(exitCode).toBe(0);
    expect(report).toMatchObject({
      schema_version: 1,
      tool: { name: 'judge', version: '9.9.9' },
      name: 'judge',
      system: 1,
      status: 'pass',
      blocking: false,
      commit: head,
      base,
      tree: git(repo, 'rev-parse', `${head}^{tree}`),
      verdict: {
        score: 0.1,
        threshold: 0.5,
        pass: true,
        provider: 'subq',
        model: PROVIDERS.subq.model,
        prompt_version: PROMPT_VERSION,
        tree: git(repo, 'rev-parse', `${head}^{tree}`),
        task: null,
        class: null,
        receipt: null,
      },
      findings: [],
      examined: { files: 2, added: 2, removed: 1, redactions: 0 },
    });
    expect(report.verdict.pin).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: PROVIDERS.subq.url,
      authorization: `Bearer ${KEY}`,
      body: { model: PROVIDERS.subq.model },
    });
    expect(sent[0]?.body.questions).toEqual({ merge_without_person: JUDGE_QUESTION });
    expect(JSON.stringify(sent[0]?.body.state)).toContain('src/a.ts');
  });

  it('holds a change at or above the threshold', async () => {
    const { base, head } = twoCommits();
    const { report, exitCode } = await judge(
      ['--base', base, '--head', head, '--class', 'guarded'],
      deps({ fetch: answering(0.8) }),
    );
    expect(exitCode).toBe(1);
    expect(report).toMatchObject({
      status: 'fail',
      blocking: true,
      verdict: { score: 0.8, threshold: 0.5, pass: false, class: 'guarded' },
      findings: [{ rule: 'judge/needs-person', severity: 'error', check: 'judge' }],
    });
  });

  it('holds a score equal to the threshold and honours --threshold', async () => {
    const { base, head } = twoCommits();
    const equal = await judge(
      ['--base', base, '--head', head, '--threshold', '0.4'],
      deps({ fetch: answering(0.4) }),
    );
    expect(equal.report.verdict.pass).toBe(false);
    const higher = await judge(
      ['--base', base, '--head', head, '--threshold=0.9'],
      deps({ fetch: answering(0.8) }),
    );
    expect(higher.report).toMatchObject({ status: 'pass', verdict: { threshold: 0.9 } });
  });

  it('pins the verdict to tree, model, prompt version and policy', async () => {
    const { base, head } = twoCommits();
    const pinFor = async (args: string[], d = deps()): Promise<string> =>
      (await judge(['--base', base, '--head', head, ...args], d)).report.verdict.pin as string;
    const first = await pinFor([]);
    expect(await pinFor([])).toBe(first);
    expect(await pinFor(['--threshold', '0.6'])).not.toBe(first);
    expect(await pinFor(['--class', 'core'])).not.toBe(first);
    expect(await pinFor(['--provider', 'jev'], deps({ env: { JEV_API_KEY: KEY } }))).not.toBe(
      first,
    );
    const later = commit({ 'src/a.ts': 'export const a = 3;\n' }, 'later');
    const moved = (await judge(['--base', base, '--head', later], deps())).report.verdict.pin;
    expect(moved).not.toBe(first);
    const rebased = (await judge(['--base', head, '--head', later], deps())).report.verdict.pin;
    expect(rebased).not.toBe(moved);
  });

  it('asks Jev on its own endpoint with its own key variable', async () => {
    const { base, head } = twoCommits();
    const sent: Sent[] = [];
    const { report } = await judge(
      ['--base', base, '--head', head, '--provider', 'jev'],
      deps({ env: { JEV_API_KEY: 'jev-key-1' }, fetch: answering(0.1, sent) }),
    );
    expect(report.verdict).toMatchObject({ provider: 'jev', model: PROVIDERS.jev.model });
    expect(sent[0]).toMatchObject({ url: PROVIDERS.jev.url, authorization: 'Bearer jev-key-1' });
  });

  it('reports not-run, never a pass, when there is no key', async () => {
    const { base, head } = twoCommits();
    const sent: Sent[] = [];
    const { report, exitCode } = await judge(
      ['--base', base, '--head', head],
      deps({ env: {}, fetch: answering(0.1, sent) }),
    );
    expect(exitCode).toBe(2);
    expect(report).toMatchObject({
      status: 'not-run',
      blocking: false,
      error_kinds: ['environment'],
    });
    expect(report.error).toContain('SUBQ_API_KEY');
    expect(report).not.toHaveProperty('verdict');
    expect(sent).toHaveLength(0);
  });

  it('reports not-run when the provider errors, without echoing the key', async () => {
    const { base, head } = twoCommits();
    const failing: Fetch = async () => ({
      status: 500,
      ok: false,
      text: JSON.stringify({ detail: { type: 'upstream', message: `boom ${KEY}` } }),
    });
    const { report, exitCode, stdout } = await judge(
      ['--base', base, '--head', head],
      deps({ fetch: failing }),
    );
    expect(exitCode).toBe(2);
    expect(report).toMatchObject({ status: 'not-run', error_kinds: ['environment'] });
    expect(report.error).toContain('500');
    expect(report).not.toHaveProperty('verdict');
    expect(stdout).not.toContain(KEY);
  });

  it('reports not-run when the provider answers without a probability', async () => {
    const { base, head } = twoCommits();
    const empty: Fetch = async (_url, init) => {
      const { questions } = JSON.parse(init.body) as { questions: Record<string, unknown> };
      const answers = Object.fromEntries(
        Object.keys(questions).map((name) => [name, { type: 'choice', choice: 'safe' }]),
      );
      return { status: 200, ok: true, text: JSON.stringify({ answers }) };
    };
    const { report, exitCode } = await judge(
      ['--base', base, '--head', head],
      deps({ fetch: empty }),
    );
    expect(exitCode).toBe(2);
    expect(report).toMatchObject({ status: 'not-run' });
    expect(report).not.toHaveProperty('verdict');
  });

  it('reports not-run when the provider does not answer in time', async () => {
    const { base, head } = twoCommits();
    const hanging: Fetch = () => new Promise(() => {});
    const started = Date.now();
    const { report, exitCode } = await judge(
      ['--base', base, '--head', head],
      deps({
        fetch: hanging,
        sleep: (ms, signal) => nodeSleep(ms, undefined, { signal }),
        timeoutMs: 20,
      }),
    );
    expect(exitCode).toBe(2);
    expect(report).toMatchObject({ status: 'not-run', error: 'timed out after 20 ms' });
    expect(report).not.toHaveProperty('verdict');
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS);
  });

  it('aborts the timer once the provider has answered', async () => {
    const { base, head } = twoCommits();
    const signals: (AbortSignal | undefined)[] = [];
    const { exitCode } = await judge(
      ['--base', base, '--head', head],
      deps({
        sleep: (ms, signal) => {
          if (ms !== TIMEOUT_MS) return Promise.resolve();
          signals.push(signal);
          return nodeSleep(ms, undefined, { signal });
        },
      }),
    );
    expect(exitCode).toBe(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('redacts secret-looking text from the diff before it is sent', async () => {
    const base = commit({ 'src/a.ts': 'export const a = 1;\n' }, 'base');
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const assigned = 'hunter2hunter2hunter2';
    const head = commit(
      {
        'src/a.ts': `export const a = 1;\nconst t = "${token}";\nconst SERVICE_PASSWORD = "${assigned}";\n`,
      },
      'head',
    );
    const sent: Sent[] = [];
    const { report } = await judge(
      ['--base', base, '--head', head],
      deps({ fetch: answering(0.1, sent) }),
    );
    const body = JSON.stringify(sent[0]?.body);
    expect(body).not.toContain(token);
    expect(body).not.toContain(assigned);
    expect(body).toContain('[redacted:github-token]');
    expect(body).toContain('[redacted:secret-assignment]');
    expect(report.examined.redactions).toBe(2);
  });

  it('redacts a secret in a path and one that crosses the per-file cut', async () => {
    const base = commit({ 'README.md': 'x\n' }, 'base');
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const head = commit(
      {
        [`keys/${token}.txt`]: 'a\n',
        'src/long.ts': `${'// filler\n'.repeat(150)}const t = "${token}";\n${'// tail\n'.repeat(200)}`,
      },
      'head',
    );
    const sent: Sent[] = [];
    await judge(['--base', base, '--head', head], deps({ fetch: answering(0.1, sent) }));
    const body = JSON.stringify(sent[0]?.body);
    expect(body).not.toContain(token.slice(0, 16));
    expect(body).toContain('[redacted:github-token]');
  });

  it('caps the diff it sends, per file and in total', async () => {
    const base = commit({ 'README.md': 'x\n' }, 'base');
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++)
      files[`pkg/f${String(i).padStart(2, '0')}.txt`] = `${'line of text\n'.repeat(1000)}`;
    const head = commit(files, 'head');
    const sent: Sent[] = [];
    const { report } = await judge(
      ['--base', base, '--head', head],
      deps({ fetch: answering(0.1, sent) }),
    );
    const state = sent[0]?.body.state as {
      diff: string;
      diff_sections_omitted: number;
      totals: { files: number; added: number };
    };
    expect(state.diff.length).toBeLessThanOrEqual(TOTAL_DIFF_CHARS);
    expect(state.diff.length).toBeLessThan(40 * FILE_DIFF_CHARS);
    expect(state.diff_sections_omitted).toBeGreaterThan(0);
    expect(state.totals).toMatchObject({ files: 40, added: 40_000 });
    expect(report.examined).toMatchObject({
      files: 40,
      added: 40_000,
      diff_sections_omitted: state.diff_sections_omitted,
    });
    expect(report.examined.diff_chars_sent).toBe(state.diff.length);
  });

  it('caps the list of paths it sends', async () => {
    const base = commit({ 'README.md': 'x\n' }, 'base');
    const files: Record<string, string> = {};
    for (let i = 0; i < MAX_FILES + 5; i++) files[`many/f${i}.txt`] = 'a\n';
    const head = commit(files, 'head');
    const sent: Sent[] = [];
    await judge(['--base', base, '--head', head], deps({ fetch: answering(0.1, sent) }));
    const state = sent[0]?.body.state as {
      files: unknown[];
      files_omitted: number;
      totals: { files: number };
    };
    expect(state.files).toHaveLength(MAX_FILES);
    expect(state.files_omitted).toBe(5);
    expect(state.totals.files).toBe(MAX_FILES + 5);
  });

  it('is not-run for a revision git cannot resolve and for an empty change', async () => {
    const { base, head } = twoCommits();
    const missing = await judge(['--base', 'nope', '--head', head], deps());
    expect(missing).toMatchObject({
      exitCode: 2,
      report: { status: 'not-run', error_kinds: ['environment'] },
    });
    const empty = await judge(['--base', head, '--head', head], deps());
    expect(empty).toMatchObject({
      exitCode: 2,
      report: { status: 'not-run', error_kinds: ['usage'] },
    });
    void base;
  });

  it('refuses bad arguments with not-run and a usage line', async () => {
    const { base, head } = twoCommits();
    for (const args of [
      [],
      ['check'],
      ['--head', head],
      ['check', 'check', '--base', base],
      ['--base', base, '--head', head, '--provider', 'sage'],
      ['--base', base, '--head', head, '--threshold', '1.5'],
      ['--base', base, '--head', head, '--threshold', ''],
      ['--base', base, '--head', head, '--class', 'two words'],
      ['--base', '--evil', '--head', head],
      ['--base', base, '--head', head, '--nope', 'x'],
    ]) {
      const { report, exitCode } = await judge(args, deps());
      expect(exitCode, args.join(' ')).toBe(2);
      expect(report, args.join(' ')).toMatchObject({ status: 'not-run', error_kinds: ['usage'] });
    }
  });
});

describe('judge --replay', () => {
  function history(): string[] {
    const c0 = commit({ 'README.md': 'x\n' }, 'c0');
    const c1 = commit({ 'low.txt': 'a\n' }, 'c1');
    const c2 = commit({ 'mid.txt': 'a\n' }, 'c2');
    const c3 = commit({ 'high.txt': 'a\n' }, 'c3');
    return [c0, c1, c2, c3];
  }

  const byFile = (state: Record<string, unknown>): number => {
    const text = JSON.stringify(state);
    return text.includes('high.txt') ? 0.8 : text.includes('mid.txt') ? 0.4 : 0.2;
  };

  function lines(file: unknown[]): string {
    return `${file.map((line) => JSON.stringify(line)).join('\n')}\n\n`;
  }

  it('writes a report per item and counts at 0.3, 0.5 and 0.7', async () => {
    const [c0, c1, c2, c3] = history() as [string, string, string, string];
    const file = lines([
      { id: 'low', repo: 'repo', base: c0, head: c1, needs_person: true },
      { id: 'mid', repo: 'repo', base: c1, head: c2, needs_person: true },
      { id: 'high', repo: 'repo', base: c2, head: c3, needs_person: false },
      { id: 'bad', repo: 'repo', base: 'nope', head: c3 },
      { id: 'elsewhere', base: c0, head: c1 },
    ]);
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ cwd: dir, readFile: () => file, fetch: answering(byFile) }),
    );
    const rows = out.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Report);
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 5).map((row) => [row.id, row.status])).toEqual([
      ['low', 'pass'],
      ['mid', 'pass'],
      ['high', 'fail'],
      ['bad', 'not-run'],
      ['elsewhere', 'not-run'],
    ]);
    expect(rows[1]?.verdict.score).toBe(0.4);
    expect(rows[5]?.summary).toMatchObject({
      provider: 'subq',
      model: PROVIDERS.subq.model,
      prompt_version: PROMPT_VERSION,
      items: 5,
      ran: 3,
      not_run: 2,
      labelled_needs_person: 2,
      labelled_safe: 1,
    });
    expect(out.exitCode).toBe(2);
  });

  it('counts let-through, held, missed and wrongly held at each threshold', async () => {
    const [c0, c1, c2, c3] = history() as [string, string, string, string];
    const file = lines([
      { id: 'low', base: c0, head: c1, needs_person: true },
      { id: 'mid', base: c1, head: c2, needs_person: true },
      { id: 'high', base: c2, head: c3, needs_person: false },
    ]);
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ readFile: () => file, fetch: answering(byFile) }),
    );
    expect(out.exitCode).toBe(0);
    const summary = JSON.parse(out.stdout.trim().split('\n').at(-1) as string).summary;
    expect(summary.thresholds).toEqual([
      { threshold: 0.3, let_through: 1, held: 2, missed: 1, wrongly_held: 1 },
      { threshold: 0.5, let_through: 2, held: 1, missed: 2, wrongly_held: 1 },
      { threshold: 0.7, let_through: 2, held: 1, missed: 2, wrongly_held: 1 },
    ]);
  });

  it('leaves missed and wrongly held null when nothing is labelled', async () => {
    const [c0, c1] = history() as [string, string];
    const file = lines([{ id: 'only', base: c0, head: c1 }]);
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ readFile: () => file, fetch: answering(0.2) }),
    );
    const summary = JSON.parse(out.stdout.trim().split('\n').at(-1) as string).summary;
    expect(summary.thresholds[0]).toEqual({
      threshold: 0.3,
      let_through: 1,
      held: 0,
      missed: null,
      wrongly_held: null,
    });
  });

  it('reports every item not-run when there is no key, and asks nothing', async () => {
    const [c0, c1, c2] = history() as [string, string, string];
    const file = lines([
      { id: 'a', base: c0, head: c1 },
      { id: 'b', base: c1, head: c2 },
    ]);
    const sent: Sent[] = [];
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ env: {}, readFile: () => file, fetch: answering(0.1, sent) }),
    );
    const rows = out.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Report);
    expect(rows.slice(0, 2).map((row) => row.status)).toEqual(['not-run', 'not-run']);
    expect(rows[2]?.summary).toMatchObject({ items: 2, ran: 0, not_run: 2 });
    expect(out.exitCode).toBe(2);
    expect(sent).toHaveLength(0);
  });

  it('turns an unreadable line into a not-run line', async () => {
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ readFile: () => 'not json\n{"id":"x"}\n' }),
    );
    const rows = out.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Report);
    expect(rows.slice(0, 2).map((row) => [row.id, row.status])).toEqual([
      [null, 'not-run'],
      [null, 'not-run'],
    ]);
  });

  it.each([
    ['is empty', ''],
    ['holds only blank lines', '\n  \n\n'],
  ])('is not-run when the file %s', async (_name, text) => {
    const out = await run(['--replay', 'items.jsonl'], deps({ readFile: () => text }));
    expect(out.exitCode).toBe(2);
    expect(out.stdout.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(out.stdout)).toMatchObject({
      status: 'not-run',
      error_kinds: ['usage'],
      error: expect.stringContaining('items.jsonl has no line to judge'),
    });
  });

  it('is not-run when no line is usable', async () => {
    const out = await run(
      ['--replay', 'items.jsonl'],
      deps({ readFile: () => 'not json\n{"id":1}\n[]\n' }),
    );
    expect(out.exitCode).toBe(2);
    const rows = out.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Report);
    expect(rows.slice(0, 3).map((row) => row.status)).toEqual(['not-run', 'not-run', 'not-run']);
  });

  it('is not-run when the file cannot be read', async () => {
    const out = await run(
      ['--replay', 'gone.jsonl'],
      deps({
        readFile: () => {
          throw new Error('ENOENT');
        },
      }),
    );
    expect(out.exitCode).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({
      status: 'not-run',
      error_kinds: ['environment'],
    });
  });
});

describe('judge score', () => {
  it('prints the score garita reads and exits 0 for a pass and for a hold', async () => {
    const { base, head } = twoCommits();
    for (const [probability, decision] of [
      [0.1, 'pass'],
      [0.9, 'hold'],
    ] as const) {
      const out = await run(['score', '--base', base], deps({ fetch: answering(probability) }));
      expect(out.exitCode).toBe(0);
      expect(JSON.parse(out.stdout)).toMatchObject({
        score: probability,
        decision,
        threshold: 0.5,
        provider: 'subq',
        model: expect.any(String),
        latency_ms: expect.any(Number),
        prompt_version: expect.any(String),
        base,
        commit: head,
        tree: expect.any(String),
        pin: expect.stringMatching(/^sha256:/),
      });
    }
  });

  it('exits 2 with no score when the provider errors', async () => {
    const { base } = twoCommits();
    const failing: Fetch = async () => ({ status: 500, ok: false, text: '{}' });
    const out = await run(['score', '--base', base], deps({ fetch: failing }));
    expect(out.exitCode).toBe(2);
    const printed = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(printed).toMatchObject({ status: 'not-run' });
    expect(printed).not.toHaveProperty('score');
  });

  it('exits 2 with a not-run report and no score when it cannot score', async () => {
    const { base } = twoCommits();
    const out = await run(['score', '--base', base], deps({ env: {} }));
    expect(out.exitCode).toBe(2);
    const printed = JSON.parse(out.stdout) as Record<string, unknown>;
    expect(printed).toMatchObject({ status: 'not-run' });
    expect(printed).not.toHaveProperty('score');
  });

  it('refuses --replay', async () => {
    const out = await run(['score', '--replay', 'changes.jsonl'], deps());
    expect(out.exitCode).toBe(2);
    expect(JSON.parse(out.stdout)).toMatchObject({ error_kinds: ['usage'] });
  });
});

describe('judge describe', () => {
  const noWorld = (overrides: Partial<Deps> = {}): Deps =>
    deps({
      env: {},
      cwd: join(dir, 'missing'),
      fetch: () => Promise.reject(new Error('describe must not call the network')),
      git: () => Promise.reject(new Error('describe must not run git')),
      readFile: () => {
        throw new Error('describe must not read a file');
      },
      ...overrides,
    });

  it('prints one JSON object and exits 0 with no key, repository or network', async () => {
    const out = await run(['describe'], noWorld());
    expect(out.exitCode).toBe(0);
    expect(out.stdout.endsWith('\n')).toBe(true);
    expect(out.stdout.trim().split('\n')).toHaveLength(1);
    const described = JSON.parse(out.stdout) as Record<string, unknown> & {
      env: { name: string; means: string }[];
      commands: Record<string, unknown>[];
    };
    expect(described).toMatchObject({
      name: 'judge',
      version: '9.9.9',
      contract_version: '1.1',
      system: 1,
      args: [],
      config: [],
      log: null,
    });
    expect(described.env.map((entry) => entry.name)).toEqual([
      'SUBQ_API_KEY',
      'JEV_API_KEY',
      'DECISION_AGENT_KIT_PROVIDER',
      'DECISION_AGENT_KIT_KEY_COMMAND',
    ]);
    expect(described.env.every((entry) => entry.means.length > 0)).toBe(true);
    const [command] = described.commands as [
      {
        name: string;
        profile: string;
        scopes: string[];
        args: { name: string; kind: string }[];
        exit_codes: { code: number }[];
      },
    ];
    expect(described.commands.map((c) => c.name)).toEqual(['check', 'score', 'edit']);
    const scoreArgs = (described.commands[1] as { args: { name: string }[] }).args;
    expect(scoreArgs.find((a) => a.name === '--base')).toMatchObject({ required: true });
    expect(scoreArgs.map((a) => a.name)).not.toContain('--replay');
    expect(command).toMatchObject({ name: 'check', profile: 'gate', scopes: ['base-ref'] });
    expect(command.args.filter((a) => a.kind === 'option').map((a) => a.name)).toEqual([
      '--base',
      '--head',
      '--provider',
      '--threshold',
      '--class',
      '--replay',
    ]);
    expect(command.exit_codes.map((entry) => entry.code)).toEqual([0, 1, 2]);
  });

  it('describes one gate command that runs as `<name> --base <rev>`, the way garita calls it', async () => {
    const { base, head } = twoCommits();
    const described = JSON.parse((await run(['describe'], noWorld())).stdout) as {
      name: string;
      commands: { name: string; profile: string }[];
    };
    const gates = described.commands.filter((command) => command.profile === 'gate');
    expect(gates).toHaveLength(1);
    const { report, exitCode } = await judge(
      [...(gates[0]?.name ?? '').split(' '), '--base', base],
      deps(),
    );
    expect(exitCode).toBe(0);
    expect(report).toMatchObject({
      tool: { name: described.name },
      status: 'pass',
      blocking: false,
      commit: head,
    });
  });

  it('prints the same description each time', async () => {
    expect((await run(['describe'], noWorld())).stdout).toBe(
      (await run(['describe'], noWorld({ env: { SUBQ_API_KEY: KEY } }))).stdout,
    );
  });

  it.each([['extra'], ['--base', 'main'], ['--help']])(
    'is a usage error with the extra argument %s',
    async (...extra) => {
      const out = await run(['describe', ...extra], noWorld());
      expect(out.exitCode).toBe(2);
      expect(JSON.parse(out.stdout)).toMatchObject({
        status: 'not-run',
        error_kinds: ['usage'],
        error: expect.stringContaining('describe takes no argument'),
      });
    },
  );

  it('runs from the command line in a directory that is not a repository', () => {
    const cli = fileURLToPath(new URL('../cli/judge.ts', import.meta.url));
    const stdout = execFileSync('node', [cli, 'describe'], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    expect(JSON.parse(stdout)).toMatchObject({ name: 'judge', system: 1 });
  });
});

describe('the question', () => {
  it('changes only with a new prompt version', () => {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(JUDGE_QUESTION))
      .digest('hex')
      .slice(0, 16);
    expect([PROMPT_VERSION, fingerprint]).toEqual(['judge-1', '9cb02512cc607c89']);
  });
});
