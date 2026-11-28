import { describe, expect, it } from 'vitest';

import { names } from '../src/core/names.ts';
import type { Message } from '../src/core/transcript.ts';
import { DecisionError, type Asker, type Question } from '../src/decision/client.ts';
import {
  buildCompactionList,
  collectCandidates,
  DEFAULT_COMPACTION_OPTIONS,
  shadowCompaction,
  withinBudget,
} from '../src/features/compaction/compaction.ts';

let nextId = 0;

function user(text: string): Message {
  return { role: 'user', text, toolUses: [] };
}

function assistant(text: string): Message {
  return { role: 'assistant', text, toolUses: [] };
}

function call(tool: string, input: Record<string, unknown>, result = 'ok'): Message[] {
  const id = `t${++nextId}`;
  return [
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: id, tool, input }] },
    {
      role: 'user',
      text: '',
      toolUses: [],
      toolResults: [{ tool_use_id: id, text: result, isError: false }],
    },
  ];
}

type State = {
  user_request: string;
  last_agent_message: string;
  candidates: { id: string; name: string; context: string }[];
};
type Seen = { state: State; questions: Record<string, Question> };

const never = () => new Promise<never>(() => undefined);
const immediately = async () => undefined;

function fakeAsker(answer: (name: string) => number | undefined = () => 0.9): {
  ask: Asker;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const ask: Asker = async (state, questions) => {
    const sent = state as State;
    seen.push({ state: sent, questions });
    const byId = new Map<string, string>(sent.candidates.map((c) => [c.id, c.name]));
    const answers: Record<string, { noul?: number }> = {};
    for (const id of Object.keys(questions)) {
      const p = answer(byId.get(id) ?? '');
      if (p !== undefined) answers[id] = { noul: p };
    }
    return { answers, inputTokens: 123, requests: 1 };
  };
  return { ask, seen };
}

const base = [
  user('please fix src/alpha/parser.ts and keep running_tests_flag'),
  ...call('Read', { file_path: 'src/beta/reader.ts' }, 'opened src/beta/reader.ts fine'),
  ...call('Edit', { file_path: 'src/gamma/editor.ts', old_string: 'a', new_string: 'b' }),
  ...call('Bash', { command: 'grep delta_function_name src/' }, 'src/delta/found_it.ts'),
  assistant('done with the first part'),
];

describe('names', () => {
  it('drops a sentence-ending full stop or colon', () => {
    expect(names('Edited src/a/long_path.ts. It worked successfully. See config_file_v2:')).toEqual(
      ['src/a/long_path.ts', 'config_file_v2'],
    );
    expect(names('abcdefghij1. short')).toEqual([]);
    expect(names('read src/a/long_path.ts then src/a/long_path.ts.')).toEqual([
      'src/a/long_path.ts',
    ]);
  });

  it('keeps identifier-like strings of 12 or more characters', () => {
    expect(names('see src/a/long_path.ts and short and 0123456789abcdef plain')).toEqual([
      'src/a/long_path.ts',
      '0123456789abcdef',
    ]);
  });
});

describe('collectCandidates', () => {
  it('takes names from the person, tool inputs and tool results, with last seen and count', () => {
    const found = collectCandidates(base);
    const byName = new Map(found.map((c) => [c.name, c]));
    expect(byName.get('src/alpha/parser.ts')?.protected).toBe(true);
    expect(byName.get('running_tests_flag')?.protected).toBe(true);
    expect(byName.get('src/beta/reader.ts')).toMatchObject({ count: 2, protected: false });
    expect(byName.get('src/delta/found_it.ts')?.lastSeen).toBe(6);
    expect(byName.get('delta_function_name')?.context).toContain('grep delta_function_name');
  });

  it('protects file paths the agent edited, even short ones', () => {
    const messages = [user('go'), ...call('Write', { file_path: 'a.ts', content: 'x' })];
    const found = collectCandidates(messages);
    expect(found.find((c) => c.name === 'a.ts')?.protected).toBe(true);
    const notEdited = collectCandidates([user('go'), ...call('Read', { file_path: 'a.ts' })]);
    expect(notEdited.find((c) => c.name === 'a.ts')).toBeUndefined();
  });

  it('protects paths edited through each edit tool', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      const found = collectCandidates(call(tool, { file_path: `src/${tool}/target.ts` }));
      expect(found.find((c) => c.name === `src/${tool}/target.ts`)?.protected).toBe(true);
    }
    const notebook = collectCandidates(
      call('NotebookEdit', { notebook_path: 'nb/analysis.ipynb' }),
    );
    expect(notebook.find((c) => c.name === 'nb/analysis.ipynb')?.protected).toBe(true);
  });

  it('does not protect names in tool results that mention the person', () => {
    const found = collectCandidates([user('hello'), ...call('Bash', {}, 'src/from/output.ts')]);
    expect(found.find((c) => c.name === 'src/from/output.ts')?.protected).toBe(false);
  });

  it('does not take names from harness reminders in the person message', () => {
    const found = collectCandidates([
      user('fix src/asked/about.ts <system-reminder>see docs/reminder/only.md</system-reminder>'),
    ]);
    expect(found.map((c) => c.name)).toEqual(['src/asked/about.ts']);
  });

  it('limits context to 200 characters around the last appearance', () => {
    const padding = 'x '.repeat(300);
    const text = `${padding}target_name_here ${padding}`;
    const found = collectCandidates([user(text), ...call('Bash', {}, text)]);
    const context = found.find((c) => c.name === 'target_name_here')?.context ?? '';
    expect(context.length).toBeLessThanOrEqual(200);
    expect(context).toContain('target_name_here');
  });

  it('lists names from earlier person messages without protecting them', () => {
    const messages = [
      user('Summary: worked on src/old/before_summary.ts'),
      user('current work on src/now/current.ts'),
    ];
    const found = collectCandidates(messages);
    expect(found.map((c) => c.name)).toContain('src/old/before_summary.ts');
    expect(found.find((c) => c.name === 'src/old/before_summary.ts')?.protected).toBe(false);
  });

  it('protects names only from the person message that is the current request', () => {
    const found = collectCandidates([
      user('earlier src/older/ask.ts'),
      ...call('Read', {}, 'ok'),
      user('now src/current/ask.ts <system-reminder>only a reminder</system-reminder>'),
      user('<system-reminder>reminder only, src/hidden/one.ts</system-reminder>'),
    ]);
    const byName = new Map(found.map((c) => [c.name, c.protected]));
    expect(byName.get('src/current/ask.ts')).toBe(true);
    expect(byName.get('src/older/ask.ts')).toBe(false);
    expect(byName.has('src/hidden/one.ts')).toBe(false);
  });

  it('protects an edited path longer than the context limit', () => {
    const path = `src/${'deep/'.repeat(50)}file.ts`;
    const found = collectCandidates(call('Edit', { file_path: path }));
    expect(found.find((c) => c.name === path)?.protected).toBe(true);
  });

  it('leaves out names that redaction would change', () => {
    const key = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const found = collectCandidates([user('go'), ...call('Bash', {}, `token ${key}`)]);
    expect(found.map((c) => c.name)).not.toContain(key);
  });
});

describe('withinBudget', () => {
  it('counts one newline between names', () => {
    expect(withinBudget(['aaaa', 'bbbb', 'cccc'], 9)).toEqual(['aaaa', 'bbbb']);
    expect(withinBudget(['aaaa', 'bbbb', 'cccc'], 14)).toEqual(['aaaa', 'bbbb', 'cccc']);
  });
});

describe('buildCompactionList', () => {
  it('asks one noul question per unprotected candidate and lists those at the threshold', async () => {
    const { ask, seen } = fakeAsker((name) => (name.includes('beta') ? 0.5 : 0.49));
    const built = await buildCompactionList(base, ask, 1000, never);
    expect(seen).toHaveLength(1);
    const ids = Object.keys(seen[0]!.questions);
    expect(ids).toHaveLength(seen[0]!.state.candidates.length);
    expect(Object.values(seen[0]!.questions).every((q) => q.type === 'noul')).toBe(true);
    expect(built.source).toBe('model');
    expect(built.inputTokens).toBe(123);
    const listed = built.listed.map((e) => e.name);
    expect(listed).toContain('src/beta/reader.ts');
    expect(listed).not.toContain('src/delta/found_it.ts');
    expect(built.listed.find((e) => e.name === 'src/beta/reader.ts')?.p).toBe(0.5);
  });

  it('sends only unprotected candidates', async () => {
    const { ask, seen } = fakeAsker();
    await buildCompactionList(base, ask, 1000, never);
    const sent = seen[0]!.state.candidates.map((c: { name: string }) => c.name);
    expect(sent).not.toContain('src/alpha/parser.ts');
    expect(sent).not.toContain('src/gamma/editor.ts');
  });

  it('lists protected names whatever the model says, first, then picks newest first', async () => {
    const { ask } = fakeAsker(() => 0.9);
    const built = await buildCompactionList(base, ask, 1000, never);
    const names = built.listed.map((e) => e.name);
    const protectedCount = built.listed.filter((e) => e.protected).length;
    expect(protectedCount).toBe(3);
    expect(built.listed.slice(0, protectedCount).every((e) => e.protected)).toBe(true);
    expect(names).toContain('src/gamma/editor.ts');
    const picks = built.listed.slice(protectedCount).map((e) => e.name);
    expect(picks[0]).toBe('src/delta/found_it.ts');
  });

  it('caps the request at 60 candidates, newest first', async () => {
    const results = Array.from(
      { length: 100 },
      (_v, i) => `item_number_${String(i).padStart(3, '0')}`,
    );
    const messages = [user('go'), ...results.flatMap((name) => call('Bash', {}, name))];
    const { ask, seen } = fakeAsker();
    const built = await buildCompactionList(messages, ask, 1000, never);
    const sent: string[] = seen[0]!.state.candidates.map((c: { name: string }) => c.name);
    expect(sent).toHaveLength(60);
    expect(Object.keys(seen[0]!.questions)).toHaveLength(60);
    expect(sent[0]).toBe('item_number_099');
    expect(sent).not.toContain('item_number_000');
    expect(built.listed.map((e) => e.name)).not.toContain('item_number_000');
  });

  it('redacts what is sent', async () => {
    const key = 'sk-abcdefghijklmnopqrstuvwxyz0123456789';
    const messages = [
      user(`my request mentions ${key} here`),
      ...call('Bash', {}, `run output_file_name.log with ${key} and API_TOKEN=supersecretvalue1`),
      assistant(`I used ${key}`),
    ];
    const { ask, seen } = fakeAsker();
    await buildCompactionList(messages, ask, 1000, never);
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toContain(key);
    expect(sent).not.toContain('supersecretvalue1');
    expect(sent).toContain('output_file_name.log');
  });

  it('redacts before cutting the request to length', async () => {
    const secret = `sk-${'k'.repeat(40)}`;
    const messages = [
      ...call('Bash', {}, 'some_candidate_x1'),
      user(`${'x'.repeat(1000)} ${secret} ${'y'.repeat(560)}`),
      assistant(`${'a'.repeat(1000)} ${secret} ${'b'.repeat(560)}`),
    ];
    const { ask, seen } = fakeAsker();
    await buildCompactionList(messages, ask, 1000, never);
    expect(JSON.stringify(seen[0])).not.toContain('k'.repeat(20));
  });

  it('sends the person request without harness reminders', async () => {
    const messages = [
      ...call('Bash', {}, 'some_candidate_x1'),
      user('please do the thing <system-reminder>private reminder text</system-reminder>'),
      user('<system-reminder>another reminder</system-reminder>'),
    ];
    const { ask, seen } = fakeAsker();
    await buildCompactionList(messages, ask, 1000, never);
    expect(seen[0]?.state.user_request).toBe('please do the thing');
  });

  it('bounds the request near 16,000 characters', async () => {
    const long = 'word '.repeat(2000);
    const names = Array.from({ length: 80 }, (_v, i) => `${'n'.repeat(150)}_${i}`);
    const messages = [
      user(long),
      ...names.flatMap((name) =>
        call('Bash', {}, `${long.slice(0, 300)} ${name} ${long.slice(0, 300)}`),
      ),
      assistant(long),
    ];
    const { ask, seen } = fakeAsker();
    const built = await buildCompactionList(messages, ask, 1000, never);
    const state = seen[0]!.state;
    expect(JSON.stringify(state).length).toBeLessThanOrEqual(
      DEFAULT_COMPACTION_OPTIONS.requestChars,
    );
    expect(built.requestChars).toBe(JSON.stringify(state).length);
    expect(state.user_request.length).toBeLessThan(1700);
    expect(state.last_agent_message.length).toBeLessThan(1700);
    expect(state.candidates.length).toBeLessThanOrEqual(60);
    expect(Object.keys(seen[0]!.questions)).toHaveLength(state.candidates.length);
  });

  it('puts the last request and the last agent message in the state', async () => {
    const { ask, seen } = fakeAsker();
    await buildCompactionList(base, ask, 1000, never);
    expect(seen[0]!.state.user_request).toBe(
      'please fix src/alpha/parser.ts and keep running_tests_flag',
    );
    expect(seen[0]!.state.last_agent_message).toBe('done with the first part');
  });

  it('cuts to the budget, newest first, and never cuts protected for model picks', async () => {
    const protectedPaths = ['src/p/one_protected.ts', 'src/p/two_protected.ts'];
    const messages = [
      ...call('Edit', { file_path: protectedPaths[0] }),
      ...call('Edit', { file_path: protectedPaths[1] }),
      ...call('Bash', {}, 'newer_pick_a1'),
    ];
    const { ask } = fakeAsker();
    const cost = protectedPaths[0]!.length + 1 + protectedPaths[1]!.length;
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: cost + 5 };
    const built = await buildCompactionList(messages, ask, 1000, never, options);
    expect(built.listed.map((e) => e.name).sort()).toEqual([...protectedPaths].sort());
    const roomy = { ...options, budgetChars: cost + 1 + 'newer_pick_a1'.length };
    const all = await buildCompactionList(messages, ask, 1000, never, roomy);
    expect(all.listed.map((e) => e.name)).toEqual([
      'src/p/two_protected.ts',
      'src/p/one_protected.ts',
      'newer_pick_a1',
    ]);
  });

  it('fills the budget with picks after the protected names, newest first', async () => {
    const messages = [
      user('see protected_name_aaa'),
      ...call('Bash', {}, 'older_pick_name_1'),
      ...call('Bash', {}, 'newer_pick_name_2'),
    ];
    const { ask } = fakeAsker();
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: 21 + 1 + 17 };
    const built = await buildCompactionList(messages, ask, 1000, never, options);
    expect(built.listed.map((e) => e.name)).toEqual(['protected_name_aaa', 'newer_pick_name_2']);
  });

  it('keeps the most recently seen protected names when they alone overflow', async () => {
    const messages = [
      ...call('Write', { file_path: 'old_protected_name_a' }),
      ...call('Write', { file_path: 'middle_protected_b' }),
      ...call('Write', { file_path: 'newest_protected_cc' }),
    ];
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: 19 + 1 + 18 };
    const built = await buildCompactionList(messages, undefined, 1000, never, options);
    expect(built.listed.map((e) => e.name)).toEqual(['newest_protected_cc', 'middle_protected_b']);
    expect(built.listed.every((e) => e.protected)).toBe(true);
  });

  it('never exceeds the default 4,000 character budget', async () => {
    const results = Array.from(
      { length: 300 },
      (_v, i) => `a_fairly_long_name_${String(i).padStart(4, '0')}`,
    );
    const messages = [user('go'), ...results.flatMap((name) => call('Bash', {}, name))];
    const built = await buildCompactionList(messages, undefined, 1000, never);
    expect(built.listed.map((e) => e.name).join('\n').length).toBeLessThanOrEqual(4000);
    expect(built.listed[0]?.name).toBe('a_fairly_long_name_0299');
  });

  it('falls back to rules on error', async () => {
    const ask: Asker = async () => {
      throw new DecisionError(429, 'rate_limited', 'slow down');
    };
    const built = await buildCompactionList(base, ask, 1000, never);
    expect(built.source).toBe('rules');
    expect(built.error).toBe('rate_limited');
    expect(built.listed.map((e) => e.name)).toContain('src/delta/found_it.ts');
  });

  it('falls back to rules on timeout', async () => {
    const ask: Asker = () => new Promise(() => undefined);
    const built = await buildCompactionList(base, ask, 10, immediately);
    expect(built.source).toBe('rules');
    expect(built.error).toBe('timeout');
    expect(built.listed.length).toBeGreaterThan(3);
  });

  it('orders rules by most recently seen, then most often seen', async () => {
    const messages = [
      user('go'),
      ...call('Bash', {}, 'often_seen_name_1'),
      ...call('Bash', {}, 'often_seen_name_1 once_seen_name_22'),
      ...call('Bash', {}, 'last_seen_name_333'),
      ...call('Bash', {}, 'tied_name_with_two tied_name_with_one tied_name_with_two'),
    ];
    const built = await buildCompactionList(messages, undefined, 1000, never);
    const order = built.listed.map((e) => e.name);
    expect(order.indexOf('last_seen_name_333')).toBeLessThan(order.indexOf('often_seen_name_1'));
    expect(order.indexOf('often_seen_name_1')).toBeLessThan(order.indexOf('once_seen_name_22'));
  });

  it('sends nothing without an asker', async () => {
    const built = await buildCompactionList(base, undefined, 1000, never);
    expect(built.source).toBe('rules');
    expect(built.requestChars).toBe(0);
    expect(built.asked).toBe(0);
    expect(built.error).toBeUndefined();
    expect(built.listed.slice(0, 3).every((e) => e.protected)).toBe(true);
  });
});

describe('shadowCompaction', () => {
  it('records names and counts, never text', async () => {
    const { ask } = fakeAsker();
    let clock = 1_000;
    const entry = await shadowCompaction({
      trigger: 'manual',
      messages: base,
      summaryMessages: [
        user('Summary mentions src/alpha/parser.ts and src/delta/found_it.ts only'),
      ],
      tokensBefore: 200_000,
      tokensAfter: 12_000,
      ask,
      timeoutMs: 1000,
      sleep: never,
      now: () => (clock += 5),
    });
    expect(entry).toMatchObject({
      feature: 'compaction',
      mode: 'shadow',
      trigger: 'manual',
      tokensBefore: 200_000,
      tokensAfter: 12_000,
      source: 'model',
      protected: 3,
      inSummary: 2,
      inputTokens: 123,
    });
    expect(entry.candidates).toBe(6);
    expect(typeof entry.requestChars).toBe('number');
    expect(entry.ms).toBe(5);
    expect(new Date(entry.at as string).toISOString()).toBe(entry.at);
    const text = JSON.stringify(entry);
    expect(text).not.toContain('Summary mentions');
    expect(text).not.toContain('grep delta_function_name');
    expect(text).not.toContain('please fix');
    expect(entry.error).toBeUndefined();
  });

  it('counts a listed name in the summary only as a whole name', async () => {
    const entry = await shadowCompaction({
      trigger: 'manual',
      messages: [...call('Edit', { file_path: 'a.ts' }), ...call('Edit', { file_path: 'b.ts' })],
      summaryMessages: [user('changed data.ts and a.tsx, then b.ts.')],
      timeoutMs: 1000,
      sleep: never,
    });
    expect(entry.inSummary).toBe(1);
  });

  it('counts only listed names found in the summary', async () => {
    const entry = await shadowCompaction({
      trigger: 'auto',
      messages: base,
      summaryMessages: [assistant('only src/beta/reader.ts is here')],
      timeoutMs: 1000,
      sleep: never,
    });
    expect(entry.inSummary).toBe(1);
    expect(entry.source).toBe('rules');
    expect(entry.requestChars).toBe(0);
    expect(entry).not.toHaveProperty('tokensBefore');
  });

  it('records the error kind when the model fails', async () => {
    const ask: Asker = async () => {
      throw new Error('boom');
    };
    const entry = await shadowCompaction({
      trigger: 'auto',
      messages: base,
      summaryMessages: [],
      ask,
      timeoutMs: 1000,
      sleep: never,
    });
    expect(entry).toMatchObject({ source: 'rules', error: 'error' });
  });
});
