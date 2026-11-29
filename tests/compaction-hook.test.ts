import { describe, expect, it, vi } from 'vitest';

import {
  lastSummaryFingerprints,
  onCompact,
  register,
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
    knownSecrets: () => [],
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
      const { all, recorded, settle } = deps({ knownSecrets: () => known });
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
  async function compactWith(options: Record<string, unknown>, text: string) {
    const handlers = new Map<string, (...args: never[]) => unknown>();
    register(
      ((event: string, handler: (...args: never[]) => unknown) => {
        handlers.set(event, handler);
      }) as never,
      options as never,
    );
    const files = new Map<string, string>();
    const forbidden = (what: string) => () => {
      throw new Error(`compaction must not use ${what}`);
    };
    const $ = {
      env: {
        get: async (name: string) => {
          if (name.endsWith('_API_KEY')) throw new Error(`compaction must not read ${name}`);
          return '/home/test';
        },
      },
      http: { fetch: forbidden('http') },
      process: { run: forbidden('process') },
      session: { id: async () => 'sess', cwd: async () => '/work' },
      clock: { sleep: forbidden('the clock') },
      ui: { log: () => undefined },
      fs: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => files.get(path) ?? '',
        write: async (path: string, text: string) => void files.set(path, text),
      },
    };
    const handler = handlers.get('session.compact') as (...args: unknown[]) => Promise<unknown>;
    const result = { messages: [msg('user', 'Summary of src/asked/about.ts')] };
    const out = await handler(
      $,
      { trigger: 'manual', messages: [msg('user', text, 'h1')] },
      async () => result,
    );
    expect(out).toBe(result);
    await vi.waitFor(() => expect(files.size).toBe(1));
    const [written] = [...files.values()];
    return written ?? '';
  }

  it('records a compaction without a key lookup, a command or a request', async () => {
    const written = await compactWith({}, 'fix src/asked/about.ts');
    expect(written).toContain('"feature":"compaction"');
    expect(written).toContain('"summaryChars":');
  });

  it('scrubs the configured key when no check has read one', async () => {
    const key = 'Fw7_qL2mZx9Rtb4Vn8Hc';
    const written = await compactWith(
      { apiKey: key, stopCheck: 'off' },
      `fix src/asked/about.ts with ${key}`,
    );
    expect(written).toContain('src/asked/about.ts');
    expect(written).not.toContain(key);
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
