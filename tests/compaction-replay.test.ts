import { describe, expect, it } from 'vitest';

import { losses } from '../eval/compaction-losses.ts';
import {
  askerFor,
  findPoints,
  listAt,
  render,
  replayPoint,
  replaySession,
  rescore,
  score,
  usedAfter,
} from '../eval/compaction-replay.ts';
import type { Asker } from '../src/decision/client.ts';
import { buildCompactionList } from '../src/features/compaction/compaction.ts';

const say = (role: 'user' | 'assistant', text: string, extra: object = {}) => ({
  type: role,
  message: { role, content: [{ type: 'text', text }] },
  ...extra,
});
const result = (text: string) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] },
});
const call = (id: string, toolUseId: string) => ({
  type: 'assistant',
  message: {
    id,
    role: 'assistant',
    content: [{ type: 'tool_use', id: toolUseId, name: 'Read', input: {} }],
  },
});
const answer = (toolUseId: string, text: string) => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }],
  },
});
const blob = (text: string) => ({
  type: 'api-request-blob',
  message: { role: 'user', content: [{ type: 'text', text }] },
});
const boundary = (extra: object = {}) => ({
  type: 'system',
  subtype: 'compact_boundary',
  compactMetadata: { trigger: 'manual', ...extra },
});
const summary = (text: string) => ({
  type: 'user',
  isCompactSummary: true,
  message: { role: 'user', content: text },
});

const A = 'src/aaa/one-file.ts';
const B = 'src/bbb/two-file.ts';
const C = 'src/ccc/three-file.ts';
const D = 'src/ddd/four-file.ts';

const wait = () => new Promise<never>(() => undefined);
const context = { session: 'session-1', project: 'project-1' };

const conversation = (turns: number) =>
  Array.from({ length: turns }, (_, i) => [
    say('user', `ask ${i}`),
    say('assistant', `reply ${i}`),
  ]).flat();

const arithmetic = [
  result(`${A} ${B} ${C} ${D}`),
  say('user', 'carry on with the work'),
  boundary(),
  summary(`Worked on ${A} and ${C}`),
  result(B),
  say('assistant', `edited ${A} and ${B}`),
];

const realPoint = () => {
  const point = findPoints(arithmetic).find((p) => p.kind === 'real');
  if (!point) throw new Error('no real point');
  return point;
};

describe('findPoints', () => {
  it('places a real point at each compaction, starting after the previous summary', () => {
    const rows = [
      say('user', `look at ${A}`),
      say('assistant', 'ok'),
      boundary(),
      summary(`Only the summary names ${D}`),
      say('user', `now ${B}`),
      say('assistant', `done ${B}`),
      boundary(),
      summary('second'),
      say('assistant', `again ${B}`),
    ];
    const real = findPoints(rows).filter((point) => point.kind === 'real');
    expect(real).toHaveLength(2);
    expect(real[0]?.before.map((m) => m.text)).toEqual([`look at ${A}`, 'ok']);
    expect(real[1]?.before.map((m) => m.text)).toEqual([`now ${B}`, `done ${B}`]);
    expect([...(real[1]?.beforeNames ?? [])]).toEqual([B]);
    expect(real[0]?.after).toHaveLength(2);
    expect(real[0]?.summaryNames).toEqual(new Set([D]));
    expect(real[1]?.summaryNames).toEqual(new Set());
  });

  it('skips sidechain rows', () => {
    const rows = [
      say('user', 'start'),
      say('assistant', 'ok'),
      say('assistant', 'side', { isSidechain: true }),
      boundary(),
      say('assistant', 'after'),
    ];
    const real = findPoints(rows).find((point) => point.kind === 'real');
    expect(real?.before).toHaveLength(2);
  });

  it('cuts simulated points at 25, 50 and 75% just after an assistant message', () => {
    const rows = [...conversation(4), boundary(), say('assistant', 'later')];
    const simulated = findPoints(rows).filter((point) => point.kind === 'simulated');
    expect(simulated.map((point) => [point.where, point.before.length])).toEqual([
      ['25%', 2],
      ['50%', 4],
      ['75%', 6],
    ]);
    for (const point of simulated) expect(point.before.at(-1)?.role).toBe('assistant');
    expect(simulated[0]?.after).toHaveLength(6);
  });

  it('moves a cut that lands on a person message back to the assistant message before it', () => {
    const rows = [...conversation(4), say('user', 'five'), boundary()];
    const cuts = findPoints(rows)
      .filter((point) => point.kind === 'simulated')
      .map((point) => point.before.length);
    expect(cuts).toEqual([2, 4, 6]);

    const odd = [...conversation(2), say('user', 'three'), say('user', 'four'), boundary()];
    const at = findPoints(odd)
      .filter((point) => point.kind === 'simulated')
      .map((point) => point.before.at(-1)?.role);
    expect(at.every((role) => role === 'assistant')).toBe(true);
  });

  it('never cuts between a tool call and its result', () => {
    const rows = [
      say('user', 'one'),
      say('assistant', 'reply'),
      say('user', 'two'),
      call('m2', 't2'),
      answer('t2', 'out'),
      say('assistant', 'done'),
      say('user', 'three'),
      say('assistant', 'last'),
      boundary(),
    ];
    const cuts = findPoints(rows)
      .filter((point) => point.kind === 'simulated')
      .map((point) => point.before.length);
    expect(cuts).toEqual([2, 6]);
    const mid = findPoints(rows).find((point) => point.before.length === 5);
    expect(mid).toBeUndefined();
  });

  it('never cuts inside a response that spans several rows', () => {
    const same = (text: string) => ({
      type: 'assistant',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] },
    });
    const rows = [
      say('user', 'one'),
      same('first part'),
      same('second part'),
      say('user', 'two'),
      say('assistant', 'b'),
      say('user', 'three'),
      say('assistant', 'c'),
      say('user', 'four'),
      boundary(),
    ];
    const cuts = findPoints(rows)
      .filter((point) => point.kind === 'simulated')
      .map((point) => point.before.length);
    expect(cuts).toEqual([3, 5]);
  });

  it('ignores request blobs when finding names and rows', () => {
    const rows = [
      say('user', 'start on src/real/before.ts'),
      blob('src/only/in-blob-before.ts'),
      say('assistant', 'ok'),
      boundary(),
      blob('src/real/before.ts src/only/in-blob-before.ts'),
      say('assistant', 'src/real/before.ts src/only/in-blob-before.ts'),
    ];
    const point = findPoints(rows).find((p) => p.kind === 'real');
    expect([...(point?.beforeNames ?? [])]).toEqual(['src/real/before.ts']);
    expect(point?.after).toHaveLength(1);
    const { used, refetched } = usedAfter(point?.beforeNames ?? new Set(), point?.after ?? []);
    expect(used).toEqual(['src/real/before.ts']);
    expect(refetched).toEqual([]);
  });

  it('adds one simulated point to a session without a compaction once it passes 100,000 estimated tokens', () => {
    const big = 'x'.repeat(150_000);
    const rows = [
      say('user', big),
      say('assistant', 'a'),
      say('user', big),
      say('assistant', 'b'),
      say('user', 'last'),
      say('assistant', 'c'),
    ];
    const points = findPoints(rows);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ kind: 'simulated', where: 'over 100k' });
    expect(points[0]?.before).toHaveLength(4);
    expect(points[0]?.after).toHaveLength(2);
  });

  it('adds none to a session without a compaction that stays under 100,000 estimated tokens', () => {
    const rows = [say('user', 'x'.repeat(200_000)), say('assistant', 'a'), say('user', 'b')];
    expect(findPoints(rows)).toEqual([]);
  });
});

describe('usedAfter', () => {
  it('counts names the way losses does', () => {
    const rows = [
      result('src/kept/in-summary.ts src/lost/refetch.ts src/lost/forever.ts src/kept/verbatim.ts'),
      say('assistant', 'kept src/kept/verbatim.ts', { uuid: 'p1' }),
      boundary({ preTokens: 10, postTokens: 2, preservedMessages: { allUuids: ['p1'] } }),
      summary('Worked on src/kept/in-summary.ts'),
      result('src/kept/in-summary.ts src/kept/verbatim.ts'),
      say('assistant', 'src/kept/in-summary.ts src/lost/forever.ts src/kept/verbatim.ts'),
      result('src/lost/refetch.ts'),
      say('assistant', 'src/lost/refetch.ts src/lost/forever.ts src/never/before.ts'),
    ];
    const loss = losses(rows)[0];
    const point = findPoints(rows).find((p) => p.kind === 'real');
    const { used, refetched } = usedAfter(
      point?.beforeNames ?? new Set(),
      point?.after ?? [],
      point?.heldNames,
    );
    expect(used).toHaveLength(loss?.usedFromBefore ?? -1);
    expect(refetched).toHaveLength(loss?.refetched ?? -1);
    expect(used.filter((name) => point?.summaryNames?.has(name))).toHaveLength(
      loss?.inSummary ?? -1,
    );
    expect(refetched).toEqual(['src/lost/refetch.ts']);
  });
});

describe('score and listAt', () => {
  it('counts kept-used, noise and refetches avoided', () => {
    const scored = score([A, B, C, D], new Set([A, B, 'other']), new Set([B, 'other']));
    expect(scored).toMatchObject({ listed: 4, keptUsed: 2, unused: 2, refetchesAvoided: 1 });
  });

  it('leaves refetches out when none are scored', () => {
    expect(score([A], new Set([A])).refetchesAvoided).toBeUndefined();
  });

  it('keeps protected names whatever the probabilities', () => {
    const candidates = [
      { name: A, protected: true },
      { name: B, protected: false },
    ] as never;
    expect(listAt(candidates, new Map(), 0.5)).toEqual([A]);
  });
});

describe('replayPoint', () => {
  it('scores the rules list and the summary at a real point without asking', async () => {
    const row = await replayPoint(realPoint(), context, undefined, wait);
    expect([...row.used].sort()).toEqual([A, B]);
    expect(row.refetched).toEqual([B]);
    expect(row.summaryKeptUsed).toBe(1);
    expect([...row.rules.names].sort()).toEqual([A, B, C, D]);
    expect(row.rules).toMatchObject({ listed: 4, keptUsed: 2, unused: 2, refetchesAvoided: 1 });
    expect(row.model).toBeUndefined();
    expect(row.modelError).toBeUndefined();
  });

  const probabilities: Record<string, number> = { [A]: 0.9, [B]: 0.6, [C]: 0.4, [D]: 0.2 };
  const asker =
    (calls: unknown[]): Asker =>
    async (state) => {
      calls.push(state);
      const asked = (state as { candidates: { id: string; name: string }[] }).candidates;
      return {
        answers: Object.fromEntries(
          asked.map(({ id, name }) => [id, { noul: probabilities[name] ?? 0 }]),
        ),
        inputTokens: 10,
        requests: 1,
      };
    };

  it('lists per threshold from one request', async () => {
    const calls: unknown[] = [];
    const row = await replayPoint(realPoint(), context, asker(calls), wait);
    expect(calls).toHaveLength(1);
    const listed = (key: string) => [...(row.model?.[key]?.names ?? [])].sort();
    expect(listed('0.3')).toEqual([A, B, C]);
    expect(listed('0.5')).toEqual([A, B]);
    expect(listed('0.7')).toEqual([A]);
    expect(row.model?.['0.3']).toMatchObject({ listed: 3, keptUsed: 2, unused: 1 });
    expect(row.model?.['0.5']).toMatchObject({ listed: 2, keptUsed: 2, refetchesAvoided: 1 });
    expect(row.model?.['0.7']).toMatchObject({ listed: 1, keptUsed: 1, refetchesAvoided: 0 });
  });

  it('asks once per point and no more', async () => {
    const calls: unknown[] = [];
    const rows = [
      result(`${A} ${B} ${C}`),
      ...conversation(4),
      boundary(),
      say('assistant', 'later'),
    ];
    const out = await replaySession(rows, context, asker(calls), wait);
    expect(out).toHaveLength(findPoints(rows).length);
    expect(out.length).toBeGreaterThan(1);
    expect(calls).toHaveLength(out.length);
  });

  it('re-derives the 0.5 list as buildCompactionList builds it, in order', async () => {
    const rows = [
      result(`${A} ${B} ${C}`),
      say('user', `look at ${D}`),
      boundary(),
      say('assistant', `${A} ${B} ${C} ${D}`),
    ];
    const point = findPoints(rows).find((p) => p.kind === 'real');
    if (!point) throw new Error('no real point');
    const row = await replayPoint(point, context, asker([]), wait);
    const own = await buildCompactionList(point.before, asker([]), 5000, wait);
    const names = own.listed.map((entry) => entry.name);
    expect(names).toEqual([D, B, A]);
    expect(row.model?.['0.5']?.names).toEqual(names);
    expect(row.model?.['0.3']?.names).toEqual([D, C, B, A]);
    expect(row.model?.['0.7']?.names).toEqual([D, A]);
  });

  it('cuts the list to the budget, protected names first', () => {
    const long = (i: number) => `src/long/${String(i).padStart(10, '0')}.ts`;
    const candidates = [
      { name: 'src/prot/protected.ts', protected: true },
      ...[1, 2, 3, 4].map((i) => ({ name: long(i), protected: false })),
    ] as never;
    const all = new Map([1, 2, 3, 4].map((i) => [long(i), 0.9]));
    const budget = 'src/prot/protected.ts'.length + 1 + long(1).length;
    expect(listAt(candidates, all, 0.5, budget)).toEqual(['src/prot/protected.ts', long(1)]);
    expect(listAt(candidates, all, 0.5, budget - 1)).toEqual(['src/prot/protected.ts']);
  });

  it('sends only the allowed state, at most 60 candidates, with the key scrubbed', async () => {
    const key = 'plainkey0123456789abcdefXYZ';
    const many = Array.from({ length: 70 }, (_, i) => `src/gen/file-${i}.ts`).join(' ');
    const rows = [
      result(`${many} token=${key}`),
      say('user', 'carry on with the work'),
      say('assistant', 'working'),
      boundary(),
      say('assistant', 'src/gen/file-1.ts'),
    ];
    const point = findPoints(rows).find((p) => p.kind === 'real');
    if (!point) throw new Error('no real point');
    const sent: { state: Record<string, unknown>; questions: Record<string, unknown> }[] = [];
    const spy: Asker = async (state, questions) => {
      sent.push({ state: state as Record<string, unknown>, questions });
      return { answers: {}, inputTokens: 0, requests: 1 };
    };
    await replayPoint(point, context, spy, wait, [key]);
    expect(sent).toHaveLength(1);
    const { state, questions } = sent[0] ?? { state: {}, questions: {} };
    expect(Object.keys(state).sort()).toEqual(['candidates', 'last_agent_message', 'user_request']);
    const candidates = state['candidates'] as unknown[];
    expect(candidates.length).toBeLessThanOrEqual(60);
    expect(Object.keys(questions)).toHaveLength(candidates.length);
    expect(JSON.stringify(state)).not.toContain(key);
  });

  it('relies on the key being passed as a secret, since the redactor alone keeps it', async () => {
    const key = 'plainkey0123456789abcdefXYZ';
    const rows = [
      result(`src/gen/other_name1.ts ${key}`),
      say('user', 'carry on with the work'),
      say('assistant', 'working'),
      boundary(),
      say('assistant', 'src/gen/other_name1.ts'),
    ];
    const point = findPoints(rows).find((p) => p.kind === 'real');
    if (!point) throw new Error('no real point');
    const sent: unknown[] = [];
    const spy: Asker = async (state) => {
      sent.push(state);
      return { answers: {}, inputTokens: 0, requests: 1 };
    };
    await replayPoint(point, context, spy, wait);
    expect(JSON.stringify(sent)).toContain(key);
  });

  it('records a failed request and leaves the model lists out', async () => {
    const failing: Asker = async () => {
      throw new Error('down');
    };
    const row = await replayPoint(realPoint(), context, failing, wait);
    expect(row.modelError).toBe('error');
    expect(row.model).toBeUndefined();
  });
});

describe('askerFor', () => {
  it('builds no asker and reads no key without --ask', () => {
    const env = new Proxy(
      {},
      {
        get() {
          throw new Error('read the environment');
        },
      },
    );
    expect(askerFor(false, undefined, env)).toEqual({ apiKey: '' });
  });

  it('needs the key with --ask', () => {
    expect(() => askerFor(true, undefined, {})).toThrow('--ask needs');
  });
});

describe('render', () => {
  it('totals the rules over the same points as the model and says how many sessions were scanned', async () => {
    const answered = await replayPoint(
      realPoint(),
      context,
      async () => ({ answers: {}, inputTokens: 0, requests: 1 }),
      wait,
    );
    const failed = await replayPoint(
      realPoint(),
      context,
      async () => {
        throw new Error('down');
      },
      wait,
    );
    const text = render([answered, failed], 7);
    expect(text).toContain('Sessions scanned: 7.');
    expect(text).toContain('rules, same 1');
    expect(text).toMatch(/rules {18}listed 8/);
  });

  it('prints counts without names and says what was not run', async () => {
    const row = await replayPoint(realPoint(), context, undefined, wait);
    const text = render([row]);
    for (const hidden of [A, B, C, D, context.session, context.project]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toContain('Sessions with at least one point: 1. Points: 1 real, 0 simulated.');
    expect(text).toContain('not run');
    expect(text).toContain('Limits');
    expect(text).toContain('a proxy');
    expect(text).toContain(
      'rules                  listed 4, kept-used 2 (100% of used), noise 50%',
    );
  });
});

describe('on top of the summary', () => {
  it('counts used names the list adds that the summary lacked, and their characters', () => {
    const scored = score(
      ['src/in/summary_a.ts', 'src/added/used_b.ts', 'src/added/unused_c.ts'],
      new Set(['src/in/summary_a.ts', 'src/added/used_b.ts']),
      undefined,
      new Set(['src/in/summary_a.ts']),
    );
    expect(scored.addedUsed).toBe(1);
    expect(scored.addedChars).toBe(
      'src/added/used_b.ts'.length + 1 + 'src/added/unused_c.ts'.length + 1,
    );
  });

  it('rescores saved rules and model lists against the summary, with no request', async () => {
    const point = realPoint();
    const row = await replayPoint(point, context, undefined, wait);
    const listed = (names: string[]) => ({ listed: names.length, keptUsed: 0, unused: 0, names });
    const saved = { ...row, rules: listed([A, B, D]), model: { '0.5': listed([B]) } };
    const again = rescore(saved, [point]);
    expect(again?.used.sort()).toEqual([A, B].sort());
    expect(again?.summaryKeptUsed).toBe(1);
    expect(again?.rules).toMatchObject({
      keptUsed: 2,
      unused: 1,
      addedUsed: 1,
      addedChars: B.length + 1 + D.length + 1,
    });
    expect(again?.model?.['0.5']).toMatchObject({
      keptUsed: 1,
      addedUsed: 1,
      addedChars: B.length + 1,
    });
    expect(rescore({ ...saved, messages: saved.messages + 1 }, [point])).toBeUndefined();
  });
});
