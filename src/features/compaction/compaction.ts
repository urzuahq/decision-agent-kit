import { names } from '../../core/names.ts';
import { createRedactor } from '../../core/redact.ts';
import { inputJson, type Message } from '../../core/transcript.ts';
import type { LedgerEntry } from '../stop-check/ledger.ts';

export type CompactMessage = Message;

export type CompactionOptions = {
  /** Characters the joined list may take. */
  budgetChars: number;
  /** Characters of context kept around a candidate's last appearance. */
  contextChars: number;
};

export const DEFAULT_COMPACTION_OPTIONS: CompactionOptions = {
  budgetChars: 2000,
  contextChars: 200,
};

export type Candidate = {
  name: string;
  /** Index in `messages` of the last message holding it. */
  lastSeen: number;
  /** Number of tool inputs, tool results and messages holding it. */
  count: number;
  context: string;
  protected: boolean;
  seq: number;
};

export type Listed = { name: string; protected?: true };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const EDIT_PATH_KEYS = ['file_path', 'notebook_path'];

function around(text: string, name: string, chars: number): string {
  const at = text.lastIndexOf(name);
  if (at < 0) return name;
  const start = Math.max(0, at - Math.floor((chars - name.length) / 2));
  return text
    .slice(start, start + chars)
    .replace(/\s+/g, ' ')
    .trim();
}

const PLACEHOLDER = /\[redacted:[^\]]*\]/g;
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

function withSecrets(redact: (text: string) => string, secrets: readonly string[]) {
  const known = secrets.filter((secret) => secret.length >= 8);
  return (text: string): string =>
    known.reduce((out, secret) => out.split(secret).join('[redacted:key]'), redact(text));
}

function editedPaths(input: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of EDIT_PATH_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && value !== '') paths.push(value);
  }
  return paths;
}

function newestFirst(a: Candidate, b: Candidate): number {
  return b.lastSeen - a.lastSeen || b.count - a.count || b.seq - a.seq;
}

/**
 * Names in tool inputs, tool results and the person's messages. The messages
 * are taken to start after the previous compaction's summary: the engine
 * puts that summary in place of what it replaced, and the caller hands over
 * only what follows it. Protected: names in the person's current request,
 * the last message they wrote, and paths the agent edited. Text is redacted
 * before names are read from it, so a credential is neither sent nor listed.
 */
export function collectCandidates(
  messages: readonly CompactMessage[],
  chars: number = DEFAULT_COMPACTION_OPTIONS.contextChars,
  secrets: readonly string[] = [],
): Candidate[] {
  const redact = withSecrets(createRedactor(), secrets);
  const found = new Map<string, Candidate>();
  let seq = 0;

  const see = (
    name: string,
    text: string,
    index: number,
    isProtected: boolean,
    anyLength = false,
  ) => {
    if (!anyLength && name.length > chars) return;
    seq += 1;
    const known = found.get(name);
    if (known) {
      known.count += 1;
      known.lastSeen = index;
      known.seq = seq;
      known.context = around(text, name, chars);
      known.protected ||= isProtected;
    } else {
      found.set(name, {
        name,
        lastSeen: index,
        count: 1,
        context: around(text, name, chars),
        protected: isProtected,
        seq,
      });
    }
  };

  const scan = (raw: string, index: number, isProtected: boolean) => {
    const text = redact(raw).replace(PLACEHOLDER, ' ');
    for (const name of names(text)) see(name, text, index, isProtected);
  };

  const request = lastPersonIndex(messages);
  messages.forEach((message, index) => {
    const answered = new Set((message.toolResults ?? []).map((result) => result.tool_use_id));
    if (message.role === 'user') {
      scan(personText(message), index, index === request);
    }
    for (const use of message.toolUses) {
      const json = inputJson(use.input);
      scan(json, index, false);
      if (EDIT_TOOLS.has(use.tool)) {
        for (const path of editedPaths(use.input)) {
          if (redact(path) === path) see(path, json, index, true, true);
        }
      }
      if (use.text !== undefined && !answered.has(use.tool_use_id)) {
        scan(use.text, index, false);
      }
    }
    for (const result of message.toolResults ?? []) {
      scan(result.text, index, false);
    }
  });
  return [...found.values()].sort(newestFirst);
}

function personText(message: CompactMessage): string {
  return message.text.replace(REMINDER, ' ').trim();
}

function lastPersonIndex(messages: readonly CompactMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'user' && personText(message) !== '') return i;
  }
  return -1;
}

/** Names in order while the list, one per line, stays within the budget. */
export function withinBudget(ordered: readonly string[], budget: number): string[] {
  const kept: string[] = [];
  let used = 0;
  for (const name of ordered) {
    const next = used + name.length + (kept.length > 0 ? 1 : 0);
    if (next > budget) break;
    kept.push(name);
    used = next;
  }
  return kept;
}

export type CompactionList = { listed: Listed[]; candidates: Candidate[] };

/**
 * The names to keep: the protected ones first, then the rest, most recently
 * seen first and ties by most often seen, cut to the budget.
 */
export function buildCompactionList(
  messages: readonly CompactMessage[],
  options: CompactionOptions = DEFAULT_COMPACTION_OPTIONS,
  secrets: readonly string[] = [],
): CompactionList {
  const candidates = collectCandidates(messages, options.contextChars, secrets);
  const ordered: Listed[] = [
    ...candidates
      .filter((candidate) => candidate.protected)
      .map((candidate): Listed => ({ name: candidate.name, protected: true })),
    ...candidates
      .filter((candidate) => !candidate.protected)
      .map((candidate): Listed => ({ name: candidate.name })),
  ];
  const fits = new Set(
    withinBudget(
      ordered.map((entry) => entry.name),
      options.budgetChars,
    ),
  );
  return { listed: ordered.filter((entry) => fits.has(entry.name)), candidates };
}

export type ShadowInput = {
  trigger: string;
  messages: readonly CompactMessage[];
  summaryMessages: readonly CompactMessage[];
  tokensBefore?: number;
  tokensAfter?: number;
  options?: CompactionOptions;
  built?: CompactionList;
  /** Strings, such as the provider key, that no name may contain or be part of. */
  secrets?: readonly string[];
  now?: () => number;
};

const LIST_HEADING = 'Keep each of these strings exactly as written somewhere in the summary:';

export function compactionBlock(listed: readonly Listed[]): string {
  return [LIST_HEADING, ...listed.map((entry) => entry.name)].join('\n');
}

export function withList(instructions: string | undefined, block: string): string {
  return instructions === undefined || instructions.trim() === ''
    ? block
    : `${instructions}\n\n${block}`;
}

const NAME_CHAR = /[A-Za-z0-9_./-]/;

function appears(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text[at - 1];
    const after = text[at + name.length];
    if (
      (before === undefined || !NAME_CHAR.test(before)) &&
      (after === undefined ||
        !NAME_CHAR.test(after) ||
        (after === '.' && !NAME_CHAR.test(text[at + name.length + 1] ?? ' ')))
    )
      return true;
  }
  return false;
}

/** The ledger entry for the list a compaction would have been given. Names only. */
export function shadowCompaction(input: ShadowInput): LedgerEntry {
  const now = input.now ?? Date.now;
  const started = now();
  const built = input.built ?? buildCompactionList(input.messages, input.options, input.secrets);
  const summary = input.summaryMessages.map((message) => message.text).join('\n');
  const summaryChars = input.summaryMessages.reduce((sum, message) => sum + message.text.length, 0);
  const inSummary = built.listed.filter((entry) => appears(summary, entry.name)).length;
  const finished = now();
  return {
    at: new Date(finished).toISOString(),
    feature: 'compaction',
    mode: 'shadow',
    trigger: input.trigger,
    ...(input.tokensBefore === undefined ? {} : { tokensBefore: input.tokensBefore }),
    ...(input.tokensAfter === undefined ? {} : { tokensAfter: input.tokensAfter }),
    candidates: built.candidates.length,
    protected: built.candidates.filter((candidate) => candidate.protected).length,
    listed: built.listed,
    inSummary,
    summaryChars,
    ms: finished - started,
  };
}
