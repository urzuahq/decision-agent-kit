import { describe, expect, it, vi } from 'vitest';

import {
  lastSummaryFingerprints,
  onCompact,
  serially,
  resolveConfig,
  type CompactionDeps,
} from '../hooks/register.ts';
import {
  BASELINE_SUMMARY_CHARS,
  parseSlot,
  trialState,
  trialSummary,
  type TrialLine,
} from '../src/features/compaction/trial.ts';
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
    takeSlot: async () => {
      throw new Error('shadow must not take a slot');
    },
    trial: async () => {
      throw new Error('shadow must not write the trial file');
    },
    now: () => 0,
    sleep: () => new Promise(() => undefined),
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

  it('accepts off, shadow and on, and defaults to shadow', () => {
    expect(resolveConfig({ compaction: 'on' }).compaction).toBe('on');
    expect(resolveConfig({ compaction: 'off' }).compaction).toBe('off');
    expect(resolveConfig({ compaction: 'sometimes' }).compaction).toBe('shadow');
    expect(resolveConfig({}).compaction).toBe('shadow');
  });

  it('cuts the shadow list to 2,000 characters and leaves the instructions and the slot alone', async () => {
    const names = Array.from(
      { length: 200 },
      (_v, i) => `a_fairly_long_name_${String(i).padStart(4, '0')}`,
    );
    const { all, recorded, settle } = deps();
    const input = {
      trigger: 'manual',
      instructions: 'mine',
      messages: [msg('user', names.join(' '))],
    };
    const sent: unknown[] = [];
    await compactionHook(config, all)(input, async (e) => {
      sent.push(e);
      return { messages: [msg('user', 'summary')] };
    });
    await settle();
    expect(sent[0]).toBe(input);
    const listed = (recorded[0]?.listed as { name: string }[]).map((l) => l.name).join('\n');
    expect(listed.length).toBeLessThanOrEqual(2000);
    expect(listed.length).toBeGreaterThan(1900);
    expect(recorded[0]).not.toHaveProperty('slot');
  });

  it('records nothing in a disabled directory', async () => {
    const { all, recorded, settle } = deps({ disabled: async () => true });
    await compactionHook(config, all)({ trigger: 'manual', messages: [] }, async () => ({
      messages: [],
    }));
    await settle();
    expect(recorded).toHaveLength(0);
  });

  it("logs a failure of the shadow work by its category only, never the error's text", async () => {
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
    expect(logs).toEqual(['compaction shadow skipped: error']);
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

const HEADING = 'Keep each of these strings exactly as written somewhere in the summary:';
const onConfig = resolveConfig({ compaction: 'on' });

function trialDeps(overrides: Partial<CompactionDeps> = {}, start?: 'on' | 'shadow') {
  let slotFile: string | undefined = start ? JSON.stringify({ next: start }) : undefined;
  const lines: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const base = deps({
    takeSlot: async () => {
      const taken = parseSlot(slotFile);
      slotFile = JSON.stringify({ next: taken === 'on' ? 'shadow' : 'on' });
      return taken;
    },
    trial: async (line) => {
      lines.push({ ...line, session: 'sess' });
    },
    log: (line) => logs.push(line),
    ...overrides,
  });
  return { ...base, lines, logs, slot: () => slotFile };
}

type Sent = { trigger: string; instructions?: string; messages: unknown };

async function compactOn(
  d: CompactionDeps,
  input: { trigger?: string; instructions?: string; agentId?: string; messages?: Msg[] } = {},
  summary = 'Summary of src/asked/about.ts',
) {
  const sent: Sent[] = [];
  const event = {
    trigger: input.trigger ?? 'manual',
    messages: input.messages ?? [msg('user', 'fix src/asked/about.ts', 'h1')],
    ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
  };
  const result = { messages: [msg('user', summary)], tokensBefore: 9, tokensAfter: 1 };
  const out = await compactionHook(onConfig, d)(event, async (e) => {
    sent.push(e);
    return result;
  });
  expect(out).toBe(result);
  return { sent, event };
}

describe('compaction on', () => {
  it('adds the list after a blank line when the person gave /compact text, unchanged', async () => {
    const { all, recorded, lines, settle } = trialDeps();
    const text = '  focus on the parser\n';
    const { sent, event } = await compactOn(all, { instructions: text });
    expect(sent[0]?.instructions).toBe(`${text}\n\n${HEADING}\nsrc/asked/about.ts`);
    expect(sent[0]?.messages).toBe(event.messages);
    expect(sent[0]?.trigger).toBe('manual');
    await settle();
    expect(recorded[0]).toMatchObject({
      mode: 'on',
      slot: 'on',
      applied: 'on',
      instructionsGiven: true,
      instructionsIntact: true,
      listChars: `${HEADING}\nsrc/asked/about.ts`.length,
      inSummary: 1,
    });
    expect(recorded[0]).not.toHaveProperty('fallback');
    expect(JSON.stringify(recorded)).not.toContain('focus on the parser');
    expect(JSON.stringify(lines)).not.toContain('focus on the parser');
  });

  it('passes the block alone with no /compact text or only whitespace', async () => {
    for (const instructions of [undefined, '', '  \n ']) {
      const { all, recorded, settle } = trialDeps();
      const { sent } = await compactOn(all, instructions === undefined ? {} : { instructions });
      expect(sent[0]?.instructions).toBe(`${HEADING}\nsrc/asked/about.ts`);
      await settle();
      expect(recorded[0]).toMatchObject({ instructionsGiven: false, instructionsIntact: true });
    }
  });

  it('cuts the list to 2,000 characters, names only', async () => {
    const names = Array.from(
      { length: 200 },
      (_v, i) => `a_fairly_long_name_${String(i).padStart(4, '0')}`,
    );
    const messages = [msg('user', 'go'), msg('user', names.join(' '))];
    const { all, settle } = trialDeps();
    const { sent } = await compactOn(all, { messages });
    const listed = (sent[0]?.instructions ?? '').split('\n').slice(1);
    expect(listed.join('\n').length).toBeLessThanOrEqual(2000);
    expect(listed.join('\n').length).toBeGreaterThan(1900);
    expect(listed.every((name) => names.includes(name))).toBe(true);
    await settle();
  });

  it('falls back to unchanged instructions when the build passes 1 second, by an injected clock', async () => {
    let t = 0;
    const { all, recorded, lines, logs, settle } = trialDeps({
      now: () => {
        t += 1001;
        return t;
      },
    });
    const { sent, event } = await compactOn(all, { instructions: 'mine' });
    expect(sent[0]).toBe(event);
    await settle();
    expect(recorded[0]).toMatchObject({ slot: 'on', applied: 'shadow', fallback: 'slow' });
    expect(recorded[0]).not.toHaveProperty('instructionsIntact');
    expect(lines[0]).toMatchObject({ kind: 'entry', fallback: 'slow' });
    expect(logs).toEqual(['compaction on fell back: slow']);
  });

  it('falls back as slow when a lookup has not finished in time, and the lookup carries on', async () => {
    let release: (keys: string[]) => void = () => undefined;
    const lookup = new Promise<string[]>((done) => (release = done));
    const { all, recorded, settle } = trialDeps({
      knownSecrets: () => lookup,
      sleep: async () => undefined,
    });
    const { sent, event } = await compactOn(all);
    expect(sent[0]).toBe(event);
    release([]);
    await settle();
    expect(recorded[0]).toMatchObject({ fallback: 'slow', applied: 'shadow' });
  });

  it('falls back on an error and logs its category, never its text', async () => {
    const { all, recorded, logs, lines, settle } = trialDeps({
      previousSummary: async () => {
        throw new Error('secret detail sk-abc');
      },
    });
    const { sent, event } = await compactOn(all, { instructions: 'mine' });
    expect(sent[0]).toBe(event);
    await settle();
    expect(recorded[0]).toMatchObject({ applied: 'shadow', fallback: 'error', listed: [] });
    expect(lines[0]).toMatchObject({ fallback: 'error', listedCount: 0, listChars: 0 });
    expect(logs).toEqual(['compaction on fell back: error']);
    expect(JSON.stringify([recorded, lines, logs])).not.toContain('secret detail');
  });

  it('falls back when there are no names', async () => {
    const { all, recorded, logs, settle } = trialDeps();
    const { sent, event } = await compactOn(all, { messages: [msg('user', 'hi')] });
    expect(sent[0]).toBe(event);
    await settle();
    expect(recorded[0]).toMatchObject({ applied: 'shadow', fallback: 'empty', listChars: 0 });
    expect(logs).toEqual([]);
  });

  it('scrubs a known key from the list before it reaches the instructions', async () => {
    const key = 'plainkey0123456789abcdefXYZ';
    const { all, settle } = trialDeps({ knownSecrets: async () => [key] });
    const { sent } = await compactOn(all, {
      messages: [msg('user', `use ${key} and src/kept/name_1.ts`)],
    });
    expect(sent[0]?.instructions).toContain('src/kept/name_1.ts');
    expect(sent[0]?.instructions).not.toContain(key);
    await settle();
  });

  it('takes no slot and records nothing on precompute, for an agentId or in a disabled directory', async () => {
    for (const [overrides, input] of [
      [{}, { trigger: 'precompute' }],
      [{}, { agentId: 'a1' }],
      [{ disabled: async () => true }, {}],
    ] as const) {
      const { all, recorded, lines, slot, settle } = trialDeps(overrides);
      const { sent, event } = await compactOn(all, { ...input, instructions: 'mine' });
      expect(sent[0]).toBe(event);
      await settle();
      expect([recorded, lines, slot()]).toEqual([[], [], undefined]);
    }
  });

  it('alternates on and shadow, starting on, and records shadow slots as shadow', async () => {
    const { all, recorded, lines, slot, settle } = trialDeps();
    const sentAll: Sent[] = [];
    for (let i = 0; i < 3; i++) {
      const { sent } = await compactOn(all, { instructions: 'mine' });
      sentAll.push(...sent);
      await settle();
    }
    expect(sentAll.map((e) => e.instructions === 'mine')).toEqual([false, true, false]);
    expect(recorded.map((r) => [r.slot, r.applied])).toEqual([
      ['on', 'on'],
      ['shadow', 'shadow'],
      ['on', 'on'],
    ]);
    expect(recorded[1]).not.toHaveProperty('instructionsIntact');
    expect(recorded[1]).toMatchObject({ instructionsGiven: true, mode: 'on' });
    expect((recorded[1]?.listChars as number) > 0).toBe(true);
    expect(slot()).toBe('{"next":"shadow"}');
    expect(lines.map((l) => l.kind)).toEqual(['entry', 'entry', 'entry']);
  });

  it('writes trial lines with exactly the listed fields', async () => {
    const { all, recorded, lines, settle } = trialDeps();
    await compactOn(all, { instructions: 'mine' });
    await settle();
    expect(Object.keys(lines[0] ?? {})).toEqual([
      'kind',
      'at',
      'trigger',
      'slot',
      'applied',
      'instructionsGiven',
      'instructionsIntact',
      'listedCount',
      'inSummary',
      'summaryChars',
      'listChars',
      'session',
    ]);
    expect(lines[0]?.at).toBe(recorded[0]?.at);
    expect(JSON.stringify(lines)).not.toContain('src/asked');
  });

  it('writes a failed line when next throws in an on slot, and nothing in a shadow slot', async () => {
    for (const start of ['on', 'shadow'] as const) {
      const { all, recorded, lines, slot, settle } = trialDeps({}, start);
      await expect(
        compactionHook(onConfig, all)({ trigger: 'auto', messages: [] }, async () => {
          throw new Error('engine said no');
        }),
      ).rejects.toThrow('engine said no');
      await settle();
      expect(recorded).toEqual([]);
      expect(slot()).toBe(JSON.stringify({ next: start === 'on' ? 'shadow' : 'on' }));
      expect(lines).toEqual(
        start === 'on'
          ? [
              {
                kind: 'failed',
                at: expect.any(String),
                trigger: 'auto',
                slot: 'on',
                reason: 'threw',
                session: 'sess',
              },
            ]
          : [],
      );
    }
  });

  it('uses the slot and records nothing for no summary messages', async () => {
    for (const result of [{ messages: [] }, { messages: [msg('user', ' ')] }]) {
      const { all, recorded, lines, slot, settle } = trialDeps();
      const out = await compactionHook(onConfig, all)(
        { trigger: 'manual', messages: [msg('user', 'fix src/asked/about.ts')] },
        async () => result,
      );
      expect(out).toBe(result);
      await settle();
      expect([recorded, lines, slot()]).toEqual([[], [], '{"next":"shadow"}']);
    }
  });

  it('writes a skipped failed line for a skip in an on slot, and nothing in a shadow slot', async () => {
    for (const start of ['on', 'shadow'] as const) {
      const { all, recorded, lines, settle } = trialDeps({}, start);
      const skipped = { skip: 'blocked' };
      const out = await compactionHook(onConfig, all)(
        { trigger: 'manual', messages: [msg('user', 'fix src/asked/about.ts')] },
        async () => skipped,
      );
      expect(out).toBe(skipped);
      await settle();
      expect(recorded).toEqual([]);
      expect(lines).toEqual(
        start === 'on'
          ? [
              {
                kind: 'failed',
                at: expect.any(String),
                trigger: 'manual',
                slot: 'on',
                reason: 'skipped',
                session: 'sess',
              },
            ]
          : [],
      );
    }
    const blocked = trialState([
      { kind: 'failed', at: 'x', session: 's', trigger: 'auto', slot: 'on', reason: 'skipped' },
    ]);
    expect(blocked.stops[0]).toMatch(/^Stop: an on compaction failed/);
  });
});

describe('compaction on, robustness', () => {
  it('treats non-string instructions as none and still runs the compaction', async () => {
    const { all, recorded, settle } = trialDeps();
    const sent: Sent[] = [];
    const event = {
      trigger: 'manual',
      instructions: 42 as unknown as string,
      messages: [msg('user', 'fix src/asked/about.ts')],
    };
    const result = { messages: [msg('user', 'Summary of src/asked/about.ts')] };
    expect(
      await compactionHook(onConfig, all)(event, async (e) => {
        sent.push(e);
        return result;
      }),
    ).toBe(result);
    expect(sent[0]?.instructions).toBe(`${HEADING}\nsrc/asked/about.ts`);
    await settle();
    expect(recorded[0]).toMatchObject({ instructionsGiven: false, instructionsIntact: true });
  });

  it('runs the compaction as on when takeSlot, disabled or log throw', async () => {
    const { all } = trialDeps({
      takeSlot: () => {
        throw new Error('boom');
      },
      log: () => {
        throw new Error('boom');
      },
      sleep: () => Promise.reject(new Error('no clock')),
      knownSecrets: () => new Promise(() => undefined),
    });
    const { sent, event } = await compactOn(all);
    expect(sent[0]).toBe(event);
    const thrown = trialDeps({
      disabled: () => {
        throw new Error('boom');
      },
    });
    const again = await compactOn(thrown.all);
    expect(again.sent[0]).toBe(again.event);
    await thrown.settle();
    expect(thrown.recorded).toEqual([]);
  });

  it('falls back as slow when the timer rejects, without waiting on a hung lookup', async () => {
    const { all, logs } = trialDeps({
      sleep: () => Promise.reject(new Error('no clock')),
      knownSecrets: () => new Promise(() => undefined),
    });
    const { sent, event } = await compactOn(all, { instructions: 'mine' });
    expect(sent[0]).toBe(event);
    expect(logs).toEqual(['compaction on fell back: slow']);
  });

  it('returns the result when background throws, on success, in failed() and in shadow', async () => {
    const throwing = {
      background: () => {
        throw new Error('boom');
      },
    };
    const { all, logs } = trialDeps(throwing);
    await compactOn(all);
    expect(logs).toEqual(['compaction on skipped: error']);
    const skipped = { skip: 'blocked' };
    expect(
      await compactionHook(onConfig, trialDeps(throwing).all)(
        { trigger: 'manual', messages: [msg('user', 'fix src/asked/about.ts')] },
        async () => skipped,
      ),
    ).toBe(skipped);
    const shadowLogs: string[] = [];
    const shadowResult = { messages: [msg('user', 'summary')] };
    const shadowDeps = deps({ ...throwing, log: (line) => shadowLogs.push(line) });
    expect(
      await compactionHook(config, shadowDeps.all)(
        { trigger: 'manual', messages: [] },
        async () => shadowResult,
      ),
    ).toBe(shadowResult);
    expect(shadowLogs).toEqual(['compaction shadow skipped: error']);
  });

  it('returns the result and records nothing for an odd summary', async () => {
    const odd = { messages: [null] as unknown as Msg[] };
    for (const cfg of [onConfig, config]) {
      const { all, recorded, settle } = trialDeps();
      expect(
        await compactionHook(cfg, all)({ trigger: 'manual', messages: [] }, async () => odd),
      ).toBe(odd);
      await settle();
      expect(recorded).toEqual([]);
    }
  });

  it('writes the trial line when the ledger write fails', async () => {
    const { all, lines, logs, settle } = trialDeps({
      record: async () => {
        throw new Error('disk full');
      },
    });
    await compactOn(all);
    await settle();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: 'entry', applied: 'on' });
    expect(logs).toEqual(['compaction on skipped: error']);
  });

  it('keeps the success line fixed at the 10th on compaction', () => {
    let k = 0;
    const on = (inSummary: number): TrialLine => ({
      kind: 'entry',
      at: `2026-12-01T00:00:${String(k++).padStart(2, '0')}.000Z`,
      session: 's',
      trigger: 'manual',
      slot: 'on',
      applied: 'on',
      instructionsGiven: false,
      instructionsIntact: true,
      listedCount: 10,
      inSummary,
      summaryChars: 16_000,
      listChars: 500,
    });
    const ten = Array.from({ length: 10 }, () => on(8));
    const later = [...ten, ...Array.from({ length: 10 }, () => on(0))];
    const line = (lines: TrialLine[]) =>
      trialSummary(lines, Date.parse('2026-12-02T00:00:00Z')).find((l) =>
        l.startsWith('At the 10th'),
      );
    expect(line(later)).toBe(line(ten));
    expect(line(ten)).toContain('held share met');
  });
});

describe('compaction on wiring', () => {
  async function setup(options: { failSlotWrite?: boolean; files?: Record<string, string> } = {}) {
    vi.resetModules();
    const fresh = await import('../hooks/register.ts');
    const handlers = new Map<string, (...args: never[]) => unknown>();
    fresh.register(
      ((event: string, a: unknown, b?: unknown) => {
        handlers.set(event, (b ?? a) as (...args: never[]) => unknown);
      }) as never,
      { compaction: 'on' } as never,
    );
    const files = new Map<string, string>(Object.entries(options.files ?? {}));
    const logs: string[] = [];
    const $ = {
      env: { get: async (name: string) => (name === 'HOME' ? '/home/test' : undefined) },
      http: {
        fetch: () => {
          throw new Error('compaction must not use http');
        },
      },
      process: {
        run: () => {
          throw new Error('compaction must not use process');
        },
      },
      session: { id: async () => 'sess', cwd: async () => '/work' },
      clock: { sleep: () => new Promise(() => undefined) },
      ui: { log: (line: string) => void logs.push(line) },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => files.get(path) ?? '',
        write: async (path: string, text: string) => {
          if (options.failSlotWrite && path.endsWith('.json')) throw new Error('read-only');
          files.set(path, text);
        },
      },
    };
    const compact = handlers.get('session.compact') as (...args: unknown[]) => Promise<unknown>;
    const command = handlers.get('command.run') as (
      ...args: unknown[]
    ) => Promise<{ text: string }>;
    const sent: Sent[] = [];
    const run = async (instructions?: string) => {
      await compact(
        $,
        {
          trigger: 'manual',
          instructions,
          messages: [msg('user', 'fix src/asked/about.ts', 'h1')],
        },
        async (e: Sent) => {
          sent.push(e);
          return { messages: [msg('user', 'Summary of src/asked/about.ts')] };
        },
      );
    };
    const trialFile = () =>
      files.get('/home/test/.claude/decision-agent-kit/compaction-trial.jsonl') ?? '';
    const slotFile = () => files.get('/home/test/.claude/decision-agent-kit/compaction-trial.json');
    const trialLines = (count: number) =>
      vi.waitFor(() => expect(trialFile().split('\n').filter(Boolean)).toHaveLength(count));
    return {
      run,
      sent,
      files,
      logs,
      trialFile,
      slotFile,
      trialLines,
      $,
      decisions: (args: string) => command($, { command: 'decisions', args }),
    };
  }

  it('keeps the slot per machine, writing the other slot back at once', async () => {
    const s = await setup();
    await s.run();
    expect(s.slotFile()).toBe('{"next":"shadow"}');
    await s.trialLines(1);
    await s.run();
    expect(s.slotFile()).toBe('{"next":"on"}');
    await s.trialLines(2);
    expect(s.sent.map((e) => e.instructions === undefined)).toEqual([false, true]);
  });

  it('reads a malformed slot file as on', async () => {
    for (const content of ['{not json', '{"next":"sometimes"}', '[]']) {
      const s = await setup({
        files: { '/home/test/.claude/decision-agent-kit/compaction-trial.json': content },
      });
      await s.run();
      expect(s.sent[0]?.instructions).toContain(HEADING);
      expect(s.slotFile()).toBe('{"next":"shadow"}');
    }
  });

  it('goes ahead as on and logs slot when the slot file cannot be written', async () => {
    const s = await setup({
      failSlotWrite: true,
      files: { '/home/test/.claude/decision-agent-kit/compaction-trial.json': '{"next":"shadow"}' },
    });
    await s.run();
    await s.run();
    expect(s.sent.every((e) => e.instructions?.includes(HEADING))).toBe(true);
    expect(s.logs).toContain('compaction trial failed: slot');
    expect(s.logs.join('\n')).not.toContain('read-only');
  });

  it('labels the session’s last applied compaction bad, once', async () => {
    const s = await setup();
    await s.run('mine');
    await s.trialLines(1);
    const at = JSON.parse(s.trialFile().split('\n')[0] ?? '{}').at as string;
    expect((await s.decisions('bad  compaction')).text).toBe(
      `Labelled the compaction at ${at} bad.`,
    );
    expect((await s.decisions('bad compaction')).text).toBe(
      `The compaction at ${at} is already labelled bad.`,
    );
    const lines = s.trialFile().split('\n').filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] ?? '{}')).toEqual({
      kind: 'label',
      label: 'bad',
      session: 'sess',
      at,
    });
    expect((await s.decisions('')).text).toContain('Labelled bad: 1.');
    expect(s.trialFile()).not.toContain('mine');
  });

  it('says there is nothing to label with no applied compaction, and writes nothing', async () => {
    const s = await setup({
      files: { '/home/test/.claude/decision-agent-kit/compaction-trial.json': '{"next":"shadow"}' },
    });
    await s.run();
    await s.trialLines(1);
    const before = s.trialFile();
    expect((await s.decisions('bad compaction')).text).toBe(
      'No compaction to label in this session.',
    );
    expect(s.trialFile()).toBe(before);
  });

  it('says there is nothing to label when compaction is not on, and writes nothing', async () => {
    vi.resetModules();
    const fresh = await import('../hooks/register.ts');
    let command: ((...args: unknown[]) => Promise<{ text: string }>) | undefined;
    fresh.register(
      ((event: string, a: unknown, b?: unknown) => {
        if (event === 'command.run') command = b as typeof command;
      }) as never,
      { compaction: 'shadow' } as never,
    );
    const writes: string[] = [];
    const $ = {
      env: { get: async () => '/home/test' },
      session: { id: async () => 'sess', cwd: async () => '/work' },
      fs: {
        exists: async () => false,
        read: async () => '',
        write: async (path: string) => void writes.push(path),
      },
    };
    const out = await command?.($, { command: 'decisions', args: 'bad compaction' });
    expect(out?.text).toBe('No compaction to label: compaction is not on.');
    expect(writes).toEqual([]);
    const shown = await command?.($, { command: 'decisions', args: '' });
    expect(shown?.text).not.toContain('Compaction trial');
  });
});

describe('the trial in /decisions', () => {
  let n = 0;
  const entry = (fields: Partial<Extract<TrialLine, { kind: 'entry' }>> = {}): TrialLine => ({
    kind: 'entry',
    at: `2026-12-01T00:00:${String(n++).padStart(2, '0')}.000Z`,
    session: 's',
    trigger: 'manual',
    slot: 'on',
    applied: 'on',
    instructionsGiven: false,
    instructionsIntact: true,
    listedCount: 10,
    inSummary: 8,
    summaryChars: 16_000,
    listChars: 500,
    ...fields,
  });
  const shadow = (summaryChars: number) =>
    entry({ slot: 'shadow', applied: 'shadow', instructionsIntact: undefined, summaryChars });
  const now = Date.parse('2026-12-02T00:00:00Z');

  it('shows the counts, the first on date and the pooled held share', () => {
    const lines = [
      entry({ listedCount: 10, inSummary: 9 }),
      entry({ listedCount: 30, inSummary: 1 }),
      shadow(15_000),
      entry({
        applied: 'shadow',
        fallback: 'empty',
        instructionsIntact: undefined,
        listedCount: 0,
        inSummary: 0,
      }),
    ];
    const text = trialSummary(lines, now);
    expect(text[0]).toBe(
      'Compaction trial (ADR-12): 2 on, 1 shadow, 1 fallbacks; first on 2026-12-01.',
    );
    expect(text[1]).toBe('On summaries held 10 of 40 listed names (25%).');
    expect(text).toContain('No stop criterion reached.');
  });

  it('checks the 50% held share only from 5 on compactions', () => {
    const low = (count: number) => Array.from({ length: count }, () => entry({ inSummary: 1 }));
    expect(trialState(low(4)).stops).toEqual([]);
    expect(trialState(low(5)).stops).toEqual([
      'Stop: on summaries held 10% of the listed names, under 50%.',
    ]);
  });

  it('uses 15,998 as the baseline under 3 shadow entries, then their median', () => {
    expect(trialState([shadow(1000), shadow(1000)]).baseline).toBe(BASELINE_SUMMARY_CHARS);
    expect(trialState([shadow(1000), shadow(3000), shadow(2000)]).baseline).toBe(2000);
    const big = [
      entry({ summaryChars: 33_000 }),
      entry({ summaryChars: 10_000 }),
      entry({ summaryChars: 10_000 }),
    ];
    expect(trialState(big).stops).toEqual(['Stop: an on summary is more than twice the baseline.']);
    const over = [shadow(10_000), shadow(10_000), shadow(10_000), entry({ summaryChars: 16_000 })];
    expect(trialState(over).stops).toEqual([
      'Stop: the median on summary is more than 50% over the baseline.',
    ]);
  });

  it('keeps fallbacks out of the held share and the baseline', () => {
    const state = trialState([
      entry({ inSummary: 10 }),
      entry({
        applied: 'shadow',
        fallback: 'slow',
        instructionsIntact: undefined,
        inSummary: 0,
        summaryChars: 1,
      }),
      shadow(1),
      shadow(1),
    ]);
    expect([state.held, state.listed, state.baseline]).toEqual([10, 10, BASELINE_SUMMARY_CHARS]);
  });

  it('maps a failed line, an error fallback or instructions not intact to the first stop, and not slow or empty', () => {
    const first = /^Stop: an on compaction failed/;
    const fb = (fallback: 'slow' | 'error' | 'empty') =>
      entry({ applied: 'shadow', fallback, instructionsIntact: undefined });
    for (const reached of [
      [
        {
          kind: 'failed',
          at: 'x',
          session: 's',
          trigger: 'auto',
          slot: 'on',
          reason: 'threw',
        } as TrialLine,
      ],
      [fb('error')],
      [entry({ instructionsIntact: false })],
    ]) {
      expect(trialState(reached).stops.some((s) => first.test(s))).toBe(true);
    }
    expect(trialState([fb('slow'), fb('empty')]).stops).toEqual([]);
    const failedOnly = trialState([
      { kind: 'failed', at: 'x', session: 's', trigger: 'auto', slot: 'on', reason: 'threw' },
    ]);
    expect(failedOnly.on).toHaveLength(0);
  });

  it('counts bad labels across sessions, each (session, at) once, and stops at 2', () => {
    const label = (session: string, at: string): TrialLine => ({
      kind: 'label',
      label: 'bad',
      session,
      at,
    });
    expect(trialState([label('a', '1'), label('a', '1')]).stops).toEqual([]);
    expect(trialState([label('a', '1'), label('b', '1')]).stops).toEqual([
      'Stop: 2 on compactions labelled bad.',
    ]);
  });

  it('shows the computable success criteria at the 10th on compaction, replay pending', () => {
    const ten = Array.from({ length: 10 }, () => entry({ inSummary: 8, summaryChars: 16_000 }));
    expect(trialSummary(ten, now).at(-1)).toBe(
      'At the 10th on compaction: held share met, median size met, no stop met; replay pending (TASK-28).',
    );
    expect(trialSummary(ten.slice(1), now).join('\n')).not.toContain('10th');
  });

  it('says inconclusive 6 weeks after the first on with fewer than 10', () => {
    const lines = [entry()];
    expect(trialSummary(lines, now).join('\n')).not.toContain('Inconclusive');
    const later = Date.parse('2027-01-13T00:00:00Z');
    expect(trialSummary(lines, later).at(-1)).toBe(
      'Inconclusive: 6 weeks since the first on compaction, with fewer than 10.',
    );
  });
});
