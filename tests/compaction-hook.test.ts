import { describe, expect, it, vi } from 'vitest';

import {
  lastSummaryFingerprints,
  onCompact,
  serially,
  resolveConfig,
  type CompactionDeps,
} from '../hooks/register.ts';
import type { LedgerEntry } from '../src/features/stop-check/ledger.ts';

type Msg = {
  role: 'user' | 'assistant';
  text: string;
  toolUses: { tool_use_id: string; tool: string; input: Record<string, unknown> }[];
  handle?: string;
};

const msg = (role: 'user' | 'assistant', text: string, handle?: string): Msg => ({
  role,
  text,
  toolUses: [],
  ...(handle ? { handle } : {}),
});

function deps(overrides: Partial<CompactionDeps> = {}, recorded: LedgerEntry[] = []) {
  const work: Promise<void>[] = [];
  const all: CompactionDeps = {
    disabled: async () => false,
    previousSummary: async () => lastSummaryFingerprints(recorded),
    knownSecrets: async () => [],
    record: async (entry) => {
      recorded.push(entry);
    },
    log: () => undefined,
    background: (p) => {
      work.push(p());
    },
    ...overrides,
  };
  return { all, recorded, settle: () => Promise.all(work) };
}

const config = resolveConfig({});

const compactionHook =
  (cfg: typeof config, d: CompactionDeps) =>
  <E extends Parameters<typeof onCompact>[2], R extends { messages?: Msg[]; skip?: string }>(
    e: E,
    next: (e: E) => Promise<R>,
  ) =>
    onCompact(cfg, d, e, next);

describe('compactionHook', () => {
  it('returns the result it received, unchanged, and records afterwards', async () => {
    const { all, recorded, settle } = deps();
    const hook = compactionHook(config, all);
    const input = { trigger: 'manual', messages: [msg('user', 'fix src/asked/about.ts', 'h1')] };
    const result = {
      messages: [msg('user', 'Summary of src/asked/about.ts')],
      tokensBefore: 9,
      tokensAfter: 1,
    };
    const sent: unknown[] = [];
    const out = await hook(input, async (e) => {
      sent.push(e);
      return result;
    });
    expect(out).toBe(result);
    expect(sent[0]).toBe(input);
    expect(recorded).toHaveLength(0);
    await settle();
    expect(recorded[0]).toMatchObject({
      feature: 'compaction',
      mode: 'shadow',
      trigger: 'manual',
      tokensBefore: 9,
      tokensAfter: 1,
      inSummary: 1,
      summaryChars: 'Summary of src/asked/about.ts'.length,
      summaryMessages: 1,
    });
    for (const key of ['source', 'provider', 'model', 'requestChars', 'inputTokens', 'error']) {
      expect(recorded[0]).not.toHaveProperty(key);
    }
  });

  it('passes a skip through and records nothing', async () => {
    const { all, recorded, settle } = deps();
    const skipped = { skip: 'blocked' };
    const out = await compactionHook(config, all)(
      { trigger: 'manual', messages: [] },
      async () => skipped,
    );
    expect(out).toBe(skipped);
    await settle();
    expect(recorded).toHaveLength(0);
  });

  it('does nothing when off, on precompute or for a subagent', async () => {
    for (const [cfg, input] of [
      [resolveConfig({ compaction: 'off' }), { trigger: 'manual', messages: [] }],
      [config, { trigger: 'precompute', messages: [] }],
      [config, { trigger: 'auto', agentId: 'a1', messages: [] }],
    ] as const) {
      const { all, recorded, settle } = deps();
      await compactionHook(cfg, all)(input, async () => ({ messages: [] }));
      await settle();
      expect(recorded).toHaveLength(0);
    }
  });

  it('treats on as shadow', () => {
    expect(resolveConfig({ compaction: 'on' }).compaction).toBe('shadow');
  });

  it('records nothing in a disabled directory', async () => {
    const { all, recorded, settle } = deps({ disabled: async () => true });
    await compactionHook(config, all)({ trigger: 'manual', messages: [] }, async () => ({
      messages: [],
    }));
    await settle();
    expect(recorded).toHaveLength(0);
  });

  it('logs and returns the result when the shadow work fails', async () => {
    const logs: string[] = [];
    const { all, settle } = deps({
      record: async () => {
        throw new Error('disk full');
      },
      log: (line) => logs.push(line),
    });
    const result = { messages: [] };
    const out = await compactionHook(config, all)(
      { trigger: 'auto', messages: [] },
      async () => result,
    );
    expect(out).toBe(result);
    await settle();
    expect(logs).toEqual(['compaction shadow skipped: disk full']);
  });

  it('leaves the previous summary out of the next compaction and kept messages out of the summary', async () => {
    const { all, recorded, settle } = deps();
    const hook = compactionHook(config, all);
    await hook(
      { trigger: 'manual', messages: [msg('user', 'first src/first/ask.ts', 'a')] },
      async () => ({
        messages: [msg('user', 'Earlier: src/old/summary_name.ts')],
      }),
    );
    await settle();
    await hook(
      {
        trigger: 'manual',
        messages: [
          msg('user', 'Earlier: src/old/summary_name.ts', 's'),
          msg('user', 'now src/now/ask.ts', 'b'),
        ],
      },
      async () => ({
        messages: [msg('user', 'Next summary'), msg('user', 'now src/now/ask.ts', 'b')],
      }),
    );
    await settle();
    const second = recorded[1] as LedgerEntry & {
      listed: { name: string }[];
      summaryMessages: number;
    };
    expect(second.listed.map((l) => l.name)).toEqual(['src/now/ask.ts']);
    expect(second.summaryMessages).toBe(1);
  });

  it('keeps a provider key that reached the transcript out of the names and the ledger', async () => {
    const key = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const { all, recorded, settle } = deps();
    const messages: Msg[] = [
      msg('user', 'show me the key'),
      {
        role: 'assistant',
        text: '',
        toolUses: [{ tool_use_id: 't1', tool: 'Bash', input: { command: 'print_key_cmd' } }],
      },
      {
        ...msg('user', ''),
        toolResults: [{ tool_use_id: 't1', text: `${key} other_name_kept1`, isError: false }],
      } as Msg,
      msg('assistant', `the key is ${key}`),
    ];
    await compactionHook(config, all)({ trigger: 'manual', messages }, async () => ({
      messages: [msg('user', 'summary')],
    }));
    await settle();
    const entry = recorded[0] as LedgerEntry & { listed: { name: string }[] };
    expect(JSON.stringify(recorded)).not.toContain(key);
    expect(entry.listed.map((l) => l.name)).toContain('other_name_kept1');
  });

  it('scrubs a key the stop check already read, even one the redactor does not recognise', async () => {
    const key = 'plainkey0123456789abcdefXYZ';
    const run = async (known: string[]) => {
      const { all, recorded, settle } = deps({ knownSecrets: async () => known });
      await compactionHook(config, all)(
        { trigger: 'manual', messages: [msg('user', `use ${key} and src/kept/name_1.ts`)] },
        async () => ({ messages: [msg('user', 'summary')] }),
      );
      await settle();
      return JSON.stringify(recorded);
    };
    expect(await run([])).toContain(key);
    expect(await run([key])).not.toContain(key);
  });

  it('never takes an empty message as the summary', async () => {
    const { all, recorded, settle } = deps();
    await compactionHook(config, all)({ trigger: 'manual', messages: [] }, async () => ({
      messages: [msg('user', 'Summary text'), msg('user', '')],
    }));
    await settle();
    expect(recorded[0]).toMatchObject({ summaryMessages: 1 });
  });

  it('leaves the previous summary out after a restart, from the ledger', async () => {
    const ledger: LedgerEntry[] = [];
    const first = deps({}, ledger);
    await compactionHook(config, first.all)({ trigger: 'manual', messages: [] }, async () => ({
      messages: [msg('user', 'Earlier: src/old/summary_name.ts')],
    }));
    await first.settle();
    const second = deps({}, ledger);
    await compactionHook(config, second.all)(
      {
        trigger: 'auto',
        messages: [
          msg('user', 'Earlier: src/old/summary_name.ts', 's'),
          msg('user', 'now src/now/ask.ts', 'b'),
        ],
      },
      async () => ({ messages: [msg('user', 'Next summary')] }),
    );
    await second.settle();
    const entry = ledger[1] as LedgerEntry & { listed: { name: string }[] };
    expect(entry.listed.map((l) => l.name)).toEqual(['src/now/ask.ts']);
    expect(JSON.stringify(ledger)).not.toContain('Earlier');
  });
});

describe('session.compact wiring', () => {
  const KEY = 'Fw7_qL2mZx9-Rtb4Vn8Hc';

  type Run = (
    argv: string[],
    opts: { timeoutMs: number },
  ) => Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;

  async function setup(
    options: Record<string, unknown>,
    env: Record<string, string> = {},
    run: Run = () => {
      throw new Error('compaction must not use process');
    },
  ) {
    vi.resetModules();
    const fresh = await import('../hooks/register.ts');
    const handlers = new Map<string, (...args: never[]) => unknown>();
    fresh.register(
      ((event: string, handler: (...args: never[]) => unknown) => {
        handlers.set(event, handler);
      }) as never,
      options as never,
    );
    const chosen = fresh.resolveConfig(options as never).provider.keyVariable;
    const files = new Map<string, string>();
    const logs: string[] = [];
    const runs: { argv: string[]; timeoutMs: number }[] = [];
    const forbidden = (what: string) => () => {
      throw new Error(`compaction must not use ${what}`);
    };
    const $ = {
      env: {
        get: async (name: string) => {
          if (name.endsWith('_API_KEY')) {
            if (name !== chosen) throw new Error(`compaction must not read ${name}`);
            return env[name];
          }
          return '/home/test';
        },
      },
      http: { fetch: forbidden('http') },
      process: {
        run: (argv: string[], opts: { timeoutMs: number }) => {
          runs.push({ argv, timeoutMs: opts.timeoutMs });
          return run(argv, opts);
        },
      },
      session: { id: async () => 'sess', cwd: async () => '/work' },
      clock: { sleep: forbidden('the clock') },
      ui: { log: (line: string) => void logs.push(line) },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => files.get(path) ?? '',
        write: async (path: string, text: string) => void files.set(path, text),
      },
    };
    const handler = handlers.get('session.compact') as (...args: unknown[]) => Promise<unknown>;
    const compact = async (text: string) => {
      const result = { messages: [msg('user', 'Summary of src/asked/about.ts')] };
      const out = await handler(
        $,
        { trigger: 'manual', messages: [msg('user', text, 'h1')] },
        async () => result,
      );
      expect(out).toBe(result);
      return out;
    };
    const ledger = () => [...files.values()].join('');
    const recorded = (count: number) =>
      vi.waitFor(() => expect(ledger().split('\n').filter(Boolean)).toHaveLength(count));
    return { compact, ledger, recorded, logs, runs, $, handlers };
  }

  async function compactWith(options: Record<string, unknown>, text: string) {
    const s = await setup(options);
    await s.compact(text);
    await s.recorded(1);
    return s.ledger();
  }

  it('records a compaction without a request', async () => {
    const written = await compactWith({}, 'fix src/asked/about.ts');
    expect(written).toContain('"feature":"compaction"');
    expect(written).toContain('"summaryChars":');
  });

  it('scrubs the configured key when no check has read one', async () => {
    const written = await compactWith(
      { apiKey: KEY, stopCheck: 'off' },
      `fix src/asked/about.ts with ${KEY}`,
    );
    expect(written).toContain('src/asked/about.ts');
    expect(written).not.toContain(KEY);
  });

  it("scrubs the provider variable's key before any stop check runs", async () => {
    const s = await setup({}, { SUBQ_API_KEY: KEY });
    await s.compact(`fix src/asked/about.ts with ${KEY}`);
    await s.recorded(1);
    expect(s.ledger()).toContain('src/asked/about.ts');
    expect(s.ledger()).not.toContain(KEY);
  });

  it("scrubs the command's key with the stop check shadow or on, before it runs", async () => {
    for (const stopCheck of ['shadow', 'on']) {
      const s = await setup({ stopCheck, apiKeyCommand: 'print-key --raw' }, {}, async () => ({
        exitCode: 0,
        stdout: `${KEY}\n`,
        stderr: '',
      }));
      await s.compact(`fix src/asked/about.ts with ${KEY}`);
      await s.recorded(1);
      expect(s.ledger()).toContain('src/asked/about.ts');
      expect(s.ledger()).not.toContain(KEY);
      expect(s.runs).toEqual([{ argv: ['print-key', '--raw'], timeoutMs: 10_000 }]);
    }
  });

  it("scrubs the provider variable's key with the stop check off, without the command", async () => {
    const s = await setup(
      { provider: 'jev', stopCheck: 'off', apiKeyCommand: 'print-key' },
      { JEV_API_KEY: KEY },
    );
    await s.compact(`fix src/asked/about.ts with ${KEY}`);
    await s.recorded(1);
    expect(s.runs).toHaveLength(0);
    expect(s.ledger()).not.toContain(KEY);
  });

  it('keeps a key from the command, present in the messages, out of the ledger and the log', async () => {
    const s = await setup({ apiKeyCommand: 'print-key' }, {}, async () => ({
      exitCode: 0,
      stdout: KEY,
      stderr: '',
    }));
    await s.compact(`the tool printed ${KEY} next to src/asked/about.ts`);
    await s.recorded(1);
    expect(s.ledger()).not.toContain(KEY);
    expect(s.logs.join('\n')).not.toContain(KEY);
  });

  it('lets the stop check retry after a failed command, and keeps a key it found', async () => {
    let unlocked = false;
    const s = await setup({ apiKeyCommand: 'print-key', timeoutMs: 999_999 }, {}, async () =>
      unlocked
        ? { exitCode: 0, stdout: KEY, stderr: '' }
        : { exitCode: 1, stdout: '', stderr: 'locked' },
    );
    const fetched: string[] = [];
    Object.assign(s.$, {
      http: {
        fetch: async (_url: string, init: { headers?: Record<string, string> }) => {
          fetched.push(JSON.stringify(init.headers ?? {}));
          throw new Error('offline');
        },
      },
      clock: {
        sleep: (ms: number) => (ms === 999_999 ? new Promise(() => undefined) : Promise.resolve()),
      },
      session: {
        id: async () => 'sess',
        cwd: async () => '/work',
        messages: async () => [
          {
            role: 'assistant',
            text: '',
            toolUses: [{ tool_use_id: 't1', tool: 'Edit', input: { file_path: 'a.ts' } }],
          },
          {
            role: 'user',
            text: '',
            toolUses: [],
            toolResults: [{ tool_use_id: 't1', text: 'ok', isError: false }],
          },
        ],
      },
    });
    const stop = s.handlers.get('turn.complete') as (...args: unknown[]) => Promise<unknown>;
    const turn = (turnId: string) =>
      stop(s.$, { turnId, reason: 'answer', answer: 'Done.' }, async () => ({ text: 'Done.' }));
    await turn('1');
    expect(s.runs).toHaveLength(1);
    expect(fetched).toHaveLength(0);
    unlocked = true;
    await turn('2');
    expect(s.runs).toHaveLength(2);
    expect(fetched.length).toBeGreaterThan(0);
    await turn('3');
    expect(s.runs).toHaveLength(2);
    expect(s.logs.join('\n')).not.toContain(KEY);
  });

  it("records a stop check skip with the command's own error", async () => {
    const s = await setup({ apiKeyCommand: 'print-key', timeoutMs: 999_999 }, {}, async () => {
      throw new Error('timed out after 10000 ms');
    });
    Object.assign(s.$, {
      clock: { sleep: () => new Promise(() => undefined) },
      session: {
        id: async () => 'sess',
        cwd: async () => '/work',
        messages: async () => [
          {
            role: 'assistant',
            text: '',
            toolUses: [{ tool_use_id: 't1', tool: 'Edit', input: { file_path: 'a.ts' } }],
          },
          {
            role: 'user',
            text: '',
            toolUses: [],
            toolResults: [{ tool_use_id: 't1', text: 'ok', isError: false }],
          },
        ],
      },
    });
    const stop = s.handlers.get('turn.complete') as (...args: unknown[]) => Promise<unknown>;
    await stop(s.$, { turnId: '1', reason: 'answer', answer: 'Done.' }, async () => ({}));
    expect(s.logs).toEqual(['stop check skipped: timed out after 10000 ms']);
    expect(s.ledger()).toContain('timed out after 10000 ms');
  });

  it('records without waiting for a failed or timed-out command, and does not retry it', async () => {
    for (const failure of ['exit', 'timeout']) {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((done) => (release = done));
      const s = await setup({ apiKeyCommand: 'print-key' }, {}, async () => {
        await gate;
        if (failure === 'timeout') throw new Error('timed out after 10000 ms');
        return { exitCode: 1, stdout: '', stderr: 'locked' };
      });
      await s.compact('fix src/asked/about.ts');
      expect(s.ledger()).toBe('');
      release();
      await s.recorded(1);
      await s.compact('fix src/asked/other.ts');
      await s.recorded(2);
      expect(s.runs).toHaveLength(1);
    }
  });

  it('sends nothing and keeps the key out of the ledger and the log, on a failed command too', async () => {
    const s = await setup({ apiKeyCommand: 'print-key' }, {}, async () => {
      throw new Error(`print-key failed: ${KEY}`);
    });
    await s.compact('fix src/asked/about.ts');
    await s.recorded(1);
    const failed = await setup({ apiKeyCommand: 'print-key' }, {}, async () => ({
      exitCode: 2,
      stdout: KEY,
      stderr: KEY,
    }));
    await failed.compact('fix src/asked/about.ts');
    await failed.recorded(1);
    const found = await setup({}, { SUBQ_API_KEY: KEY });
    await found.compact(`fix src/asked/about.ts with ${KEY}`);
    await found.recorded(1);
    for (const run of [s, failed, found]) {
      expect(run.ledger()).not.toContain(KEY);
      expect(run.logs.join('\n')).not.toContain(KEY);
    }
    expect([s.runs.length, failed.runs.length]).toEqual([1, 1]);
  });
});

describe('serially', () => {
  it('runs work for one key in order, after a failure too', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const first = serially('k', async () => {
      await gate;
      order.push('first');
      throw new Error('boom');
    });
    const second = serially('k', async () => {
      order.push('second');
    });
    release();
    await expect(first).rejects.toThrow('boom');
    await second;
    expect(order).toEqual(['first', 'second']);
  });
});
