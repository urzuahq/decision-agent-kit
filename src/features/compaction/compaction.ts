import { names } from '../../core/names.ts';
import { createRedactor } from '../../core/redact.ts';
import { abridge, inputJson, type Message } from '../../core/transcript.ts';
import { DecisionError, type Asker, type Question } from '../../decision/client.ts';
import type { LedgerEntry } from '../stop-check/ledger.ts';

export type CompactMessage = Message;

export type CompactionOptions = {
  /** Probability at or above which a candidate is listed. */
  keepThreshold: number;
  /** Most unprotected candidates put to the model in one request. */
  maxAsked: number;
  /** Characters the joined list may take. */
  budgetChars: number;
  /** Characters of context kept around a candidate's last appearance. */
  contextChars: number;
  /** Characters of the person's request and of the agent's last message. */
  messageChars: number;
  /** Characters the request state may take. */
  requestChars: number;
};

export const DEFAULT_COMPACTION_OPTIONS: CompactionOptions = {
  keepThreshold: 0.5,
  maxAsked: 60,
  budgetChars: 4000,
  contextChars: 200,
  messageChars: 1500,
  requestChars: 16000,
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

export type Listed = { name: string; p?: number; protected?: true };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const EDIT_PATH_KEYS = ['file_path', 'notebook_path'];

const KEEP: Question = {
  type: 'noul',
  instructions:
    'Will the remaining work need this exact string? `context` shows where it was last seen.',
  criteria: {
    false:
      'The string was incidental output, a one-off value, or something already settled, and work can go on without it',
  },
};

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

function lastAgentText(messages: readonly CompactMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'assistant' && message.text.trim() !== '') return message.text;
  }
  return '';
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

export type CompactionList = {
  listed: Listed[];
  source: 'model' | 'rules';
  asked: number;
  requestChars: number;
  inputTokens: number;
  error?: string;
};

export type BuiltState = { state: unknown; asked: Candidate[]; chars: number };

/** The request: the unprotected candidates, newest first, cut until it fits. */
export function buildState(
  messages: readonly CompactMessage[],
  candidates: readonly Candidate[],
  redact: (text: string) => string,
  options: CompactionOptions = DEFAULT_COMPACTION_OPTIONS,
): BuiltState {
  const asked = candidates
    .filter((candidate) => !candidate.protected)
    .sort(newestFirst)
    .slice(0, options.maxAsked);
  const request = messages[lastPersonIndex(messages)];
  const userRequest = abridge(redact(request ? personText(request) : ''), options.messageChars);
  const lastAgentMessage = abridge(redact(lastAgentText(messages)), options.messageChars);
  const build = () => ({
    user_request: userRequest,
    last_agent_message: lastAgentMessage,
    candidates: asked.map((candidate, i) => ({
      id: `n${i + 1}`,
      name: candidate.name,
      context: redact(candidate.context),
    })),
  });
  let state = build();
  while (asked.length > 0 && JSON.stringify(state).length > options.requestChars) {
    asked.pop();
    state = build();
  }
  return { state, asked, chars: JSON.stringify(state).length };
}

function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  sleep: (ms: number) => Promise<unknown>,
): Promise<T> {
  const timeout = sleep(ms).then(() => {
    throw new Error('timeout');
  });
  return Promise.race([work, timeout]);
}

function errorKind(error: unknown): string {
  if (error instanceof DecisionError) return error.errorType;
  return error instanceof Error && error.message === 'timeout' ? 'timeout' : 'error';
}

/**
 * The names to keep: the protected ones first, then the rest by the model's
 * answers when `ask` is given and answers in time, else by rule. Both lists
 * run most recently seen first and are cut to the budget.
 */
export async function buildCompactionList(
  messages: readonly CompactMessage[],
  ask: Asker | undefined,
  timeoutMs: number,
  sleep: (ms: number) => Promise<unknown>,
  options: CompactionOptions = DEFAULT_COMPACTION_OPTIONS,
  secrets: readonly string[] = [],
): Promise<CompactionList & { candidates: Candidate[] }> {
  const candidates = collectCandidates(messages, options.contextChars, secrets);
  const protectedNames = candidates.filter((candidate) => candidate.protected);
  const rest = candidates.filter((candidate) => !candidate.protected);
  const result = {
    listed: [] as Listed[],
    source: 'rules' as 'model' | 'rules',
    asked: 0,
    requestChars: 0,
    inputTokens: 0,
    candidates,
  } as CompactionList & { candidates: Candidate[] };

  let picks: Listed[] = rest.map((candidate) => ({ name: candidate.name }));
  if (ask && rest.length > 0) {
    const redact = withSecrets(createRedactor(), secrets);
    const { state, asked, chars } = buildState(messages, candidates, redact, options);
    result.asked = asked.length;
    result.requestChars = chars;
    const questions: Record<string, Question> = {};
    asked.forEach((_candidate, i) => (questions[`n${i + 1}`] = KEEP));
    try {
      const answer = await withTimeout(ask(state, questions), timeoutMs, sleep);
      result.inputTokens = answer.inputTokens;
      picks = [];
      asked.forEach((candidate, i) => {
        const p = answer.answers[`n${i + 1}`]?.noul;
        if (typeof p === 'number' && Number.isFinite(p) && p >= options.keepThreshold) {
          picks.push({ name: candidate.name, p });
        }
      });
      result.source = 'model';
    } catch (error) {
      result.error = errorKind(error);
    }
  }

  const order = new Map(rest.map((candidate, i) => [candidate.name, i]));
  picks.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
  const ordered: Listed[] = [
    ...protectedNames.map((candidate): Listed => ({ name: candidate.name, protected: true })),
    ...picks,
  ];
  const fits = new Set(
    withinBudget(
      ordered.map((entry) => entry.name),
      options.budgetChars,
    ),
  );
  result.listed = ordered.filter((entry) => fits.has(entry.name));
  return result;
}

export type ShadowInput = {
  trigger: string;
  messages: readonly CompactMessage[];
  summaryMessages: readonly CompactMessage[];
  tokensBefore?: number;
  tokensAfter?: number;
  ask?: Asker;
  timeoutMs: number;
  sleep: (ms: number) => Promise<unknown>;
  options?: CompactionOptions;
  /** Strings, such as the provider key, that no name may contain or be part of. */
  secrets?: readonly string[];
  now?: () => number;
};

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
export async function shadowCompaction(input: ShadowInput): Promise<LedgerEntry> {
  const now = input.now ?? Date.now;
  const started = now();
  const built = await buildCompactionList(
    input.messages,
    input.ask,
    input.timeoutMs,
    input.sleep,
    input.options,
    input.secrets,
  );
  const summary = input.summaryMessages.map((message) => message.text).join('\n');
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
    source: built.source,
    listed: built.listed,
    inSummary,
    requestChars: built.requestChars,
    inputTokens: built.inputTokens,
    ms: finished - started,
    ...(built.error === undefined ? {} : { error: built.error }),
  };
}
