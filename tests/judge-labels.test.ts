import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ENOUGH,
  createLabelServer,
  formatScore,
  labellingOrder,
  prepare,
  readLabels,
  scoreFiles,
  scoreLabels,
  unlabelledChanges,
  type LabelRow,
  type Scored,
} from '../eval/judge-labels.ts';

const EVIDENCE = 'docs/evidence/TASK-36';
const dirs: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'judge-labels-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function score(id: string, value: number): Scored {
  return { id, score: value };
}

describe('labellingOrder', () => {
  const recorded = unlabelledChanges(EVIDENCE);
  const order = labellingOrder(recorded);
  const scoreOf = new Map(recorded.map((row) => [row.id, row.score]));

  it('covers the 73 recorded changes once each', () => {
    expect(recorded).toHaveLength(73);
    expect(order).toHaveLength(73);
    expect(new Set(order).size).toBe(73);
  });

  it('puts the 17 held changes and 17 let through in the first 34', () => {
    const first = order.slice(0, ENOUGH);
    expect(first.filter((id) => (scoreOf.get(id) as number) >= 0.5)).toHaveLength(17);
    expect(first.filter((id) => (scoreOf.get(id) as number) < 0.5)).toHaveLength(17);
    expect(order.slice(ENOUGH).every((id) => (scoreOf.get(id) as number) < 0.5)).toBe(true);
  });

  it('is the same for the same seed and different for another', () => {
    expect(labellingOrder(recorded)).toEqual(order);
    expect(labellingOrder(recorded, 1)).not.toEqual(order);
    expect(order.slice(0, 5)).toEqual(['#77', '#68', '#1', '#23', '#27']);
  });

  it('mixes the two groups instead of listing the held ones first', () => {
    const heldFirst = order.slice(0, 17).filter((id) => (scoreOf.get(id) as number) >= 0.5);
    expect(heldFirst.length).toBeGreaterThan(2);
    expect(heldFirst.length).toBeLessThan(15);
  });

  it('does not depend on the input order', () => {
    expect(labellingOrder([...recorded].reverse())).toEqual(order);
  });
});

function fixture(): { repo: string; evidence: string; out: string } {
  const root = tmp();
  const repo = join(root, 'repo');
  const evidence = join(root, 'evidence');
  mkdirSync(repo);
  mkdirSync(evidence);
  const run = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    }).trim();
  run('init', '-q', '-b', 'main');
  run('commit', '-q', '--allow-empty', '-m', 'root');
  const scores = [0.9, 0.7, 0.1, 0.2, 0.3, 0.4];
  const input: object[] = [];
  const output: object[] = [];
  const labels: object[] = [];
  scores.forEach((value, i) => {
    const id = `#${i + 1}`;
    writeFileSync(join(repo, `f${i}.txt`), `line ${i}\nAPI_TOKEN=abcdefgh12345678\n`);
    run('add', '-A');
    run('commit', '-q', '-m', `change ${i + 1} (${id})`);
    const head = run('rev-parse', 'HEAD');
    input.push({ id, base: `${head}~1`, head, class: 'routine', needs_person: false });
    output.push({ id, verdict: { score: value, threshold: 0.5 } });
    labels.push({ id, needs_person: false, why: [] });
  });
  labels.push({ id: '#99', needs_person: true, why: ['x'] });
  const lines = (rows: object[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  writeFileSync(join(evidence, 'replay-input.jsonl'), lines(input));
  writeFileSync(join(evidence, 'replay-output.jsonl'), lines(output));
  writeFileSync(join(evidence, 'labels-2607.jsonl'), lines(labels));
  return { repo, evidence, out: join(root, 'out') };
}

describe('prepare', () => {
  it('writes the unlabelled changes in order, with title, line counts and a redacted diff', () => {
    const { repo, evidence, out } = fixture();
    const { count, path } = prepare({ repo, evidence, out, groupSize: 2 });
    expect(count).toBe(6);
    const items = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(items.map((item) => item.id).sort()).toEqual(['#1', '#2', '#3', '#4', '#5', '#6']);
    const first = items[0] as { id: string; title: string; files: object[]; diff: string };
    expect(first.title).toBe(`change ${first.id.slice(1)} (${first.id})`);
    expect(first.files).toEqual([
      { path: `f${Number(first.id.slice(1)) - 1}.txt`, added: 2, removed: 0 },
    ]);
    expect(first.diff).toContain('API_TOKEN=[redacted:secret-assignment]');
    expect(first.diff).not.toContain('abcdefgh12345678');
    expect(items.slice(0, 4).map((item) => item.id)).toEqual(expect.arrayContaining(['#1', '#2']));
  });

  it('leaves no score or label in the set file', () => {
    const { repo, evidence, out } = fixture();
    const { path } = prepare({ repo, evidence, out, groupSize: 2 });
    const text = readFileSync(path, 'utf8');
    for (const word of ['score', 'verdict', 'threshold', 'needs_person', 'class', 'routine']) {
      expect(text).not.toContain(word);
    }
    for (const value of ['0.9', '0.7', '0.4']) expect(text).not.toContain(value);
    for (const line of text.trim().split('\n')) {
      expect(Object.keys(JSON.parse(line) as object).sort()).toEqual([
        'diff',
        'diffSectionsOmitted',
        'files',
        'filesOmitted',
        'id',
        'title',
      ]);
    }
  });
});

describe('label server', () => {
  async function started(): Promise<{ url: string; out: string; stop: () => Promise<void> }> {
    const { repo, evidence, out } = fixture();
    prepare({ repo, evidence, out, groupSize: 2 });
    const server = createLabelServer(out, () => new Date('2026-12-10T10:00:00.000Z'));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { address, port } = server.address() as AddressInfo;
    expect(address).toBe('127.0.0.1');
    return {
      url: `http://127.0.0.1:${port}`,
      out,
      stop: () => new Promise<void>((done) => server.close(() => done())),
    };
  }

  const post = (url: string, body: unknown, type = 'application/json'): Promise<Response> =>
    fetch(`${url}/label`, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: JSON.stringify(body),
    });

  it('serves the page and data without any score', async () => {
    const { url, stop } = await started();
    try {
      expect((await fetch(url)).status).toBe(200);
      const text = await (await fetch(`${url}/data`)).text();
      for (const word of ['score', 'verdict', 'threshold', 'needs_person', 'held']) {
        expect(text).not.toContain(word);
      }
      const data = JSON.parse(text) as { items: { id: string }[]; labels: object; enough: number };
      expect(data.items).toHaveLength(6);
      expect(data.labels).toEqual({});
      expect(data.enough).toBe(34);
    } finally {
      await stop();
    }
  });

  it('appends {id, label, note, at} and returns the latest label on resume', async () => {
    const { url, out, stop } = await started();
    try {
      expect((await post(url, { id: '#3', label: 'yes', note: '  touches CI  ' })).status).toBe(
        200,
      );
      expect((await post(url, { id: '#3', label: 'no', note: '' })).status).toBe(200);
      expect((await post(url, { id: '#4', label: 'unsure' })).status).toBe(200);
      const lines = readFileSync(join(out, 'labels.jsonl'), 'utf8').trim().split('\n');
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        { id: '#3', label: 'yes', note: 'touches CI', at: '2026-12-10T10:00:00.000Z' },
        { id: '#3', label: 'no', note: '', at: '2026-12-10T10:00:00.000Z' },
        { id: '#4', label: 'unsure', note: '', at: '2026-12-10T10:00:00.000Z' },
      ]);
      const data = (await (await fetch(`${url}/data`)).json()) as { labels: object };
      expect(data.labels).toEqual({
        '#3': { label: 'no', note: '' },
        '#4': { label: 'unsure', note: '' },
      });
    } finally {
      await stop();
    }
  });

  it('refuses unknown ids, bad labels and non-JSON posts', async () => {
    const { url, out, stop } = await started();
    try {
      expect((await post(url, { id: '#77', label: 'yes' })).status).toBe(400);
      expect((await post(url, { id: '#1', label: 'maybe' })).status).toBe(400);
      expect((await post(url, { id: '#1', label: 'yes' }, 'text/plain')).status).toBe(415);
      expect(readLabels(join(out, 'labels.jsonl'))).toEqual([]);
    } finally {
      await stop();
    }
  });
});

function row(id: string, label: LabelRow['label']): LabelRow {
  return { id, label, note: '', at: '2026-12-10T10:00:00.000Z' };
}

describe('scoreLabels', () => {
  const universe = [
    score('a', 0.9),
    score('b', 0.6),
    score('c', 0.4),
    score('d', 0.35),
    score('e', 0.2),
    score('f', 0.1),
    score('g', 0.05),
    score('h', 0.02),
  ];

  it('counts missed and wrongly held at 0.3, 0.5 and 0.7, leaving out Unsure', () => {
    const report = scoreLabels(universe, [
      row('a', 'yes'),
      row('b', 'no'),
      row('c', 'yes'),
      row('d', 'no'),
      row('e', 'unsure'),
      row('f', 'yes'),
    ]);
    expect(report).toMatchObject({ labelled: 6, yes: 3, no: 2, unsure: 1, complete: false });
    expect(report.thresholds.map((t) => [t.threshold, t.missed, t.wronglyHeld])).toEqual([
      [0.3, 1, 2],
      [0.5, 2, 1],
      [0.7, 2, 0],
    ]);
  });

  it('uses the last label for a change labelled twice and ignores ids outside the set', () => {
    const report = scoreLabels(universe, [row('a', 'no'), row('a', 'yes'), row('zzz', 'yes')]);
    expect(report).toMatchObject({ labelled: 1, yes: 1, no: 0, ignored: 1 });
  });

  it('weights each group by its size over its labelled count', () => {
    const report = scoreLabels(universe, [
      row('a', 'no'),
      row('b', 'no'),
      row('c', 'yes'),
      row('d', 'no'),
    ]);
    expect(report.strata).toEqual({
      held: { total: 2, used: 2 },
      letThrough: { total: 6, used: 2 },
    });
    expect(report.estimatedYes).toBe(3);
    const at05 = report.thresholds[1];
    expect(at05?.estimatedMissed).toBe(3);
    expect(at05?.estimatedWronglyHeld).toBe(2);
  });

  it('has no estimate when a group has no labels, and is complete when all are labelled', () => {
    const partial = scoreLabels(universe, [row('a', 'yes')]);
    expect(partial.estimatedYes).toBeNull();
    const all = scoreLabels(
      universe,
      universe.map((u) => row(u.id, 'no')),
    );
    expect(all.complete).toBe(true);
    expect(all.estimatedYes).toBe(0);
  });
});

describe('formatScore', () => {
  const universe = [score('a', 0.9), score('b', 0.2), score('c', 0.1)];

  it('says how many are unsure and that partial counts are not rates', () => {
    const text = formatScore(scoreLabels(universe, [row('a', 'yes'), row('b', 'unsure')]));
    expect(text).toContain('1 change.');
    expect(text).toContain('not rates for the whole set');
    expect(text).toContain('Weighted estimate');
    expect(text).toContain('| 0.3 |');
    expect(text).toContain('| 0.5 |');
    expect(text).toContain('| 0.7 |');
  });

  it('drops the caveat when every change is labelled', () => {
    const text = formatScore(
      scoreLabels(
        universe,
        universe.map((u) => row(u.id, 'no')),
      ),
    );
    expect(text).toContain('cover the whole set');
    expect(text).not.toContain('not rates');
  });
});

describe('scoreFiles', () => {
  it('joins a labels file with the recorded replay', () => {
    const dir = tmp();
    const path = join(dir, 'labels.jsonl');
    writeFileSync(
      path,
      `${JSON.stringify(row('#82', 'yes'))}\n${JSON.stringify(row('#28', 'no'))}\n`,
    );
    const text = scoreFiles({ evidence: EVIDENCE, labels: path });
    expect(text).toContain('Changes in the set: 73. Labelled: 2 (yes 1, no 1, unsure 0).');
    expect(text).toContain('not rates for the whole set');
  });
});
