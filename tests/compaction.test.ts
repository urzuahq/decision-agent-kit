import { describe, expect, it } from 'vitest';

import { names } from '../src/core/names.ts';
import type { Message } from '../src/core/transcript.ts';
import {
  buildCompactionList,
  collectCandidates,
  compactionBlock,
  DEFAULT_COMPACTION_OPTIONS,
  shadowCompaction,
  withinBudget,
  withList,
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

  it('leaves out a random string and keeps a commit id and a hashed path', () => {
    const key = ['q7Rk2Zp9', 'Xv4Tn8Lw', '3Bs6Hd1M', 'y5Jc0Gf7', 'Ua2Ee9'].join('');
    const path = `src/out/index-${'c0ffee12'.repeat(4)}.ts`;
    const commit = 'c0ffee12'.repeat(5);
    const found = collectCandidates([
      user('go'),
      ...call('Edit', { file_path: path }),
      ...call('Bash', {}, `wrote src/keys/${key}.ts at ${commit}`),
    ]);
    const names = found.map((c) => c.name);
    expect(names.join(' ')).not.toContain(key);
    expect(names).toContain(path);
    expect(names).toContain(commit);
  });

  it('leaves out a known key that a pattern would only match in part', () => {
    const tail = ['q7Rk2Zp9', 'Xv4Tn8Lw', '3Bs6Hd1M', 'y5Jc0Gf7', 'Ua2Ee9'].join('');
    const key = `src/made-up.${tail}`;
    const found = collectCandidates([user('go'), ...call('Bash', {}, `see ${key}`)], undefined, [
      key,
    ]);
    expect(JSON.stringify(found)).not.toContain('made-up');
  });
});

describe('withinBudget', () => {
  it('counts one newline between names', () => {
    expect(withinBudget(['aaaa', 'bbbb', 'cccc'], 9)).toEqual(['aaaa', 'bbbb']);
    expect(withinBudget(['aaaa', 'bbbb', 'cccc'], 14)).toEqual(['aaaa', 'bbbb', 'cccc']);
  });
});

describe('buildCompactionList', () => {
  it('lists protected names first, then the rest newest first', () => {
    const built = buildCompactionList(base);
    const protectedCount = built.listed.filter((e) => e.protected).length;
    expect(protectedCount).toBe(3);
    expect(built.listed.slice(0, protectedCount).every((e) => e.protected)).toBe(true);
    const rest = built.listed.slice(protectedCount).map((e) => e.name);
    expect(rest[0]).toBe('src/delta/found_it.ts');
    expect(rest).toContain('src/beta/reader.ts');
    expect(built.listed.every((e) => !('p' in e))).toBe(true);
  });

  it('cuts to the budget and never cuts a protected name for another', () => {
    const protectedPaths = ['src/p/one_protected.ts', 'src/p/two_protected.ts'];
    const messages = [
      ...call('Edit', { file_path: protectedPaths[0] }),
      ...call('Edit', { file_path: protectedPaths[1] }),
      ...call('Bash', {}, 'newer_pick_a1'),
    ];
    const cost = protectedPaths[0]!.length + 1 + protectedPaths[1]!.length;
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: cost + 5 };
    const built = buildCompactionList(messages, options);
    expect(built.listed.map((e) => e.name).sort()).toEqual([...protectedPaths].sort());
    const roomy = { ...options, budgetChars: cost + 1 + 'newer_pick_a1'.length };
    expect(buildCompactionList(messages, roomy).listed.map((e) => e.name)).toEqual([
      'src/p/two_protected.ts',
      'src/p/one_protected.ts',
      'newer_pick_a1',
    ]);
  });

  it('fills the budget with the rest after the protected names, newest first', () => {
    const messages = [
      user('see protected_name_aaa'),
      ...call('Bash', {}, 'older_pick_name_1'),
      ...call('Bash', {}, 'newer_pick_name_2'),
    ];
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: 21 + 1 + 17 };
    const built = buildCompactionList(messages, options);
    expect(built.listed.map((e) => e.name)).toEqual(['protected_name_aaa', 'newer_pick_name_2']);
  });

  it('keeps the most recently seen protected names when they alone overflow', () => {
    const messages = [
      ...call('Write', { file_path: 'old_protected_name_a' }),
      ...call('Write', { file_path: 'middle_protected_b' }),
      ...call('Write', { file_path: 'newest_protected_cc' }),
    ];
    const options = { ...DEFAULT_COMPACTION_OPTIONS, budgetChars: 19 + 1 + 18 };
    const built = buildCompactionList(messages, options);
    expect(built.listed.map((e) => e.name)).toEqual(['newest_protected_cc', 'middle_protected_b']);
    expect(built.listed.every((e) => e.protected)).toBe(true);
  });

  it('never exceeds the default 2,000 character budget', () => {
    const results = Array.from(
      { length: 300 },
      (_v, i) => `a_fairly_long_name_${String(i).padStart(4, '0')}`,
    );
    const messages = [user('go'), ...results.flatMap((name) => call('Bash', {}, name))];
    const built = buildCompactionList(messages);
    expect(built.listed.map((e) => e.name).join('\n').length).toBeLessThanOrEqual(2000);
    expect(built.listed[0]?.name).toBe('a_fairly_long_name_0299');
  });

  it('orders by most recently seen, then most often seen', () => {
    const messages = [
      user('go'),
      ...call('Bash', {}, 'often_seen_name_1'),
      ...call('Bash', {}, 'often_seen_name_1 once_seen_name_22'),
      ...call('Bash', {}, 'last_seen_name_333'),
    ];
    const order = buildCompactionList(messages).listed.map((e) => e.name);
    expect(order.indexOf('last_seen_name_333')).toBeLessThan(order.indexOf('often_seen_name_1'));
    expect(order.indexOf('often_seen_name_1')).toBeLessThan(order.indexOf('once_seen_name_22'));
  });

  it('leaves out a name that holds a given secret', () => {
    const secret = 'topsecret_value_12345';
    const messages = [user('go'), ...call('Bash', {}, `token ${secret} and plain_name_here_1`)];
    const listed = buildCompactionList(messages, DEFAULT_COMPACTION_OPTIONS, [secret]).listed;
    expect(listed.map((e) => e.name)).not.toContain(secret);
    expect(JSON.stringify(listed)).not.toContain(secret);
  });
});

describe('shadowCompaction', () => {
  it('records names and counts, never text', () => {
    let clock = 1_000;
    const summaryText = 'Summary mentions src/alpha/parser.ts and src/delta/found_it.ts only';
    const entry = shadowCompaction({
      trigger: 'manual',
      messages: base,
      summaryMessages: [user(summaryText)],
      tokensBefore: 200_000,
      tokensAfter: 12_000,
      now: () => (clock += 5),
    });
    expect(entry).toMatchObject({
      feature: 'compaction',
      mode: 'shadow',
      trigger: 'manual',
      tokensBefore: 200_000,
      tokensAfter: 12_000,
      protected: 3,
      inSummary: 2,
      summaryChars: summaryText.length,
    });
    expect(entry.candidates).toBe(6);
    expect(entry.ms).toBe(5);
    expect(new Date(entry.at as string).toISOString()).toBe(entry.at);
    for (const key of ['source', 'requestChars', 'inputTokens', 'error']) {
      expect(entry).not.toHaveProperty(key);
    }
    const text = JSON.stringify(entry);
    expect(text).not.toContain('Summary mentions');
    expect(text).not.toContain('grep delta_function_name');
    expect(text).not.toContain('please fix');
  });

  it('records the summary length as the total over its messages', () => {
    const entry = shadowCompaction({
      trigger: 'auto',
      messages: base,
      summaryMessages: [user('abcde'), assistant('fghijkl')],
    });
    expect(entry.summaryChars).toBe(12);
    expect(
      shadowCompaction({ trigger: 'auto', messages: base, summaryMessages: [] }).summaryChars,
    ).toBe(0);
  });

  it('counts a listed name in the summary only as a whole name', () => {
    const entry = shadowCompaction({
      trigger: 'manual',
      messages: [...call('Edit', { file_path: 'a.ts' }), ...call('Edit', { file_path: 'b.ts' })],
      summaryMessages: [user('changed data.ts and a.tsx, then b.ts.')],
    });
    expect(entry.inSummary).toBe(1);
  });

  it('counts only listed names found in the summary', () => {
    const entry = shadowCompaction({
      trigger: 'auto',
      messages: base,
      summaryMessages: [assistant('only src/beta/reader.ts is here')],
    });
    expect(entry.inSummary).toBe(1);
    expect(entry).not.toHaveProperty('tokensBefore');
  });
});

describe('the list given to the summarizer', () => {
  const block = compactionBlock([{ name: 'src/a/one.ts' }, { name: 'two_names_here' }]);

  it('is one heading line, then one name per line', () => {
    expect(block).toBe(
      'Keep each of these strings exactly as written somewhere in the summary:\nsrc/a/one.ts\ntwo_names_here',
    );
  });

  it("follows the person's text, unchanged, after a blank line", () => {
    expect(withList(' keep the plan \n', block)).toBe(` keep the plan \n\n\n${block}`);
    expect(withList(undefined, block)).toBe(block);
    expect(withList(' \n\t', block)).toBe(block);
  });

  it('counts the newlines between names and not the heading line against the budget', () => {
    const names = ['a'.repeat(999), 'b'.repeat(1000), 'c'];
    expect(withinBudget(names, DEFAULT_COMPACTION_OPTIONS.budgetChars)).toEqual(names.slice(0, 2));
  });
});
