import { describe, expect, it } from 'vitest';

import { compactionHook, resolveConfig, type CompactionDeps } from '../hooks/register.ts';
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

function deps(overrides: Partial<CompactionDeps> = {}) {
  const recorded: LedgerEntry[] = [];
  const work: Promise<void>[] = [];
  const all: CompactionDeps = {
    disabled: async () => false,
    asker: async () => undefined,
    sleep: () => new Promise(() => undefined),
    record: async (entry) => {
      recorded.push(entry);
    },
    log: () => undefined,
    background: (p) => {
      work.push(p);
    },
    ...overrides,
  };
  return { all, recorded, settle: () => Promise.all(work) };
}

const config = resolveConfig({});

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
      source: 'rules',
      inSummary: 1,
      summaryMessages: 1,
      provider: 'subq',
    });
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
});
