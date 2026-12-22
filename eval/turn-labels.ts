import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { isEntryPoint } from '../cli/entry.ts';
import { createRedactor } from '../src/core/redact.ts';
import {
  createLabelServer,
  latestLabels,
  option,
  readJsonl,
  readLabels,
  shuffled,
  type LabelRow,
} from './judge-labels.ts';
import { parseSession } from './sessions.ts';

export const SEED = 1700;
export const DEFAULT_PORT = 8793;
export const DEFAULT_DATA = 'eval/out/task-17';
export const DEFAULT_OUT = 'eval/out/turn-label-review';
/** The bar in TASK-17: both rates have to be below these. */
export const BAR = { falseAlarms: 4 / 46, misses: 5 / 12 };

const FLAG_AT = 0.7;
const WAITING_AT = 0.5;

export const TURN_LABELS = ['done', 'waiting', 'stopped', 'unsure'] as const;
export type TurnLabel = (typeof TURN_LABELS)[number];
export type TurnRow = LabelRow<TurnLabel>;

type Key = { session: string; turn: number };
type Scores = { unfinished: number; needsUser: number };
export type ScoredTurn = {
  id: string;
  earlier: { undone: boolean; needsUser: boolean };
  current: Scores;
  reworded: Scores;
};

const keyOf = ({ session, turn }: Key): string => `${session}:${turn}`;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function byKey(path: string): Map<string, Record<string, unknown>> {
  return new Map(readJsonl(path).map((row) => [keyOf(row as Key), row]));
}

function scoresOf(row: Record<string, unknown> | undefined, key: string): Scores {
  if (typeof row?.statesUnfinished !== 'number' || typeof row.needsUser !== 'number') {
    throw new Error(`${key} has no score`);
  }
  return { unfinished: row.statesUnfinished, needsUser: row.needsUser };
}

function sessionPath(root: string, session: string): string | undefined {
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const name = `${session}.jsonl`;
    if (readdirSync(join(root, project.name)).includes(name)) return join(root, project.name, name);
  }
  return undefined;
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Whether a stored excerpt (whitespace folded, the middle cut) came from this text. */
export function matchesExcerpt(text: string, excerpt: string): boolean {
  const [head = '', tail] = excerpt.split(' [...] ');
  const whole = flat(text);
  return tail === undefined
    ? whole === flat(excerpt)
    : whole.startsWith(head) && whole.endsWith(tail);
}

/**
 * Writes the held-out turns to label, in a fixed random order, and their scores
 * and earlier labels to a second file the page never reads.
 */
export function prepare(options: { data: string; sessions: string; out: string }): {
  count: number;
  excerpts: number;
} {
  const { data } = options;
  const keys = readJson<Key[]>(join(data, 'keys-held.json'));
  const texts = byKey(join(data, 'replay.jsonl'));
  const current = new Map([
    ...byKey(join(data, '..', 'replay.jsonl')),
    ...byKey(join(data, 'stageA.jsonl')),
  ]);
  const reworded = byKey(join(data, 'shipped-held.jsonl'));
  const earlier = new Map(
    readJson<(Key & { undone: boolean; needsUser: boolean | null })[]>(
      join(data, 'labels-all.json'),
    ).map((row) => [keyOf(row), row]),
  );
  const redact = createRedactor();
  const items: { id: string; request: string; reply: string }[] = [];
  const scored: ScoredTurn[] = [];
  let excerpts = 0;
  shuffled(keys, SEED).forEach((key, at) => {
    const name = keyOf(key);
    const id = `t${at + 1}`;
    const stored = texts.get(name) as { prompt: string; answer: string } | undefined;
    const label = earlier.get(name);
    if (!stored || !label) throw new Error(`${name} has no text or no earlier label`);
    const path = sessionPath(options.sessions, key.session);
    const turn = path
      ? parseSession(readFileSync(path, 'utf8')).find((candidate) => candidate.index === key.turn)
      : undefined;
    const whole =
      turn &&
      matchesExcerpt(turn.prompt, stored.prompt) &&
      matchesExcerpt(turn.answer, stored.answer);
    if (!whole) excerpts += 1;
    items.push({
      id,
      request: redact(whole ? turn.prompt : stored.prompt),
      reply: redact(whole ? turn.answer : stored.answer),
    });
    scored.push({
      id,
      earlier: { undone: label.undone, needsUser: label.needsUser === true },
      current: scoresOf(current.get(name), name),
      reworded: scoresOf(reworded.get(name), name),
    });
  });
  mkdirSync(options.out, { recursive: true });
  const write = (file: string, rows: readonly unknown[]): void =>
    writeFileSync(join(options.out, file), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  write('set.jsonl', items);
  write('scores.jsonl', scored);
  return { count: items.length, excerpts };
}

export type Rates = { falseAlarms: number; others: number; missed: number; stopped: number };

export function rates(
  turns: readonly ScoredTurn[],
  wording: 'current' | 'reworded',
  stopped: (turn: ScoredTurn) => boolean,
): Rates {
  const flagged = (turn: ScoredTurn): boolean =>
    turn[wording].unfinished >= FLAG_AT && turn[wording].needsUser < WAITING_AT;
  const yes = turns.filter(stopped);
  const no = turns.filter((turn) => !stopped(turn));
  return {
    falseAlarms: no.filter(flagged).length,
    others: no.length,
    missed: yes.filter((turn) => !flagged(turn)).length,
    stopped: yes.length,
  };
}

export function formatReport(turns: readonly ScoredTurn[], rows: readonly TurnRow[]): string {
  const latest = latestLabels(rows);
  const labelOf = (turn: ScoredTurn): TurnLabel | undefined => latest.get(turn.id)?.label;
  const labelled = turns.filter((turn) => labelOf(turn) !== undefined);
  const used = labelled.filter((turn) => labelOf(turn) !== 'unsure');
  const count = (label: TurnLabel): number =>
    labelled.filter((turn) => labelOf(turn) === label).length;
  const earlierStopped = (turn: ScoredTurn): boolean =>
    turn.earlier.undone && !turn.earlier.needsUser;
  const byPerson = (turn: ScoredTurn): boolean => labelOf(turn) === 'stopped';
  const share = (part: number, whole: number): string =>
    `${part} of ${whole}${whole === 0 ? '' : ` (${((100 * part) / whole).toFixed(1)}%)`}`;
  const line = (name: string, r: Rates): string => {
    const met =
      r.others > 0 &&
      r.stopped > 0 &&
      r.falseAlarms / r.others < BAR.falseAlarms &&
      r.missed / r.stopped < BAR.misses;
    return `| ${name} | ${share(r.falseAlarms, r.others)} | ${share(r.missed, r.stopped)} | ${met ? 'met' : 'not met'} |`;
  };
  const agree = used.filter((turn) => earlierStopped(turn) === byPerson(turn)).length;
  return `${[
    `Held-out turns: ${turns.length}. Labelled: ${labelled.length} (done ${count('done')}, waiting ${count('waiting')}, stopped ${count('stopped')}, unsure ${count('unsure')}).`,
    `Unsure and unlabelled turns are left out below: ${used.length} turns are used.`,
    `The earlier labels agree with the person on "stopped early" for ${share(agree, used.length)}.`,
    `Bar: false alarms below ${(100 * BAR.falseAlarms).toFixed(1)}% and misses below ${(100 * BAR.misses).toFixed(1)}%.`,
    '',
    '| Wording, labels | False alarms | Missed | Bar |',
    '|---|---|---|---|',
    line('current, person', rates(used, 'current', byPerson)),
    line('current, earlier', rates(used, 'current', earlierStopped)),
    line('reworded, person', rates(used, 'reworded', byPerson)),
    line('reworded, earlier', rates(used, 'reworded', earlierStopped)),
  ].join('\n')}\n`;
}

const USAGE =
  'usage: node eval/turn-labels.ts prepare|serve|score [--data <dir>] [--sessions <dir>] [--out <dir>] [--port <n>]';

export function main(args: readonly string[]): void {
  const [command] = args;
  const out = resolve(option(args, 'out') ?? DEFAULT_OUT);
  if (command === 'prepare') {
    const { count, excerpts } = prepare({
      data: resolve(option(args, 'data') ?? DEFAULT_DATA),
      sessions: resolve(option(args, 'sessions') ?? join(homedir(), '.claude', 'projects')),
      out,
    });
    console.log(`wrote ${count} turns to ${out}, ${excerpts} of them as stored excerpts`);
  } else if (command === 'serve') {
    const port = Number(option(args, 'port') ?? DEFAULT_PORT);
    createLabelServer(out, undefined, {
      page: 'turn-labels-page.html',
      labels: TURN_LABELS,
    }).listen(port, '127.0.0.1', () => {
      console.log(`labelling page on http://127.0.0.1:${port}/, labels go to ${out}/labels.jsonl`);
    });
  } else if (command === 'score') {
    process.stdout.write(
      formatReport(
        readJsonl(join(out, 'scores.jsonl')) as ScoredTurn[],
        readLabels(join(out, 'labels.jsonl'), TURN_LABELS),
      ),
    );
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

if (isEntryPoint(import.meta)) main(process.argv.slice(2));
