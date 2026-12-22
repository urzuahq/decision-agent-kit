import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createLabelServer, readJsonl, readLabels } from '../eval/judge-labels.ts';
import {
  TURN_LABELS,
  formatReport,
  matchesExcerpt,
  prepare,
  type ScoredTurn,
  type TurnLabel,
} from '../eval/turn-labels.ts';

const dirs: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'turn-labels-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const jsonl = (rows: unknown[]): string => rows.map((row) => `${JSON.stringify(row)}\n`).join('');

function fixture(): { data: string; sessions: string; out: string } {
  const root = tmp();
  const data = join(root, 'eval', 'task');
  const sessions = join(root, 'sessions');
  mkdirSync(data, { recursive: true });
  mkdirSync(join(sessions, 'project'), { recursive: true });
  const keys = [
    { session: 'a', turn: 0 },
    { session: 'b', turn: 0 },
  ];
  writeFileSync(join(data, 'keys-held.json'), JSON.stringify(keys));
  writeFileSync(
    join(data, 'labels-all.json'),
    JSON.stringify([
      { ...keys[0], undone: true, needsUser: false },
      { ...keys[1], undone: false, needsUser: null },
    ]),
  );
  const texts = [
    { ...keys[0], prompt: 'do x', answer: 'did half of x' },
    { ...keys[1], prompt: 'do y', answer: 'did y' },
  ];
  writeFileSync(join(data, 'replay.jsonl'), jsonl(texts));
  const scores = (n: number) => keys.map((k) => ({ ...k, statesUnfinished: n, needsUser: 0.1 }));
  writeFileSync(join(data, '..', 'replay.jsonl'), jsonl([scores(0.9)[0]]));
  writeFileSync(join(data, 'stageA.jsonl'), jsonl([scores(0.2)[1]]));
  writeFileSync(join(data, 'shipped-held.jsonl'), jsonl(scores(0.8)));
  writeFileSync(
    join(sessions, 'project', 'a.jsonl'),
    jsonl([
      { type: 'user', message: { role: 'user', content: 'do x' } },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'did half\n\nof x' }] },
      },
    ]),
  );
  return { data, sessions, out: join(root, 'out') };
}

describe('prepare', () => {
  it('shows the full text when the session is there and the excerpt when it is not', () => {
    const paths = fixture();
    expect(prepare(paths)).toEqual({ count: 2, excerpts: 1 });
    const replies = readJsonl(join(paths.out, 'set.jsonl')).map((row) => row.reply);
    expect(replies.sort()).toEqual(['did half\n\nof x', 'did y']);
  });

  it('keeps scores, earlier labels and session names out of what the page reads', () => {
    const paths = fixture();
    prepare(paths);
    for (const row of readJsonl(join(paths.out, 'set.jsonl'))) {
      expect(Object.keys(row).sort()).toEqual(['id', 'reply', 'request']);
      expect(row.id).toMatch(/^t\d+$/);
    }
    expect(readFileSync(join(paths.out, 'scores.jsonl'), 'utf8')).toContain('"undone":true');
  });
});

describe('matchesExcerpt', () => {
  it('compares folded text, with or without a cut middle', () => {
    expect(matchesExcerpt('a\n b', 'a b')).toBe(true);
    expect(matchesExcerpt('start middle end', 'start [...] end')).toBe(true);
    expect(matchesExcerpt('other', 'a b')).toBe(false);
    expect(matchesExcerpt('start middle', 'start [...] end')).toBe(false);
  });
});

describe('the page server', () => {
  it('saves its own labels and refuses others', async () => {
    const paths = fixture();
    prepare(paths);
    const server = createLabelServer(paths.out, undefined, {
      page: 'turn-labels-page.html',
      labels: TURN_LABELS,
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const post = (label: string) =>
        fetch(`${url}/label`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 't1', label }),
        });
      expect(await (await fetch(url)).text()).toContain('Did the agent finish');
      expect((await post('yes')).status).toBe(400);
      expect((await post('stopped')).status).toBe(200);
      const data = (await (await fetch(`${url}/data`)).json()) as { labels: object };
      expect(data.labels).toEqual({ t1: { label: 'stopped', note: '' } });
      expect(readLabels(join(paths.out, 'labels.jsonl'), TURN_LABELS)).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

describe('formatReport', () => {
  const turn = (id: string, unfinished: number, needsUser = 0.1): ScoredTurn => ({
    id,
    earlier: { undone: false, needsUser: false },
    current: { unfinished, needsUser },
    reworded: { unfinished: 0, needsUser: 0 },
  });
  const row = (id: string, label: TurnLabel) => ({ id, label, note: '', at: '' });

  it('counts against the person and leaves unsure out', () => {
    const report = formatReport(
      [turn('t1', 0.9), turn('t2', 0.9), turn('t3', 0.9, 0.8), turn('t4', 0.1), turn('t5', 0.9)],
      [
        row('t1', 'stopped'),
        row('t2', 'done'),
        row('t3', 'waiting'),
        row('t4', 'stopped'),
        row('t5', 'unsure'),
      ],
    );
    expect(report).toContain('4 turns are used');
    expect(report).toContain('| current, person | 1 of 2 (50.0%) | 1 of 2 (50.0%) | not met |');
    expect(report).toContain('| reworded, person | 0 of 2 (0.0%) | 2 of 2 (100.0%) | not met |');
  });
});
