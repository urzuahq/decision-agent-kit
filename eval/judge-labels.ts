import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join, resolve } from 'node:path';

import { isEntryPoint } from '../cli/entry.ts';
import { createRedactor } from '../src/core/redact.ts';
import { changeState, parseNumstat, type FileChange } from '../src/features/judge/change.ts';
import { DEFAULT_THRESHOLD, SUMMARY_THRESHOLDS } from '../src/features/judge/judge.ts';

export const SEED = 3600;
export const GROUP_SIZE = 17;
export const ENOUGH = 2 * GROUP_SIZE;
export const DEFAULT_EVIDENCE = 'docs/evidence/TASK-36';
export const DEFAULT_OUT = 'eval/out/judge-label-review';
export const DEFAULT_PORT = 8792;

const LABELS = ['yes', 'no', 'unsure'] as const;
export type LabelValue = (typeof LABELS)[number];
export type LabelRow<L extends string = LabelValue> = {
  id: string;
  label: L;
  note: string;
  at: string;
};

export type ReviewItem = {
  id: string;
  title: string;
  files: FileChange[];
  filesOmitted: number;
  diff: string;
  diffSectionsOmitted: number;
};

export type Scored = { id: string; score: number };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = mulberry32(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Labelling order: the changes the check held at the default threshold, mixed
 * at random with an equal number it let through, then the rest of those it let
 * through. The order carries no mark of which group a change is in.
 */
export function labellingOrder(
  scored: readonly Scored[],
  seed: number = SEED,
  groupSize: number = GROUP_SIZE,
): string[] {
  const sorted = [...scored].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const held = sorted.filter((row) => row.score >= DEFAULT_THRESHOLD);
  const through = shuffled(
    sorted.filter((row) => row.score < DEFAULT_THRESHOLD),
    seed,
  );
  const head = shuffled([...held, ...through.slice(0, groupSize)], seed + 1);
  const rest = shuffled(through.slice(groupSize), seed + 2);
  return [...head, ...rest].map((row) => row.id);
}

export function readJsonl(path: string): Record<string, unknown>[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

type Change = { id: string; base: string; head: string; score: number };

/** The changes the evidence labels `needs_person: false`, with the score each got. */
export function unlabelledChanges(evidence: string): Change[] {
  const labels = readJsonl(join(evidence, 'labels-2607.jsonl'));
  const input = new Map(readJsonl(join(evidence, 'replay-input.jsonl')).map((r) => [r.id, r]));
  const output = new Map(readJsonl(join(evidence, 'replay-output.jsonl')).map((r) => [r.id, r]));
  const changes: Change[] = [];
  for (const row of labels) {
    if (row.needs_person !== false) continue;
    const id = String(row.id);
    const item = input.get(id);
    const verdict = output.get(id)?.verdict as { score?: unknown } | undefined;
    if (!item || typeof verdict?.score !== 'number') {
      throw new Error(`${id} has no replay input or no score`);
    }
    changes.push({ id, base: String(item.base), head: String(item.head), score: verdict.score });
  }
  return changes;
}

function git(repo: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

export function reviewItem(repo: string, change: Pick<Change, 'id' | 'base' | 'head'>): ReviewItem {
  const range = `${change.base}...${change.head}`;
  const numstat = git(repo, [
    'diff',
    '--numstat',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    range,
    '--',
  ]);
  const diff = git(repo, [
    'diff',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '-U3',
    range,
    '--',
  ]);
  const title = git(repo, ['log', '-1', '--format=%s', change.head]).trim();
  const redact = createRedactor();
  const { state } = changeState({ files: parseNumstat(numstat), diff }, redact);
  return {
    id: change.id,
    title: redact(title),
    files: state.files,
    filesOmitted: state.files_omitted,
    diff: state.diff,
    diffSectionsOmitted: state.diff_sections_omitted,
  };
}

export function prepare(options: {
  repo: string;
  evidence: string;
  out: string;
  seed?: number;
  groupSize?: number;
}): { count: number; path: string } {
  const changes = unlabelledChanges(options.evidence);
  const order = labellingOrder(changes, options.seed, options.groupSize);
  const byId = new Map(changes.map((change) => [change.id, change]));
  const items = order.map((id) => reviewItem(options.repo, byId.get(id) as Change));
  mkdirSync(options.out, { recursive: true });
  const path = join(options.out, 'set.jsonl');
  writeFileSync(path, items.map((item) => `${JSON.stringify(item)}\n`).join(''));
  return { count: items.length, path };
}

export function readLabels(path: string): LabelRow[];
export function readLabels<L extends string>(path: string, allowed: readonly L[]): LabelRow<L>[];
export function readLabels(path: string, allowed: readonly string[] = LABELS): LabelRow<string>[] {
  if (!existsSync(path)) return [];
  return readJsonl(path).filter(
    (row): row is LabelRow<string> =>
      typeof row.id === 'string' &&
      (allowed as readonly unknown[]).includes(row.label) &&
      typeof row.note === 'string' &&
      typeof row.at === 'string',
  );
}

/** An item labelled twice keeps its last label. */
export function latestLabels<L extends string>(
  rows: readonly LabelRow<L>[],
): Map<string, LabelRow<L>> {
  return new Map(rows.map((row) => [row.id, row]));
}

const MAX_BODY = 20_000;
const MAX_NOTE = 500;

async function readBody(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > MAX_BODY) throw new Error('too large');
  }
  return body;
}

export function createLabelServer(
  out: string,
  now: () => Date = () => new Date(),
  {
    page: pageName = 'judge-labels-page.html',
    labels: allowed = LABELS as readonly string[],
  }: { page?: string; labels?: readonly string[] } = {},
): Server {
  const labelsPath = join(out, 'labels.jsonl');
  const items = readJsonl(join(out, 'set.jsonl')) as { id: string }[];
  const ids = new Set(items.map((item) => item.id));
  const page = readFileSync(join(import.meta.dirname, pageName));

  const send = (
    response: import('node:http').ServerResponse,
    code: number,
    body: string | Buffer,
    type: string,
  ): void => {
    response.writeHead(code, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(body);
  };

  return createServer((request, response) => {
    void (async () => {
      try {
        if (request.method === 'GET' && request.url === '/') {
          send(response, 200, page, 'text/html; charset=utf-8');
        } else if (request.method === 'GET' && request.url === '/data') {
          const labels = Object.fromEntries(
            [...latestLabels(readLabels(labelsPath, allowed))].map(([id, row]) => [
              id,
              { label: row.label, note: row.note },
            ]),
          );
          send(
            response,
            200,
            JSON.stringify({ enough: ENOUGH, items, labels }),
            'application/json',
          );
        } else if (request.method === 'POST' && request.url === '/label') {
          if (!String(request.headers['content-type']).startsWith('application/json')) {
            send(response, 415, 'json only', 'text/plain');
            return;
          }
          const body = JSON.parse(await readBody(request)) as Record<string, unknown>;
          if (
            typeof body.id !== 'string' ||
            !ids.has(body.id) ||
            !(allowed as readonly unknown[]).includes(body.label)
          ) {
            send(response, 400, 'bad label', 'text/plain');
            return;
          }
          const row: LabelRow<string> = {
            id: body.id,
            label: body.label as string,
            note: typeof body.note === 'string' ? body.note.trim().slice(0, MAX_NOTE) : '',
            at: now().toISOString(),
          };
          mkdirSync(out, { recursive: true });
          appendFileSync(labelsPath, `${JSON.stringify(row)}\n`);
          send(response, 200, '{}', 'application/json');
        } else {
          send(response, 404, 'not found', 'text/plain');
        }
      } catch {
        send(response, 400, 'bad request', 'text/plain');
      }
    })();
  });
}

export type ThresholdScore = {
  threshold: number;
  missed: number;
  wronglyHeld: number;
  estimatedMissed: number | null;
  estimatedWronglyHeld: number | null;
};

export type ScoreReport = {
  total: number;
  labelled: number;
  yes: number;
  no: number;
  unsure: number;
  ignored: number;
  complete: boolean;
  strata: { held: { total: number; used: number }; letThrough: { total: number; used: number } };
  estimatedYes: number | null;
  thresholds: ThresholdScore[];
};

/**
 * Counts over the labelled changes, leaving out Unsure. The first labels over-sample
 * the changes the check held, so the weighted estimate scales each group (held or let
 * through at the default threshold) by its size over its labelled count.
 */
export function scoreLabels(
  universe: readonly Scored[],
  rows: readonly LabelRow[],
  thresholds: readonly number[] = SUMMARY_THRESHOLDS,
): ScoreReport {
  const latest = latestLabels(rows);
  const scoreOf = new Map(universe.map((row) => [row.id, row.score]));
  const labelled = [...latest.values()].filter((row) => scoreOf.has(row.id));
  const used = labelled
    .filter((row) => row.label !== 'unsure')
    .map((row) => ({ yes: row.label === 'yes', score: scoreOf.get(row.id) as number }));
  const isHeld = (score: number): boolean => score >= DEFAULT_THRESHOLD;
  const strata = {
    held: {
      total: universe.filter((row) => isHeld(row.score)).length,
      used: used.filter((row) => isHeld(row.score)).length,
    },
    letThrough: {
      total: universe.filter((row) => !isHeld(row.score)).length,
      used: used.filter((row) => !isHeld(row.score)).length,
    },
  };
  const weight = (score: number): number | null => {
    const stratum = isHeld(score) ? strata.held : strata.letThrough;
    return stratum.used === 0 ? null : stratum.total / stratum.used;
  };
  const estimate = (pick: (row: (typeof used)[number]) => boolean): number | null => {
    let sum = 0;
    for (const stratum of [strata.held, strata.letThrough]) {
      if (stratum.total > 0 && stratum.used === 0) return null;
    }
    for (const row of used) if (pick(row)) sum += weight(row.score) ?? 0;
    return sum;
  };
  return {
    total: universe.length,
    labelled: labelled.length,
    yes: used.filter((row) => row.yes).length,
    no: used.filter((row) => !row.yes).length,
    unsure: labelled.length - used.length,
    ignored: latest.size - labelled.length,
    complete: used.length === universe.length,
    strata,
    estimatedYes: estimate((row) => row.yes),
    thresholds: thresholds.map((threshold) => ({
      threshold,
      missed: used.filter((row) => row.yes && row.score < threshold).length,
      wronglyHeld: used.filter((row) => !row.yes && row.score >= threshold).length,
      estimatedMissed: estimate((row) => row.yes && row.score < threshold),
      estimatedWronglyHeld: estimate((row) => !row.yes && row.score >= threshold),
    })),
  };
}

export function formatScore(report: ScoreReport): string {
  const num = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(1));
  const lines = [
    `Changes in the set: ${report.total}. Labelled: ${report.labelled} (yes ${report.yes}, no ${report.no}, unsure ${report.unsure}).`,
    `Unsure is left out of every count below: ${report.unsure} change${report.unsure === 1 ? '' : 's'}.`,
  ];
  if (report.ignored > 0) lines.push(`Labels for ids outside the set, ignored: ${report.ignored}.`);
  lines.push(
    '',
    `Over the ${report.yes + report.no} labelled changes (yes = a person should have looked):`,
    '| Threshold | Missed (yes, let through) | Wrongly held (no, held) |',
    '|---|---|---|',
    ...report.thresholds.map(
      (row) =>
        `| ${row.threshold} | ${row.missed} of ${report.yes} | ${row.wronglyHeld} of ${report.no} |`,
    ),
    '',
  );
  if (report.complete) {
    lines.push(`All ${report.total} changes are labelled, so these counts cover the whole set.`);
  } else {
    lines.push(
      `Not all ${report.total} changes are labelled, and the first ones over-sample the changes the check held`,
      `(held ${report.strata.held.used} of ${report.strata.held.total} used, let through ${report.strata.letThrough.used} of ${report.strata.letThrough.total} used).`,
      'The counts above are not rates for the whole set.',
      '',
      `Weighted estimate for all ${report.total} (each group scaled by its size over its labelled count; a rough guide, not an exact figure):`,
      `Changes a person should have looked at: about ${num(report.estimatedYes)}.`,
      '| Threshold | Missed | Wrongly held |',
      '|---|---|---|',
      ...report.thresholds.map(
        (row) =>
          `| ${row.threshold} | ${num(row.estimatedMissed)} | ${num(row.estimatedWronglyHeld)} |`,
      ),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function scoreFiles(options: { evidence: string; labels: string }): string {
  const universe = unlabelledChanges(options.evidence).map(({ id, score }) => ({ id, score }));
  return formatScore(scoreLabels(universe, readLabels(options.labels)));
}

export function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

const USAGE =
  'usage: node eval/judge-labels.ts prepare|serve|score [--evidence <dir>] [--out <dir>] [--repo <dir>] [--port <n>] [--labels <file>]';

export function main(args: readonly string[]): void {
  const [command] = args;
  const evidence = resolve(option(args, 'evidence') ?? DEFAULT_EVIDENCE);
  const out = resolve(option(args, 'out') ?? DEFAULT_OUT);
  if (command === 'prepare') {
    const { count, path } = prepare({ repo: resolve(option(args, 'repo') ?? '.'), evidence, out });
    console.log(`wrote ${count} changes to ${path}`);
  } else if (command === 'serve') {
    const port = Number(option(args, 'port') ?? DEFAULT_PORT);
    createLabelServer(out).listen(port, '127.0.0.1', () => {
      console.log(`labelling page on http://127.0.0.1:${port}/, labels go to ${out}/labels.jsonl`);
    });
  } else if (command === 'score') {
    const labels = resolve(option(args, 'labels') ?? join(out, 'labels.jsonl'));
    process.stdout.write(scoreFiles({ evidence, labels }));
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

if (isEntryPoint(import.meta)) main(process.argv.slice(2));
