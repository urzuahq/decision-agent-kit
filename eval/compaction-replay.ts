import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { names } from '../src/core/names.ts';
import { estimateTokens } from '../src/core/tokens.ts';
import { transcriptChars, type Message } from '../src/core/transcript.ts';
import { createAsker, type Asker, type Fetch } from '../src/decision/client.ts';
import { resolveProvider } from '../src/decision/providers.ts';
import {
  buildCompactionList,
  DEFAULT_COMPACTION_OPTIONS,
  withinBudget,
  type Candidate,
} from '../src/features/compaction/compaction.ts';
import { ALL, inConversation, parse, text, type Row } from './compaction-losses.ts';
import { rowMessage, type Line } from './sessions.ts';

export const THRESHOLDS = [0.3, 0.5, 0.7];
export const SHARES = [0.25, 0.5, 0.75];
export const LARGE_WINDOW_TOKENS = 100_000;
const ASK_TIMEOUT_MS = 5000;

type Raw = Row & Line;

export type Scored = {
  listed: number;
  keptUsed: number;
  /** Listed names the agent never used afterwards. */
  unused: number;
  /** Real compactions only: refetched names the list held. */
  refetchesAvoided?: number;
  /** Real compactions only: used names the list held and the summary did not. */
  addedUsed?: number;
  /** Real compactions only: characters of the listed names the summary did not hold, one line each. */
  addedChars?: number;
  names: string[];
};

export type PointRow = {
  session: string;
  project: string;
  kind: 'real' | 'simulated';
  where: string;
  trigger?: string;
  /** Characters of the window before the point, over 2.8 (`estimateTokens`). */
  estTokens: number;
  messages: number;
  used: string[];
  refetched: string[];
  /** Real compactions only: used names the harness's summary held. */
  summaryKeptUsed?: number;
  rules: Scored;
  model?: Record<string, Scored>;
  modelError?: string;
};

export type Point = {
  kind: 'real' | 'simulated';
  where: string;
  trigger?: string;
  before: Message[];
  beforeNames: Set<string>;
  after: Raw[];
  summaryNames?: Set<string>;
  /** Names the summary or a message the harness kept word for word held. */
  heldNames?: Set<string>;
};

type Entry = { at: number; row: Raw; message: Message | undefined };

const isPerson = (message: Message): boolean =>
  message.role === 'user' && message.text.trim() !== '' && !message.toolResults?.length;

function tokensOf(messages: readonly Message[]): number {
  return estimateTokens(transcriptChars(messages));
}

function namesOf(entries: readonly Entry[]): Set<string> {
  const found = new Set<string>();
  for (const entry of entries) for (const name of names(text(entry.row, ALL))) found.add(name);
  return found;
}

function messageId(row: Raw | undefined): string | undefined {
  return row?.message?.id;
}

/**
 * Cuts, as counts of messages kept, where a compaction can fall: not after the
 * person's prompt, not inside a response (rows sharing a `message.id`), not
 * between a tool call and its result, and before a person prompt or the first
 * row of the next response.
 */
function validCuts(conv: readonly { row: Raw; message: Message }[]): boolean[] {
  const firstPerson = conv.findIndex((entry) => isPerson(entry.message));
  const valid: boolean[] = [false];
  const pending = new Set<string>();
  conv.forEach((entry, i) => {
    for (const use of entry.message.toolUses) pending.add(use.tool_use_id);
    for (const result of entry.message.toolResults ?? []) pending.delete(result.tool_use_id);
    const next = conv[i + 1];
    let ok = false;
    if (next && i > firstPerson && firstPerson >= 0 && pending.size === 0) {
      if (!isPerson(entry.message)) {
        if (isPerson(next.message)) ok = true;
        else if (next.message.role === 'assistant') {
          const same =
            entry.message.role === 'assistant' &&
            messageId(entry.row) !== undefined &&
            messageId(entry.row) === messageId(next.row);
          ok = !same;
        }
      }
    }
    valid.push(ok);
  });
  return valid;
}

function cutAtOrBefore(valid: readonly boolean[], target: number): number | undefined {
  for (let cut = Math.min(target, valid.length - 1); cut > 0; cut--) if (valid[cut]) return cut;
  return undefined;
}

function cutAtOrAfter(valid: readonly boolean[], target: number): number | undefined {
  for (let cut = Math.max(target, 1); cut < valid.length; cut++) if (valid[cut]) return cut;
  return undefined;
}

/**
 * Real points at each compaction; simulated points at 25%, 50% and 75% of
 * the messages of each window of a session that was compacted, and once, at
 * the first valid cut after the window passes 100,000 estimated
 * tokens, in a session that never was. Only conversation rows count: sidechains,
 * request blobs and other bookkeeping rows are left out.
 */
export function findPoints(all: readonly Raw[]): Point[] {
  const rows = all.filter((row) => row.isSidechain !== true && inConversation(row));
  const bounds = rows.flatMap((row, i) =>
    row.type === 'system' && row.subtype === 'compact_boundary' ? [i] : [],
  );
  const points: Point[] = [];
  const starts = [0, ...bounds.map((i) => i + 1)];
  const ends = [...bounds, rows.length];

  starts.forEach((start, k) => {
    const end = ends[k] as number;
    const entries: Entry[] = [];
    for (let at = start; at < end; at++) {
      const row = rows[at] as Raw;
      if (!row.isCompactSummary) entries.push({ at, row, message: rowMessage(row) });
    }
    const conv = entries.flatMap((entry) =>
      entry.message ? [{ at: entry.at, row: entry.row, message: entry.message }] : [],
    );
    const messages = conv.map((entry) => entry.message);
    const rowAt = conv.map((entry) => entry.at);
    const valid = validCuts(conv);

    const boundary = bounds[k];
    if (boundary !== undefined) {
      const meta = rows[boundary]?.compactMetadata ?? {};
      const preserved = new Set(meta.preservedMessages?.allUuids ?? []);
      const next = ends[k + 1] as number;
      const summary = new Set<string>();
      for (const row of rows.slice(boundary, next)) {
        if (row.isCompactSummary) for (const name of names(text(row, ALL))) summary.add(name);
      }
      const held = new Set(summary);
      for (const row of rows.slice(start, next)) {
        if (row.isCompactSummary || row.uuid === undefined || !preserved.has(row.uuid)) continue;
        for (const name of names(text(row, ALL))) held.add(name);
      }
      points.push({
        kind: 'real',
        where: 'compaction',
        trigger: meta.trigger ?? 'unknown',
        before: messages,
        beforeNames: namesOf(entries),
        after: rows
          .slice(boundary + 1, next)
          .filter((row) => !row.isCompactSummary && !(row.uuid && preserved.has(row.uuid))),
        summaryNames: summary,
        heldNames: held,
      });
    }

    const cuts: [string, number][] = [];
    if (bounds.length > 0) {
      for (const share of SHARES) {
        const cut = cutAtOrBefore(valid, Math.floor(messages.length * share));
        if (cut !== undefined) cuts.push([`${Math.round(share * 100)}%`, cut]);
      }
    } else if (tokensOf(messages) > LARGE_WINDOW_TOKENS) {
      let low = 1;
      let high = messages.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (tokensOf(messages.slice(0, mid)) > LARGE_WINDOW_TOKENS) high = mid;
        else low = mid + 1;
      }
      const cut = cutAtOrAfter(valid, low);
      if (cut !== undefined) cuts.push(['over 100k', cut]);
    }
    const seen = new Set<number>();
    for (const [where, cut] of cuts) {
      if (seen.has(cut)) continue;
      seen.add(cut);
      const pointRow = (rowAt[cut - 1] as number) + 1;
      const after = rows.slice(pointRow, end).filter((row) => !row.isCompactSummary);
      if (after.length === 0) continue;
      points.push({
        kind: 'simulated',
        where,
        before: messages.slice(0, cut),
        beforeNames: namesOf(entries.filter((entry) => entry.at < pointRow)),
        after,
      });
    }
  });
  return points;
}

/**
 * Names that existed before the point and that the agent used after it
 * (assistant text and tool inputs), each once; and those among them that a
 * later tool result or prompt carried before the agent first used them, and
 * that neither the summary nor a message kept word for word (`held`) had.
 * The order of explanations is the one `losses` uses; unlike `losses`, the
 * previous summary's names are not in `beforeNames`, as the live list does not
 * see them.
 */
export function usedAfter(
  beforeNames: ReadonlySet<string>,
  after: readonly Raw[],
  held: ReadonlySet<string> = new Set(),
): { used: string[]; refetched: string[] } {
  const seenAfter = new Set<string>();
  const used = new Map<string, boolean>();
  for (const row of after) {
    if (row.message?.role === 'assistant') {
      for (const name of names(text(row, { said: true, calls: true, results: false }))) {
        if (beforeNames.has(name) && !used.has(name))
          used.set(name, seenAfter.has(name) && !held.has(name));
      }
    } else {
      for (const name of names(text(row, ALL))) seenAfter.add(name);
    }
  }
  return {
    used: [...used.keys()],
    refetched: [...used].filter(([, refetched]) => refetched).map(([name]) => name),
  };
}

export function score(
  listed: readonly string[],
  used: ReadonlySet<string>,
  refetched?: ReadonlySet<string>,
  summary?: ReadonlySet<string>,
): Scored {
  const keptUsed = listed.filter((name) => used.has(name)).length;
  const scored: Scored = {
    listed: listed.length,
    keptUsed,
    unused: listed.length - keptUsed,
    names: [...listed],
  };
  if (refetched) scored.refetchesAvoided = listed.filter((name) => refetched.has(name)).length;
  if (summary) {
    const added = listed.filter((name) => !summary.has(name));
    scored.addedUsed = added.filter((name) => used.has(name)).length;
    scored.addedChars = added.reduce((n, name) => n + name.length + 1, 0);
  }
  return scored;
}

/** The list at one threshold: protected names, then the picks, most recently seen first, cut to the budget. */
export function listAt(
  candidates: readonly Candidate[],
  probabilities: ReadonlyMap<string, number>,
  threshold: number,
  budget: number = DEFAULT_COMPACTION_OPTIONS.budgetChars,
): string[] {
  const ordered = [
    ...candidates.filter((candidate) => candidate.protected).map((candidate) => candidate.name),
    ...candidates
      .filter((candidate) => !candidate.protected)
      .filter((candidate) => (probabilities.get(candidate.name) ?? -1) >= threshold)
      .map((candidate) => candidate.name),
  ];
  return withinBudget(ordered, budget);
}

type Captured = { state: { candidates?: { id: string; name: string }[] }; answers: unknown };

function probabilitiesOf(captured: Captured): Map<string, number> {
  const answers = captured.answers as Record<string, Record<string, number> | undefined>;
  const found = new Map<string, number>();
  for (const { id, name } of captured.state.candidates ?? []) {
    const p = answers[id]?.noul;
    if (typeof p === 'number' && Number.isFinite(p)) found.set(name, p);
  }
  return found;
}

export async function replayPoint(
  point: Point,
  context: { session: string; project: string },
  ask: Asker | undefined,
  wait: (ms: number) => Promise<unknown>,
  secrets: readonly string[] = [],
  budgetChars: number = DEFAULT_COMPACTION_OPTIONS.budgetChars,
): Promise<PointRow> {
  const { used, refetched } = usedAfter(point.beforeNames, point.after, point.heldNames);
  const usedSet = new Set(used);
  const refetchedSet = point.kind === 'real' ? new Set(refetched) : undefined;

  let captured: Captured | undefined;
  const spy: Asker | undefined = ask
    ? async (state, questions) => {
        const result = await ask(state, questions);
        captured = { state: state as Captured['state'], answers: result.answers };
        return result;
      }
    : undefined;
  const rules = await buildCompactionList(
    point.before,
    undefined,
    0,
    wait,
    { ...DEFAULT_COMPACTION_OPTIONS, budgetChars },
    secrets,
  );

  const row: PointRow = {
    ...context,
    kind: point.kind,
    where: point.where,
    estTokens: tokensOf(point.before),
    messages: point.before.length,
    used,
    refetched,
    rules: score(
      rules.listed.map((entry) => entry.name),
      usedSet,
      refetchedSet,
      point.summaryNames,
    ),
  };
  if (point.trigger !== undefined) row.trigger = point.trigger;
  if (point.summaryNames) {
    row.summaryKeptUsed = used.filter((name) => point.summaryNames?.has(name)).length;
  }
  if (!spy) return row;
  const built = await buildCompactionList(
    point.before,
    spy,
    ASK_TIMEOUT_MS,
    wait,
    DEFAULT_COMPACTION_OPTIONS,
    secrets,
  );
  if (built.error !== undefined) {
    row.modelError = built.error;
    return row;
  }
  const probabilities = captured ? probabilitiesOf(captured) : new Map<string, number>();
  const model: Record<string, Scored> = {};
  for (const threshold of THRESHOLDS) {
    model[String(threshold)] = score(
      captured
        ? listAt(built.candidates, probabilities, threshold)
        : built.listed.map((entry) => entry.name),
      usedSet,
      refetchedSet,
      point.summaryNames,
    );
  }
  row.model = model;
  return row;
}

/**
 * Scores a saved row's lists again against the session as it is now, so a
 * measure added later needs no new requests. Only the listed names are reused.
 */
export function rescore(row: PointRow, points: readonly Point[]): PointRow | undefined {
  const point = points.find(
    (candidate) =>
      candidate.kind === row.kind &&
      candidate.where === row.where &&
      candidate.before.length === row.messages,
  );
  if (!point) return undefined;
  const { used, refetched } = usedAfter(point.beforeNames, point.after, point.heldNames);
  const usedSet = new Set(used);
  const refetchedSet = point.kind === 'real' ? new Set(refetched) : undefined;
  const again: PointRow = {
    ...row,
    used,
    refetched,
    rules: score(row.rules.names, usedSet, refetchedSet, point.summaryNames),
  };
  if (point.summaryNames) {
    again.summaryKeptUsed = used.filter((name) => point.summaryNames?.has(name)).length;
  }
  if (row.model) {
    again.model = Object.fromEntries(
      Object.entries(row.model).map(([key, scored]) => [
        key,
        score(scored.names, usedSet, refetchedSet, point.summaryNames),
      ]),
    );
  }
  return again;
}

export async function replaySession(
  rows: readonly Raw[],
  context: { session: string; project: string },
  ask: Asker | undefined,
  wait: (ms: number) => Promise<unknown>,
  secrets: readonly string[] = [],
  budgetChars: number = DEFAULT_COMPACTION_OPTIONS.budgetChars,
): Promise<PointRow[]> {
  const out: PointRow[] = [];
  for (const point of findPoints(rows)) {
    out.push(await replayPoint(point, context, ask, wait, secrets, budgetChars));
  }
  return out;
}

const percent = (part: number, whole: number): string =>
  whole === 0 ? '-' : `${Math.round((100 * part) / whole)}%`;

function cell(scored: Scored | undefined, ran: boolean, failed: boolean): string {
  if (!ran) return 'not run';
  if (failed || !scored) return 'failed';
  return `${scored.listed}/${scored.keptUsed}`;
}

type Totals = {
  used: number;
  listed: number;
  keptUsed: number;
  unused: number;
  avoided: number;
  addedUsed: number;
  addedChars: number;
  summaryKept: number;
  points: number;
};

function total(rows: readonly PointRow[], pick: (row: PointRow) => Scored | undefined): Totals {
  const sum: Totals = {
    used: 0,
    listed: 0,
    keptUsed: 0,
    unused: 0,
    avoided: 0,
    addedUsed: 0,
    addedChars: 0,
    summaryKept: 0,
    points: 0,
  };
  for (const row of rows) {
    const scored = pick(row);
    if (!scored) continue;
    sum.used += row.used.length;
    sum.listed += scored.listed;
    sum.keptUsed += scored.keptUsed;
    sum.unused += scored.unused;
    sum.avoided += scored.refetchesAvoided ?? 0;
    sum.addedUsed += scored.addedUsed ?? 0;
    sum.addedChars += scored.addedChars ?? 0;
    sum.summaryKept += row.summaryKeptUsed ?? 0;
    sum.points += 1;
  }
  return sum;
}

function totalsBlock(
  label: string,
  real: boolean,
  rows: readonly PointRow[],
  ran: boolean,
): string[] {
  const lines = [
    `${label} (${rows.length} ${rows.length === 1 ? 'point' : 'points'})`,
    `  names used after: ${rows.reduce((n, row) => n + row.used.length, 0)}; refetched: ${rows.reduce((n, row) => n + row.refetched.length, 0)}`,
  ];
  const line = (name: string, sum: Totals | undefined): string => {
    if (!sum) return `  ${name.padEnd(22)} not run`;
    const refetched = rows.reduce((n, row) => n + row.refetched.length, 0);
    return (
      `  ${name.padEnd(22)} listed ${sum.listed}, kept-used ${sum.keptUsed} (${percent(sum.keptUsed, sum.used)} of used), ` +
      `noise ${percent(sum.unused, sum.listed)}` +
      (real ? `, refetches avoided ${sum.avoided} of ${refetched}` : '')
    );
  };
  lines.push(
    line(
      'rules',
      total(rows, (row) => row.rules),
    ),
  );
  const answered = rows.filter((row) => row.model);
  if (ran) {
    lines.push(
      line(
        `rules, same ${answered.length}`,
        total(answered, (row) => row.rules),
      ),
    );
  }
  for (const threshold of THRESHOLDS) {
    const key = String(threshold);
    const name = `model >= ${threshold}`;
    lines.push(
      ran
        ? line(
            name,
            total(answered, (row) => row.model?.[key]),
          )
        : line(name, undefined),
    );
  }
  if (real) {
    const used = rows.reduce((n, row) => n + row.used.length, 0);
    const kept = rows.reduce((n, row) => n + (row.summaryKeptUsed ?? 0), 0);
    lines.push(`  ${'summary'.padEnd(22)} kept-used ${kept} (${percent(kept, used)} of used)`);
    const onTop = (name: string, sum: Totals): string => {
      const together = sum.summaryKept + sum.addedUsed;
      return (
        `  ${name.padEnd(22)} kept-used ${together} (${percent(together, sum.used)} of used): ` +
        `adds ${sum.addedUsed} the summary lacked; names it lacked take ${sum.points === 0 ? 0 : Math.round(sum.addedChars / sum.points)} characters per compaction, of a list cut to the budget`
      );
    };
    lines.push(
      onTop(
        'summary + rules',
        total(rows, (row) => row.rules),
      ),
    );
    if (ran) {
      lines.push(
        onTop(
          'summary + model 0.5',
          total(answered, (row) => row.model?.['0.5']),
        ),
      );
    }
  }
  return lines;
}

export function render(rows: readonly PointRow[], scanned?: number): string {
  const ran = rows.some((row) => row.model || row.modelError);
  const failed = rows.filter((row) => row.modelError).length;
  const real = rows.filter((row) => row.kind === 'real');
  const simulated = rows.filter((row) => row.kind === 'simulated');
  const sessions = new Set(rows.map((row) => row.session)).size;
  const lines = [
    'Compaction replay',
    '',
    `Sessions scanned: ${scanned ?? 'unknown'}. Sessions with at least one point: ${sessions}. Points: ${real.length} real, ${simulated.length} simulated.`,
    ran
      ? `Lists: rules only, and the model asked once per point, scored at thresholds ${THRESHOLDS.join(', ')} (${failed} points failed and are left out of the model totals; the rules line on the same points is printed beside it).`
      : 'Lists: rules only. The model was not run and nothing was sent.',
    'Each cell is listed/kept-used. Token counts are estimated at 2.8 characters per token.',
    '',
    'Per point',
    ['#', 'kind', 'where', 'est tokens', 'used', 'refetched', 'rules']
      .concat(
        THRESHOLDS.map((t) => `model ${t}`),
        ['summary kept-used'],
      )
      .join(' | '),
  ];
  rows.forEach((row, i) => {
    const model = THRESHOLDS.map((t) => cell(row.model?.[String(t)], ran, !!row.modelError));
    lines.push(
      [
        i + 1,
        row.kind,
        row.where,
        row.estTokens,
        row.used.length,
        row.refetched.length,
        cell(row.rules, true, false),
        ...model,
        row.summaryKeptUsed ?? '-',
      ].join(' | '),
    );
  });
  lines.push('', 'Totals', ...totalsBlock('Real compactions', true, real, ran));
  lines.push('', ...totalsBlock('Simulated points', false, simulated, ran));
  lines.push(
    '',
    'Limits',
    '- Names (paths, identifiers, hashes, flags) are a proxy for what the work needs.',
    '- Use that leaves no trace in a message or a tool input is not counted.',
    '- A refetch cannot be told apart from a call that would have happened anyway.',
    '- What the agent used after a real compaction was shaped by the summary it got, which favours the summary.',
    "- The sessions are one person's.",
    '- Simulated points have no summary to compare with, and no refetches are scored for them.',
    "- Names in the previous compaction's summary are not counted as existing before the point, as the live list does not see them; this slightly under-credits the summary.",
    '- Sessions still being written to when the replay ran grow between runs, so a re-run gives slightly different counts.',
  );
  return lines.join('\n');
}

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

function sessionFiles(
  root: string,
  exclude: string | undefined,
  only: string | undefined,
): { project: string; session: string; path: string }[] {
  const files: { project: string; session: string; path: string }[] = [];
  const directories = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const project of directories) {
    if (!project.isDirectory()) continue;
    if (exclude && project.name.includes(exclude)) continue;
    if (only && !project.name.includes(only)) continue;
    const entries = readdirSync(join(root, project.name), { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      files.push({
        project: project.name,
        session: entry.name.replace(/\.jsonl$/, ''),
        path: join(root, project.name, entry.name),
      });
    }
  }
  return files;
}

const nodeFetch: Fetch = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, ok: response.ok, text: await response.text() };
};

function finish(
  out: string,
  rows: readonly PointRow[],
  scanned: number | undefined,
  save: boolean,
): void {
  mkdirSync(out, { recursive: true });
  if (save) {
    writeFileSync(
      join(out, 'rows.jsonl'),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
    );
  }
  if (save) writeFileSync(join(out, 'meta.json'), JSON.stringify({ sessionsScanned: scanned }));
  const summary = render(rows, scanned);
  writeFileSync(join(out, 'report.txt'), `${summary}\n`);
  console.log(summary);
}

/** The asker for a run: none unless `--ask` was given, and then only with the provider's key. */
export function askerFor(
  send: boolean,
  providerName: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): { ask?: Asker; apiKey: string } {
  if (!send) return { apiKey: '' };
  const provider = resolveProvider(providerName);
  const apiKey = env[provider.keyVariable] ?? '';
  if (apiKey === '') throw new Error(`--ask needs ${provider.keyVariable}`);
  return {
    ask: createAsker({ apiKey, fetch: nodeFetch, sleep, url: provider.url, model: provider.model }),
    apiKey,
  };
}

async function main(): Promise<void> {
  const out = option('out') ?? join('eval', 'out', 'compaction-replay');
  if (process.argv.includes('--report')) {
    const saved = readFileSync(join(out, 'rows.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as PointRow);
    let scanned: number | undefined;
    try {
      scanned = (
        JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8')) as { sessionsScanned?: number }
      ).sessionsScanned;
    } catch {
      scanned = undefined;
    }
    finish(out, saved, scanned, false);
    return;
  }

  const root = option('sessions') ?? join(homedir(), '.claude', 'projects');
  if (process.argv.includes('--rescore')) {
    const saved = readFileSync(join(out, 'rows.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as PointRow);
    const pointsBySession = new Map<string, Point[]>();
    const again: PointRow[] = [];
    let stale = 0;
    for (const row of saved) {
      const key = `${row.project}/${row.session}`;
      if (!pointsBySession.has(key)) {
        const source = readFileSync(join(root, row.project, `${row.session}.jsonl`), 'utf8');
        pointsBySession.set(key, findPoints(parse(source)));
      }
      const scored = rescore(row, pointsBySession.get(key) ?? []);
      if (!scored && row.kind === 'real') {
        throw new Error(`no point matches a saved real row in ${key}`);
      }
      if (!scored) stale += 1;
      again.push(scored ?? row);
    }
    let scanned: number | undefined;
    try {
      scanned = (
        JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8')) as { sessionsScanned?: number }
      ).sessionsScanned;
    } catch {
      scanned = undefined;
    }
    writeFileSync(
      join(out, 'rows.jsonl'),
      again.map((row) => JSON.stringify(row)).join('\n') + '\n',
    );
    console.error(`rescored ${saved.length - stale} rows; ${stale} simulated rows kept as saved`);
    finish(out, again, scanned, false);
    return;
  }
  const { ask, apiKey } = askerFor(process.argv.includes('--ask'), option('provider'), process.env);
  const wait = (ms: number) => sleep(ms, undefined, { ref: false });

  const rows: PointRow[] = [];
  const files = sessionFiles(root, option('exclude'), option('project'));
  for (const file of files) {
    const source = readFileSync(file.path, 'utf8');
    rows.push(
      ...(await replaySession(
        parse(source),
        { session: file.session, project: file.project },
        ask,
        wait,
        apiKey === '' ? [] : [apiKey],
        Number(option('budget') ?? DEFAULT_COMPACTION_OPTIONS.budgetChars),
      )),
    );
  }
  finish(out, rows, files.length, true);
}

if (import.meta.url === `file://${process.argv[1] ?? ''}`) await main();
