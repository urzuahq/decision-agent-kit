import { describe, expect, it } from 'vitest';

import { losses } from '../eval/compaction-losses.ts';
import {
  findPoints,
  render,
  replayPoint,
  replaySession,
  rescore,
  score,
  usedAfter,
} from '../eval/compaction-replay.ts';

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

describe('score', () => {
  it('counts kept-used, noise and refetches avoided', () => {
    const scored = score([A, B, C, D], new Set([A, B, 'other']), new Set([B, 'other']));
    expect(scored).toMatchObject({ listed: 4, keptUsed: 2, unused: 2, refetchesAvoided: 1 });
  });

  it('leaves refetches out when none are scored', () => {
    expect(score([A], new Set([A])).refetchesAvoided).toBeUndefined();
  });
});

describe('replayPoint', () => {
  it('scores the rules list and the summary at a real point', () => {
    const row = replayPoint(realPoint(), context);
    expect([...row.used].sort()).toEqual([A, B]);
    expect(row.refetched).toEqual([B]);
    expect(row.summaryKeptUsed).toBe(1);
    expect([...row.rules.names].sort()).toEqual([A, B, C, D]);
    expect(row.rules).toMatchObject({ listed: 4, keptUsed: 2, unused: 2, refetchesAvoided: 1 });
    expect(row.model).toBeUndefined();
    expect(row.modelError).toBeUndefined();
  });

  it('replays every point of a session by rules alone', () => {
    const rows = [
      result(`${A} ${B} ${C}`),
      ...conversation(4),
      boundary(),
      say('assistant', 'later'),
    ];
    const out = replaySession(rows, context);
    expect(out).toHaveLength(findPoints(rows).length);
    expect(out.length).toBeGreaterThan(1);
    expect(out.every((row) => row.model === undefined)).toBe(true);
  });

  it('scrubs a secret passed in from the names it lists', () => {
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
    expect(replayPoint(point, context).rules.names).toContain(key);
    expect(replayPoint(point, context, [key]).rules.names).not.toContain(key);
  });
});

describe('render', () => {
  it('totals the rules over the same points as the saved model lists and says how many sessions were scanned', () => {
    const row = replayPoint(realPoint(), context);
    const answered = { ...row, model: { '0.3': row.rules, '0.5': row.rules, '0.7': row.rules } };
    const failed = { ...row, modelError: 'error' };
    const text = render([answered, failed], 7);
    expect(text).toContain('Sessions scanned: 7.');
    expect(text).toContain('rules, same 1');
    expect(text).toMatch(/rules {18}listed 8/);
  });

  it('prints counts without names and says the model is not run', () => {
    const row = replayPoint(realPoint(), context);
    const text = render([row]);
    for (const hidden of [A, B, C, D, context.session, context.project]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toContain('Sessions with at least one point: 1. Points: 1 real, 0 simulated.');
    expect(text).toContain('not run');
    expect(text).toContain('evaluated in TASK-25');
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

  it('rescores saved rules and model lists against the summary', () => {
    const point = realPoint();
    const row = replayPoint(point, context);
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
