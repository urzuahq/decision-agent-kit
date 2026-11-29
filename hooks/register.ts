import type { EngineInterface, PluginOptions, Register } from 'claude-code';

import { createAsker, type Fetch } from '../src/decision/client.ts';
import { resolveProvider, type Provider } from '../src/decision/providers.ts';
import {
  checkStop,
  DEFAULT_STOP_CHECK_OPTIONS,
  type StopCheckOptions,
} from '../src/features/stop-check/check.ts';
import {
  buildCompactionList,
  compactionBlock,
  shadowCompaction,
  withList,
  type CompactionList,
  type CompactMessage,
} from '../src/features/compaction/compaction.ts';
import {
  formatTrialLine,
  isLabelled,
  lastApplied,
  parseSlot,
  parseTrial,
  trialSummary,
  type Fallback,
  type Slot,
  type TrialLine,
} from '../src/features/compaction/trial.ts';
import {
  checkedEntries,
  findingsNote,
  formatEntry,
  parseLedger,
  skippedEntry,
  stopCheckEntry,
  summarize,
  withoutKey,
  type LedgerEntry,
  type Mode,
} from '../src/features/stop-check/ledger.ts';

type Config = {
  stopCheck: Mode;
  compaction: 'off' | 'shadow' | 'on';
  stopCheckOptions: StopCheckOptions;
  provider: Provider;
  apiKey: string | undefined;
  apiKeyCommand: string[];
  disabledPaths: string[];
  model: string;
  timeoutMs: number;
};

function text(options: PluginOptions, key: string): string | undefined {
  const value = options[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function number(options: PluginOptions, key: string, fallback: number): number {
  const value = options[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function mode(options: PluginOptions, key: string): Mode {
  const value = text(options, key);
  return value === 'off' || value === 'on' ? value : 'shadow';
}

export function resolveConfig(options: PluginOptions): Config {
  const provider = resolveProvider(text(options, 'provider'));
  return {
    stopCheck: mode(options, 'stopCheck'),
    compaction: mode(options, 'compaction'),
    stopCheckOptions: {
      claimThreshold: number(options, 'claimThreshold', DEFAULT_STOP_CHECK_OPTIONS.claimThreshold),
      unfinishedThreshold: number(
        options,
        'unfinishedThreshold',
        DEFAULT_STOP_CHECK_OPTIONS.unfinishedThreshold,
      ),
      waitingThreshold: number(
        options,
        'waitingThreshold',
        DEFAULT_STOP_CHECK_OPTIONS.waitingThreshold,
      ),
      minToolCalls: DEFAULT_STOP_CHECK_OPTIONS.minToolCalls,
      codeChangeThreshold: DEFAULT_STOP_CHECK_OPTIONS.codeChangeThreshold,
      checkFailedThreshold: DEFAULT_STOP_CHECK_OPTIONS.checkFailedThreshold,
      checkPassedThreshold: DEFAULT_STOP_CHECK_OPTIONS.checkPassedThreshold,
    },
    provider,
    apiKey: text(options, 'apiKey'),
    apiKeyCommand: (text(options, 'apiKeyCommand') ?? '').split(/\s+/).filter(Boolean),
    disabledPaths: (text(options, 'disabledPaths') ?? '')
      .split(',')
      .map((path) => path.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    model: text(options, 'model') ?? provider.model,
    timeoutMs: number(options, 'timeoutMs', 8000),
  };
}

export function isDisabledFor(cwd: string, disabledPaths: readonly string[]): boolean {
  return disabledPaths.some((path) => cwd === path || cwd.startsWith(`${path}/`));
}

// The validator wants a literal name in each $.env.get call, so each key
// variable is read by its own case.
async function readKeyVariable($: EngineInterface, name: string): Promise<string | undefined> {
  switch (name) {
    case 'SUBQ_API_KEY':
      return await $.env.get('SUBQ_API_KEY');
    case 'JEV_API_KEY':
      return await $.env.get('JEV_API_KEY');
    case 'LEVANTO_API_KEY':
      return await $.env.get('LEVANTO_API_KEY');
    default:
      return undefined;
  }
}

/** Only the chosen provider's variable is looked up, so another provider's key is never read. */
export async function resolveKey(
  config: Pick<Config, 'apiKey' | 'provider'>,
  lookup: (name: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  return config.apiKey ?? (await lookup(config.provider.keyVariable));
}

const variableKeys = new Map<string, Promise<string | undefined>>();
const commandKeys = new Map<string, Promise<string | undefined>>();

const foundKeys = new Map<string, string>();

/**
 * Shares one lookup per provider. A caller that retries starts a fresh lookup
 * after a failure and sees its error; one that does not reuses the failure for
 * the process and never sees an error.
 */
async function cachedLookup(
  cache: Map<string, Promise<string | undefined>>,
  id: string,
  lookup: () => Promise<string | undefined>,
  retryFailure: boolean,
): Promise<string | undefined> {
  const start = (): Promise<string | undefined> => {
    const pending = lookup().then((key) => key || undefined);
    pending.catch(() => undefined);
    cache.set(id, pending);
    return pending;
  };
  const pending = cache.get(id);
  if (!retryFailure) return (pending ?? start()).catch(() => undefined);
  if (!pending) return start();
  const key = await pending.catch(() => undefined);
  if (key) return key;
  const current = cache.get(id);
  return current && current !== pending ? current : start();
}

/** Throws only for a caller that retries; the command runs only when allowed. */
async function lookupKey(
  $: EngineInterface,
  config: Config,
  allowCommand: boolean,
  retryFailure: boolean,
): Promise<string | undefined> {
  const id = config.provider.id;
  const found = await cachedLookup(
    variableKeys,
    id,
    () => resolveKey(config, (name) => readKeyVariable($, name)),
    retryFailure,
  );
  if (found || !allowCommand || config.apiKeyCommand.length === 0) return found;
  return cachedLookup(
    commandKeys,
    id,
    async () => {
      const ran = await $.process.run(config.apiKeyCommand, { timeoutMs: 10_000 });
      return ran.exitCode === 0 ? ran.stdout.trim() : undefined;
    },
    retryFailure,
  );
}

async function apiKey($: EngineInterface, config: Config): Promise<string> {
  const cached = foundKeys.get(config.provider.id);
  if (cached) return cached;
  const key = await lookupKey($, config, true, true);
  if (!key) {
    throw new Error(
      `no ${config.provider.name} API key: set apiKey, ${config.provider.keyVariable} or apiKeyCommand`,
    );
  }
  foundKeys.set(config.provider.id, key);
  return key;
}

async function ledgerPath($: EngineInterface): Promise<string> {
  const home = (await $.env.get('HOME')) ?? '';
  return `${home}/.claude/decision-agent-kit/ledger/${await $.session.id()}.jsonl`;
}

async function readLedger($: EngineInterface): Promise<string> {
  const path = await ledgerPath($);
  return (await $.fs.exists(path)) ? await $.fs.read(path) : '';
}

const queues = new Map<string, Promise<unknown>>();

/** Runs work for one key in order, so each read-then-write of a file sees the last one's result. */
export function serially<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

async function record($: EngineInterface, entry: LedgerEntry): Promise<void> {
  const path = await ledgerPath($);
  await serially(path, async () => {
    const existing = (await $.fs.exists(path)) ? await $.fs.read(path) : '';
    await $.fs.write(path, `${existing}${formatEntry(entry)}`);
  });
}

async function kitPath($: EngineInterface, file: string): Promise<string> {
  const home = (await $.env.get('HOME')) ?? '';
  return `${home}/.claude/decision-agent-kit/${file}`;
}

async function readTrial($: EngineInterface): Promise<TrialLine[]> {
  const path = await kitPath($, 'compaction-trial.jsonl');
  return parseTrial((await $.fs.exists(path)) ? await $.fs.read(path) : '');
}

async function appendTrial($: EngineInterface, line: TrialLine): Promise<void> {
  const path = await kitPath($, 'compaction-trial.jsonl');
  await serially(path, async () => {
    const existing = (await $.fs.exists(path)) ? await $.fs.read(path) : '';
    await $.fs.write(path, `${existing}${formatTrialLine(line)}`);
  });
}

async function takeSlot($: EngineInterface): Promise<Slot> {
  try {
    const path = await kitPath($, 'compaction-trial.json');
    return await serially(path, async () => {
      let taken: Slot = 'on';
      try {
        taken = parseSlot((await $.fs.exists(path)) ? await $.fs.read(path) : undefined);
      } catch {
        taken = 'on';
      }
      try {
        await $.fs.write(path, JSON.stringify({ next: taken === 'on' ? 'shadow' : 'on' }));
      } catch {
        $.ui.log('compaction trial failed: slot');
        return 'on';
      }
      return taken;
    });
  } catch {
    return 'on';
  }
}

async function entries($: EngineInterface): Promise<LedgerEntry[]> {
  return parseLedger(await readLedger($));
}

function ledgerSettings(config: Config): { mode: Mode; provider: string; model: string } {
  return { mode: config.stopCheck, provider: config.provider.id, model: config.model };
}

type CompactInput = {
  trigger: string;
  agentId?: string;
  instructions?: string;
  messages: readonly (CompactMessage & { handle?: string })[];
};
type CompactOutput = {
  skip?: string;
  messages?: readonly (CompactMessage & { handle?: string })[];
  tokensBefore?: number;
  tokensAfter?: number;
};

export type CompactionDeps = {
  disabled: () => Promise<boolean>;
  previousSummary: () => Promise<readonly string[]>;
  /** Keys to remove from the list; never sent or handed to anything else, and never throws. */
  knownSecrets: () => Promise<readonly string[]>;
  record: (entry: LedgerEntry) => Promise<void>;
  log: (text: string) => void;
  background: (work: () => Promise<void>) => void;
  /** Reads the machine's slot and writes the other one back; never throws. */
  takeSlot: () => Promise<Slot>;
  trial: (line: DistributiveOmit<TrialLine, 'session'>) => Promise<void>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A short fingerprint of a summary message, so the next compaction can leave it out. */
export function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return `${text.length.toString(36)}-${a.toString(36)}-${b.toString(36)}`;
}

export function lastSummaryFingerprints(entries: readonly LedgerEntry[]): string[] {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.feature === 'compaction' && Array.isArray(entry.summaryFingerprints)) {
      return entry.summaryFingerprints.filter((f): f is string => typeof f === 'string');
    }
  }
  return [];
}

const TRIAL_LIMIT_MS = 1000;

type Prepared = { since: CompactInput['messages']; built: CompactionList };

function summaryOf(e: CompactInput, out: NonNullable<CompactOutput['messages']>) {
  const inputHandles = new Set(e.messages.flatMap((m) => (m.handle ? [m.handle] : [])));
  return out.filter((m) => m.text.trim() !== '' && !(m.handle && inputHandles.has(m.handle)));
}

function safeLog(deps: CompactionDeps) {
  return (line: string) => {
    try {
      deps.log(line);
    } catch {
      return;
    }
  };
}

async function prepare(deps: CompactionDeps, e: CompactInput): Promise<Prepared> {
  const [secrets, fingerprints] = await Promise.all([deps.knownSecrets(), deps.previousSummary()]);
  const previous = new Set(fingerprints);
  const since = e.messages.filter(
    (m) => !(m.role === 'user' && m.text.trim() !== '' && previous.has(fingerprint(m.text))),
  );
  return { since, built: buildCompactionList(since, undefined, secrets) };
}

/**
 * Shadow only: the compaction's result is returned as received, and the list
 * is worked out after it, off the compaction's path. On runs ADR-12's trial.
 */
export async function onCompact<E extends CompactInput, R extends CompactOutput>(
  config: Pick<Config, 'compaction'>,
  deps: CompactionDeps,
  e: E,
  next: (e: E) => Promise<R>,
): Promise<R> {
  if (config.compaction === 'on') return trialCompact(deps, e, next);
  const result = await next(e);
  const out = result.messages;
  if (
    config.compaction === 'off' ||
    e.trigger === 'precompute' ||
    e.agentId !== undefined ||
    !out
  ) {
    return result;
  }
  const summaryMessages = (() => {
    try {
      return summaryOf(e, out);
    } catch {
      return undefined;
    }
  })();
  if (!summaryMessages) return result;
  try {
    deps.background(async () => {
      try {
        if (await deps.disabled()) return;
        const previous = new Set(await deps.previousSummary());
        const since = e.messages.filter(
          (m) => !(m.role === 'user' && m.text.trim() !== '' && previous.has(fingerprint(m.text))),
        );
        const entry = shadowCompaction({
          trigger: e.trigger,
          messages: since,
          summaryMessages,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          secrets: await deps.knownSecrets(),
        });
        await deps.record({
          ...entry,
          summaryMessages: summaryMessages.length,
          leftOut: e.messages.length - since.length,
          summaryFingerprints: summaryMessages.map((m) => fingerprint(m.text)),
        });
      } catch {
        safeLog(deps)('compaction shadow skipped: error');
      }
    });
  } catch {
    safeLog(deps)('compaction shadow skipped: error');
  }
  return result;
}

async function trialCompact<E extends CompactInput, R extends CompactOutput>(
  deps: CompactionDeps,
  e: E,
  next: (e: E) => Promise<R>,
): Promise<R> {
  if (e.trigger === 'precompute' || e.agentId !== undefined) return next(e);
  const log = (line: string) => {
    try {
      deps.log(line);
    } catch {
      return;
    }
  };
  const disabled = await (async () => deps.disabled())().catch(() => true);
  if (disabled) return next(e);
  const slot = await (async () => deps.takeSlot())().catch((): Slot => 'on');
  const text = typeof e.instructions === 'string' ? e.instructions : undefined;
  const given = text !== undefined && text.trim() !== '';
  let preparing: Promise<Prepared> | undefined;
  let fallback: Fallback | undefined;
  let block: string | undefined;
  let ms = 0;
  let sent = e;
  if (slot === 'on') {
    try {
      const started = deps.now();
      const pending = prepare(deps, e);
      preparing = pending;
      pending.catch(() => undefined);
      const outcome = await Promise.race([
        pending.then(
          (prepared) => prepared,
          () => 'error' as const,
        ),
        (async () => deps.sleep(TRIAL_LIMIT_MS))().then(
          () => 'slow' as const,
          () => 'slow' as const,
        ),
      ]);
      ms = deps.now() - started;
      if (outcome === 'error' || outcome === 'slow') fallback = outcome;
      else if (ms > TRIAL_LIMIT_MS) fallback = 'slow';
      else if (outcome.built.listed.length === 0) fallback = 'empty';
      else {
        block = compactionBlock(outcome.built.listed);
        sent = { ...e, instructions: withList(text, block) };
      }
    } catch {
      fallback = 'error';
      block = undefined;
      sent = e;
    }
    if (fallback === 'error' || fallback === 'slow') log(`compaction on fell back: ${fallback}`);
  }

  const failed = (reason: 'threw' | 'skipped') => {
    if (slot !== 'on') return;
    try {
      deps.background(async () => {
        try {
          await deps.trial({
            kind: 'failed',
            at: new Date().toISOString(),
            trigger: e.trigger,
            slot: 'on',
            reason,
          });
        } catch {
          log('compaction trial skipped: error');
        }
      });
    } catch {
      log('compaction trial skipped: error');
    }
  };
  let result: R;
  try {
    result = await next(sent);
  } catch (error) {
    failed('threw');
    throw error;
  }
  if (result.skip !== undefined) {
    failed('skipped');
    return result;
  }
  const out = result.messages;
  if (!out) return result;
  const summaryMessages = (() => {
    try {
      return summaryOf(e, out);
    } catch {
      return [];
    }
  })();
  if (summaryMessages.length === 0) return result;

  try {
    deps.background(async () => {
      try {
        let prepared: Prepared | undefined;
        if (preparing) {
          prepared = await preparing.catch(() => undefined);
        } else {
          const started = deps.now();
          prepared = await prepare(deps, e);
          ms = deps.now() - started;
        }
        const since = prepared?.since ?? e.messages;
        const built = prepared?.built ?? { listed: [], candidates: [] };
        const scored = shadowCompaction({
          trigger: e.trigger,
          messages: since,
          summaryMessages,
          tokensBefore: result.tokensBefore,
          tokensAfter: result.tokensAfter,
          built,
        });
        const entry = {
          ...scored,
          mode: 'on',
          ms,
          slot,
          applied: block ? ('on' as const) : ('shadow' as const),
          ...(fallback ? { fallback } : {}),
          instructionsGiven: given,
          ...(block ? { instructionsIntact: sent.instructions === withList(text, block) } : {}),
          listChars: built.listed.length > 0 ? compactionBlock(built.listed).length : 0,
          summaryMessages: summaryMessages.length,
          leftOut: e.messages.length - since.length,
          summaryFingerprints: summaryMessages.map((m) => fingerprint(m.text)),
        };
        const recorded = (async () => deps.record(entry))().then(
          () => true,
          () => false,
        );
        await deps
          .trial({
            kind: 'entry',
            at: entry.at,
            trigger: e.trigger,
            slot,
            applied: entry.applied,
            ...(fallback ? { fallback } : {}),
            instructionsGiven: given,
            ...(entry.instructionsIntact === undefined
              ? {}
              : { instructionsIntact: entry.instructionsIntact }),
            listedCount: built.listed.length,
            inSummary: scored.inSummary as number,
            summaryChars: scored.summaryChars as number,
            listChars: entry.listChars,
          })
          .catch(() => log('compaction trial skipped: error'));
        if (!(await recorded)) log('compaction on skipped: error');
      } catch {
        log('compaction on skipped: error');
      }
    });
  } catch {
    log('compaction on skipped: error');
  }
  return result;
}

export const register: Register = (on, options) => {
  const config = resolveConfig(options);

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'decisions',
      description: 'Show what the decision checks decided this session, or label the last one',
      argumentHint: '[good|bad|bad compaction]',
    });
    return next(e);
  });

  on('command.run', { command: 'decisions' }, async ($, e) => {
    const all = await entries($);
    const last = checkedEntries(all).at(-1);
    const label = e.args.trim().split(/\s+/).join(' ');
    if (label === 'bad compaction') {
      if (config.compaction !== 'on')
        return { text: 'No compaction to label: compaction is not on.' };
      const session = await $.session.id();
      const trial = await readTrial($);
      const target = lastApplied(trial, session);
      if (!target) return { text: 'No compaction to label in this session.' };
      if (isLabelled(trial, session, target.at)) {
        return { text: `The compaction at ${target.at} is already labelled bad.` };
      }
      await appendTrial($, { kind: 'label', label: 'bad', session, at: target.at });
      return { text: `Labelled the compaction at ${target.at} bad.` };
    }
    if (label === 'good' || label === 'bad') {
      if (!last) return { text: 'Nothing to label yet.' };
      await record($, {
        at: new Date().toISOString(),
        feature: 'label',
        label,
        turnId: last.turnId,
      });
      return { text: `Labelled the last stop check ${label}.` };
    }
    const lines = summarize(all, {
      mode: config.stopCheck,
      providerName: config.provider.name,
      model: config.model,
    });
    if (config.compaction === 'on') lines.push(...trialSummary(await readTrial($), Date.now()));
    if (isDisabledFor(await $.session.cwd(), config.disabledPaths)) {
      lines.push('Checks are disabled for this directory.');
    }
    return { text: lines.join('\n') };
  });

  on('session.compact', async ($, e, next) =>
    onCompact(
      config,
      {
        disabled: async () => isDisabledFor(await $.session.cwd(), config.disabledPaths),
        previousSummary: async () => lastSummaryFingerprints(await entries($)),
        knownSecrets: async () => {
          const key = await lookupKey($, config, config.stopCheck !== 'off', false);
          return [...new Set([config.apiKey, key].filter((k): k is string => k !== undefined))];
        },
        record: (entry) => record($, entry),
        log: (line) => $.ui.log(line),
        background: (work) => {
          void (async () => {
            await serially(`compaction:${await $.session.id()}`, work);
          })().catch(() => undefined);
        },
        takeSlot: () => takeSlot($),
        trial: async (line) =>
          appendTrial($, { ...line, session: await $.session.id() } as TrialLine),
        now: () => Date.now(),
        sleep: (ms) => $.clock.sleep(ms),
      },
      e,
      next,
    ),
  );

  on('turn.complete', async ($, e, next) => {
    const settled = await next(e);
    if (config.stopCheck === 'off' || e.agentId !== undefined || e.reason !== 'answer') {
      return settled;
    }
    let key: string | undefined;
    try {
      if (isDisabledFor(await $.session.cwd(), config.disabledPaths)) return settled;
      const started = Date.now();
      const fetch: Fetch = async (url, init) => {
        const response = await $.http.fetch(url, init);
        return { status: response.status, ok: response.ok, text: response.text };
      };
      const sleep = (ms: number): Promise<unknown> => $.clock.sleep(ms);
      const ask = createAsker({
        get apiKey() {
          return key ?? '';
        },
        fetch,
        sleep,
        url: config.provider.url,
        model: config.model,
        maxRetries: 1,
      });
      const messages = await $.session.messages();
      const timeout = sleep(config.timeoutMs).then(() => {
        throw new Error(`timed out after ${config.timeoutMs} ms`);
      });
      const result = await Promise.race([
        checkStop(
          messages,
          e.answer,
          async (state, questions) => {
            key = await apiKey($, config);
            return ask(state, questions);
          },
          config.stopCheckOptions,
        ),
        timeout,
      ]);
      await record(
        $,
        stopCheckEntry(
          ledgerSettings(config),
          e.turnId,
          result,
          Date.now() - started,
          new Date().toISOString(),
        ),
      );
      if (config.stopCheck !== 'on' || result.findings.length === 0) return settled;
      const note = findingsNote(result);
      $.ui.toast(note, { timeoutMs: 12_000 });
      return { ...settled, text: note };
    } catch (error) {
      const reason = withoutKey(error instanceof Error ? error.message : String(error), key);
      $.ui.log(`stop check skipped: ${reason}`);
      try {
        await record(
          $,
          skippedEntry(ledgerSettings(config), e.turnId, reason, new Date().toISOString()),
        );
      } catch {
        // Best effort: the log line above already carries the reason.
      }
      return settled;
    }
  });
};
