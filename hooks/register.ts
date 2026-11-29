import type { EngineInterface, PluginOptions, Register } from 'claude-code';

import { createAsker, type Fetch } from '../src/decision/client.ts';
import { resolveProvider, type Provider } from '../src/decision/providers.ts';
import {
  checkStop,
  DEFAULT_STOP_CHECK_OPTIONS,
  type StopCheckOptions,
} from '../src/features/stop-check/check.ts';
import { shadowCompaction, type CompactMessage } from '../src/features/compaction/compaction.ts';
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
  compaction: 'off' | 'shadow';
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
    compaction: text(options, 'compaction') === 'off' ? 'off' : 'shadow',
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

async function entries($: EngineInterface): Promise<LedgerEntry[]> {
  return parseLedger(await readLedger($));
}

function ledgerSettings(config: Config): { mode: Mode; provider: string; model: string } {
  return { mode: config.stopCheck, provider: config.provider.id, model: config.model };
}

type CompactInput = {
  trigger: string;
  agentId?: string;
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
};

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

/**
 * Shadow only: the compaction's result is returned as received, and the list
 * is worked out after it, off the compaction's path.
 */
export async function onCompact<E extends CompactInput, R extends CompactOutput>(
  config: Pick<Config, 'compaction'>,
  deps: CompactionDeps,
  e: E,
  next: (e: E) => Promise<R>,
): Promise<R> {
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
  const inputHandles = new Set(e.messages.flatMap((m) => (m.handle ? [m.handle] : [])));
  const summaryMessages = out.filter(
    (m) => m.text.trim() !== '' && !(m.handle && inputHandles.has(m.handle)),
  );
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
    } catch (error) {
      deps.log(
        `compaction shadow skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
  return result;
}

export const register: Register = (on, options) => {
  const config = resolveConfig(options);

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'decisions',
      description: 'Show what the decision checks decided this session, or label the last one',
      argumentHint: '[good|bad]',
    });
    return next(e);
  });

  on('command.run', { command: 'decisions' }, async ($, e) => {
    const all = await entries($);
    const last = checkedEntries(all).at(-1);
    const label = e.args.trim();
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
