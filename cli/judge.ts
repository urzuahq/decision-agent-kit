#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as nodeSleep } from 'node:timers/promises';

import { createRedactor } from '../src/core/redact.ts';
import { DecisionError, createAsker, type Fetch } from '../src/decision/client.ts';
import { DEFAULT_PROVIDER, PROVIDERS, type Provider } from '../src/decision/providers.ts';
import { changeState, parseNumstat } from '../src/features/judge/change.ts';
import { describeTool } from '../src/features/judge/describe.ts';
import {
  EDIT_BUDGET_MS,
  EDIT_MODEL_MIN_LEFT_MS,
  EDIT_MODEL_TIMEOUT_MS,
  EDIT_PROMPT_VERSION,
  EDIT_QUESTION,
  EDIT_QUESTION_NAME,
  InvalidEdit,
  MAX_EDIT_INPUT_BYTES,
  TAG_LOOKUP_TIMEOUT_MS,
  PIN_REPOS,
  WOULD_ALLOW_AT,
  asGitDiff,
  decideEdit,
  errorResult,
  lineCounts,
  parseEditInput,
  versionOnlyScore,
  type EditResult,
} from '../src/features/judge/edit.ts';
import {
  DEFAULT_THRESHOLD,
  JUDGE_QUESTION,
  PROMPT_VERSION,
  QUESTION_NAME,
  checkReport,
  exitCode,
  needsPersonScore,
  notRunReport,
  pinInput,
  replaySummary,
  scoreReport,
  type ErrorKind,
  type Report,
  type ReplayRow,
} from '../src/features/judge/judge.ts';
import { withoutKey } from '../src/features/stop-check/ledger.ts';
import { isEntryPoint } from './entry.ts';
import { resolveKey } from './hook.ts';

export type GitResult = { exitCode: number; stdout: string; stderr: string };

export type Deps = {
  env: Record<string, string | undefined>;
  cwd: string;
  version: string;
  fetch: Fetch;
  sleep: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  now: () => Date;
  /** The longest the provider may take; defaults to TIMEOUT_MS. */
  timeoutMs?: number;
  git: (cwd: string, args: string[]) => Promise<GitResult>;
  runCommand: (argv: string[]) => Promise<{ exitCode: number; stdout: string }>;
  readFile: (path: string) => string;
  /** Standard input, for `edit`; at most MAX_EDIT_INPUT_BYTES and one byte more. */
  readStdin?: () => Promise<string>;
  /** Runs `git ls-remote` with these arguments, for `edit`; nodeLsRemote by default. */
  lsRemote?: (args: string[]) => Promise<GitResult>;
};

export type Output = { stdout: string; exitCode: number; stderr?: string };

export const TIMEOUT_MS = 30_000;

const PROVIDER_CHOICES = ['subq', 'jev'] as const;
const CLASS_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const USAGE =
  'usage: judge edit [--provider subq|jev] < edit.json | judge [check|score] --base <rev> [--head <rev>] [--provider subq|jev] [--threshold <0..1>] [--class <class>] | judge [check] --replay <file.jsonl> [--provider subq|jev] [--threshold <0..1>] [--class <class>]';

class NotRun extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

type Options = {
  base?: string;
  head?: string;
  provider: Provider;
  threshold: number;
  declaredClass: string | null;
  replay?: string;
};

function parseArgs(argv: readonly string[], env: Deps['env']): Options {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [flag, inline] = arg.startsWith('--') ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    if (
      !['--base', '--head', '--provider', '--threshold', '--class', '--replay'].includes(
        flag as string,
      )
    ) {
      throw new NotRun('usage', `unknown argument ${arg}`);
    }
    const value = inline ?? argv[++i];
    if (value === undefined) throw new NotRun('usage', `${flag} needs a value`);
    values.set((flag as string).slice(2), value);
  }

  const providerId = values.get('provider') ?? env.DECISION_AGENT_KIT_PROVIDER ?? DEFAULT_PROVIDER;
  if (!(PROVIDER_CHOICES as readonly string[]).includes(providerId)) {
    throw new NotRun('usage', `--provider must be one of ${PROVIDER_CHOICES.join(', ')}`);
  }

  const rawThreshold = values.get('threshold');
  const threshold = rawThreshold === undefined ? DEFAULT_THRESHOLD : Number(rawThreshold);
  if (
    rawThreshold?.trim() === '' ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1
  ) {
    throw new NotRun('usage', '--threshold must be a number from 0 to 1');
  }

  const declaredClass = values.get('class') ?? null;
  if (declaredClass !== null && !CLASS_NAME.test(declaredClass)) {
    throw new NotRun('usage', '--class must be a garita class name');
  }

  const replay = values.get('replay');
  const base = values.get('base');
  const head = values.get('head');
  if (replay === undefined && base === undefined) {
    throw new NotRun('usage', '--base is required');
  }
  if (replay !== undefined && (base !== undefined || head !== undefined)) {
    throw new NotRun('usage', '--replay takes the revisions from the file, not --base or --head');
  }

  return {
    provider: PROVIDERS[providerId as (typeof PROVIDER_CHOICES)[number]],
    threshold,
    declaredClass,
    ...(base !== undefined ? { base } : {}),
    ...(head !== undefined ? { head } : {}),
    ...(replay !== undefined ? { replay } : {}),
  };
}

type Key = { key: string } | { missing: string };

async function loadKey(deps: Deps, provider: Provider): Promise<Key> {
  try {
    return { key: await resolveKey(deps, provider) };
  } catch (error) {
    return { missing: error instanceof Error ? error.message : String(error) };
  }
}

function checkRev(name: string, rev: string): void {
  if (rev === '' || rev.startsWith('-') || /\s/.test(rev)) {
    throw new NotRun('usage', `${name} is not a revision`);
  }
}

async function must(deps: Deps, cwd: string, args: string[]): Promise<string> {
  const result = await deps.git(cwd, args);
  if (result.exitCode !== 0) {
    throw new NotRun(
      'environment',
      `git ${args[0]} failed: ${createRedactor()(result.stderr.trim()).slice(0, 200) || `exit ${result.exitCode}`}`,
    );
  }
  return result.stdout;
}

async function judgeChange(
  request: { base: string; head: string; cwd: string },
  options: Pick<Options, 'provider' | 'threshold' | 'declaredClass'>,
  key: Key,
  deps: Deps,
): Promise<Report> {
  const tool = { name: 'judge', version: deps.version };
  const started = deps.now().getTime();
  const durationMs = (): number => Math.max(0, deps.now().getTime() - started);
  const apiKey = 'key' in key ? key.key : undefined;
  let commit: string | undefined;
  let tree: string | undefined;
  const controller = new AbortController();
  try {
    if ('missing' in key) throw new NotRun('environment', key.missing);
    checkRev('--base', request.base);
    checkRev('--head', request.head);
    const { provider } = options;
    const revision = async (rev: string): Promise<string> =>
      (
        await must(deps, request.cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
      ).trim();
    const baseCommit = await revision(request.base);
    commit = await revision(request.head);
    tree = (await must(deps, request.cwd, ['rev-parse', `${commit}^{tree}`])).trim();

    const range = `${baseCommit}...${commit}`;
    const numstat = await must(deps, request.cwd, [
      'diff',
      '--numstat',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      range,
      '--',
    ]);
    const files = parseNumstat(numstat);
    if (files.length === 0) throw new NotRun('usage', 'there is no change between base and head');
    const diff = await must(deps, request.cwd, [
      'diff',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '-U3',
      range,
      '--',
    ]);

    const redact = createRedactor();
    const { state, stats } = changeState(
      { files, diff, ...(options.declaredClass ? { declaredClass: options.declaredClass } : {}) },
      redact,
    );

    const ask = createAsker({
      apiKey: apiKey as string,
      fetch: deps.fetch,
      sleep: (ms) => deps.sleep(ms),
      url: provider.url,
      model: provider.model,
      maxRetries: 1,
    });
    const asking = ask(state, { [QUESTION_NAME]: JUDGE_QUESTION });
    asking.catch(() => {});
    const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
    const timer = deps.sleep(timeoutMs, controller.signal).then(
      () => 'timed out' as const,
      () => new Promise<never>(() => {}),
    );
    const answered = await Promise.race([asking, timer]);
    if (answered === 'timed out')
      throw new NotRun('environment', `timed out after ${timeoutMs} ms`);

    const score = needsPersonScore(answered.answers[QUESTION_NAME]);
    if (score === undefined) {
      throw new NotRun('environment', 'the answer has no probability for the needs_person option');
    }
    const policy = { class: options.declaredClass, threshold: options.threshold };
    const pin = `sha256:${createHash('sha256')
      .update(
        pinInput({
          tree,
          base: baseCommit,
          model: provider.model,
          promptVersion: PROMPT_VERSION,
          policy,
        }),
      )
      .digest('hex')}`;
    return checkReport({
      tool,
      durationMs: durationMs(),
      commit,
      base: baseCommit,
      tree,
      provider: provider.id,
      model: provider.model,
      score,
      policy,
      pin,
      examined: { ...stats, redactions: redact.count, input_tokens: answered.inputTokens },
    });
  } catch (error) {
    const kind: ErrorKind = error instanceof NotRun ? error.kind : 'environment';
    const message =
      error instanceof DecisionError || error instanceof Error ? error.message : String(error);
    return notRunReport({
      tool,
      durationMs: durationMs(),
      kind,
      message: withoutKey(message, apiKey),
      ...(commit ? { commit } : {}),
      ...(tree ? { tree } : {}),
    });
  } finally {
    controller.abort();
  }
}

type ReplayItem = {
  id: string | number;
  base: string;
  head: string;
  repo?: string;
  needsPerson?: boolean;
};

function parseReplayLine(line: string): ReplayItem {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new NotRun('usage', 'the line is not JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new NotRun('usage', 'the line is not an object');
  }
  const item = parsed as Record<string, unknown>;
  const { id, base, head, repo } = item;
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new NotRun('usage', 'the line has no id');
  }
  if (typeof base !== 'string' || typeof head !== 'string') {
    throw new NotRun('usage', 'the line needs a base and a head');
  }
  if (repo !== undefined && typeof repo !== 'string')
    throw new NotRun('usage', 'repo is not a string');
  return {
    id,
    base,
    head,
    ...(repo !== undefined ? { repo } : {}),
    ...(typeof item.needs_person === 'boolean' ? { needsPerson: item.needs_person } : {}),
  };
}

async function replay(options: Options, file: string, deps: Deps): Promise<Output> {
  let text: string;
  try {
    text = deps.readFile(resolve(deps.cwd, file));
  } catch (error) {
    throw new NotRun(
      'environment',
      `cannot read ${file}: ${error instanceof Error ? error.message.slice(0, 200) : 'failed'}`,
    );
  }
  const key = await loadKey(deps, options.provider);
  const lines: string[] = [];
  const rows: ReplayRow[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let item: ReplayItem | undefined;
    let report: Report;
    try {
      item = parseReplayLine(line);
      report = await judgeChange(
        {
          base: item.base,
          head: item.head,
          cwd: item.repo ? resolve(deps.cwd, item.repo) : deps.cwd,
        },
        options,
        key,
        deps,
      );
    } catch (error) {
      report = notRunReport({
        tool: { name: 'judge', version: deps.version },
        durationMs: 0,
        kind: error instanceof NotRun ? error.kind : 'internal',
        message: error instanceof Error ? error.message : String(error),
      });
    }
    lines.push(JSON.stringify({ id: item?.id ?? null, ...report }));
    rows.push({
      score: report.verdict?.score ?? null,
      ...(item?.needsPerson !== undefined ? { needsPerson: item.needsPerson } : {}),
    });
  }
  if (rows.length === 0) throw new NotRun('usage', `${file} has no line to judge`);
  const summary = replaySummary(rows);
  lines.push(
    JSON.stringify({
      summary: {
        provider: options.provider.id,
        model: options.provider.model,
        prompt_version: PROMPT_VERSION,
        ...summary,
      },
    }),
  );
  return { stdout: `${lines.join('\n')}\n`, exitCode: summary.not_run > 0 ? 2 : 0 };
}

function parseEditArgs(argv: readonly string[], env: Deps['env']): Provider {
  let providerId = env.DECISION_AGENT_KIT_PROVIDER ?? DEFAULT_PROVIDER;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [flag, inline] = arg.split(/=(.*)/s, 2);
    if (flag !== '--provider') throw new NotRun('usage', `unknown argument ${arg}`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new NotRun('usage', '--provider needs a value');
    providerId = value;
  }
  if (!(PROVIDER_CHOICES as readonly string[]).includes(providerId)) {
    throw new NotRun('usage', `--provider must be one of ${PROVIDER_CHOICES.join(', ')}`);
  }
  return PROVIDERS[providerId as (typeof PROVIDER_CHOICES)[number]];
}

/** Asks the model about an edit the rules escalated; it can only add advice, never allow. */
async function adviseEdit(
  result: EditResult,
  input: { path: string; diff: string },
  provider: Provider,
  deps: Deps,
  started: number,
): Promise<EditResult> {
  const key = await loadKey(deps, provider);
  if ('missing' in key) return result;
  const left = EDIT_BUDGET_MS - (deps.now().getTime() - started);
  if (left < EDIT_MODEL_MIN_LEFT_MS) {
    return { ...result, model_error: `skipped: ${Math.max(0, left)} ms left of the time limit` };
  }
  const controller = new AbortController();
  try {
    const { state } = changeState(
      {
        files: [{ path: input.path, ...lineCounts(input.diff) }],
        diff: asGitDiff(input.path, input.diff),
      },
      createRedactor(),
    );
    const ask = createAsker({
      apiKey: key.key,
      fetch: deps.fetch,
      sleep: (ms) => deps.sleep(ms),
      url: provider.url,
      model: provider.model,
      maxRetries: 0,
    });
    const asking = ask(state, { [EDIT_QUESTION_NAME]: EDIT_QUESTION });
    asking.catch(() => {});
    const timeoutMs = Math.min(deps.timeoutMs ?? EDIT_MODEL_TIMEOUT_MS, EDIT_MODEL_TIMEOUT_MS);
    const timer = deps.sleep(timeoutMs, controller.signal).then(
      () => 'timed out' as const,
      () => new Promise<never>(() => {}),
    );
    const answered = await Promise.race([asking, timer]);
    if (answered === 'timed out') throw new Error(`timed out after ${timeoutMs} ms`);
    const p = versionOnlyScore(answered.answers[EDIT_QUESTION_NAME]);
    if (p === undefined) throw new Error('the answer has no probability for version_only');
    return {
      ...result,
      model: {
        provider: provider.id,
        model: provider.model,
        prompt_version: EDIT_PROMPT_VERSION,
        p_version_only: p,
        would_allow: p >= WOULD_ALLOW_AT,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...result, model_error: withoutKey(createRedactor()(message), key.key).slice(0, 300) };
  } finally {
    controller.abort();
  }
}

/** The commit a release tag points at (the peeled commit of an annotated tag), or undefined. */
async function tagCommit(deps: Deps, repo: string, version: string): Promise<string | undefined> {
  if (!(PIN_REPOS as readonly string[]).includes(repo)) return undefined;
  const tag = `refs/tags/v${version.replace(/^v/, '')}`;
  try {
    const result = await (deps.lsRemote ?? nodeLsRemote)([
      `https://github.com/${repo}`,
      tag,
      `${tag}^{}`,
    ]);
    if (result.exitCode !== 0) return undefined;
    const refs = new Map(
      result.stdout
        .split('\n')
        .map((line) => line.split('\t'))
        .filter((parts): parts is [string, string] => parts.length === 2)
        .map(([sha, ref]) => [ref.trim(), sha.trim()]),
    );
    const commit = refs.get(`${tag}^{}`) ?? refs.get(tag);
    return commit && /^[0-9a-f]{40}$/.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}

function editOutput(result: EditResult, exitCode: number): Output {
  const reason = `${result.rule}: ${result.reason}`.replace(/[\r\n]+/g, ' ').slice(0, 2000);
  return {
    stdout: `${JSON.stringify({ verdict: result.verdict, reason })}\n`,
    stderr: `${JSON.stringify(result)}\n`,
    exitCode,
  };
}

/** Never allows on a failure: invalid input or any error escalates (ADR-4). */
async function judgeEdit(argv: readonly string[], deps: Deps): Promise<Output> {
  const started = deps.now().getTime();
  const provider = parseEditArgs(argv, deps.env);
  let result: EditResult;
  try {
    if (!deps.readStdin) throw new InvalidEdit('no input was given');
    const text = await deps.readStdin();
    if (Buffer.byteLength(text, 'utf8') > MAX_EDIT_INPUT_BYTES) {
      throw new InvalidEdit('the input is over 8 MB');
    }
    const input = parseEditInput(text);
    result = await decideEdit(input, (repo, version) => tagCommit(deps, repo, version));
    if (result.rule === 'needs-person') {
      result = await adviseEdit(result, input, provider, deps, started);
    }
    // Only the rules may allow; whatever ran after them, the verdict they gave stands.
    if (result.verdict === 'allow' && result.source !== 'rule') throw new Error('not a rule allow');
  } catch (error) {
    result =
      error instanceof InvalidEdit
        ? errorResult(error.message, 'invalid-input')
        : errorResult('an internal error');
  }
  return editOutput(result, 0);
}

/** Never throws. Exit 0 for a pass, a describe or any score, 1 for a hold, 2 when it could not run. */
export async function run(argv: readonly string[], deps: Deps): Promise<Output> {
  try {
    if (argv[0] === 'describe') {
      if (argv.length > 1) throw new NotRun('usage', 'describe takes no argument');
      return { stdout: `${JSON.stringify(describeTool(deps.version))}\n`, exitCode: 0 };
    }
    if (argv[0] === 'edit') {
      try {
        return await judgeEdit(argv.slice(1), deps);
      } catch (error) {
        const usage = error instanceof NotRun;
        return editOutput(
          errorResult(
            usage ? `${error.message}; ${USAGE}` : 'an internal error',
            usage ? 'usage' : 'error',
          ),
          usage ? 2 : 0,
        );
      }
    }
    const scoring = argv[0] === 'score';
    const options = parseArgs(scoring || argv[0] === 'check' ? argv.slice(1) : argv, deps.env);
    if (scoring && options.replay !== undefined) {
      throw new NotRun('usage', 'score takes no --replay');
    }
    if (options.replay !== undefined) return await replay(options, options.replay, deps);
    const key = await loadKey(deps, options.provider);
    const report = await judgeChange(
      { base: options.base as string, head: options.head ?? 'HEAD', cwd: deps.cwd },
      options,
      key,
      deps,
    );
    const score = scoring ? scoreReport(report) : undefined;
    if (score) return { stdout: `${JSON.stringify(score)}\n`, exitCode: 0 };
    return { stdout: `${JSON.stringify(report)}\n`, exitCode: exitCode(report) };
  } catch (error) {
    const report = notRunReport({
      tool: { name: 'judge', version: deps.version },
      durationMs: 0,
      kind: error instanceof NotRun ? error.kind : 'internal',
      message:
        error instanceof NotRun && error.kind === 'usage'
          ? `${error.message}; ${USAGE}`
          : error instanceof Error
            ? error.message
            : String(error),
    });
    return { stdout: `${JSON.stringify(report)}\n`, exitCode: 2 };
  }
}

export const nodeGit: Deps['git'] = (cwd, args) =>
  new Promise((done) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', ...args],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 60_000,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (error, stdout, stderr) => {
        done({
          exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout,
          stderr,
        });
      },
    );
  });

/**
 * How `git ls-remote` runs: outside the repo and without inherited git config or GIT_* variables,
 * so an agent's `url.*.insteadOf` cannot redirect the tag lookup.
 */
export function lsRemoteCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
): { argv: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name)));
  return {
    argv: ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'ls-remote', ...args],
    cwd: tmpdir(),
    env: {
      ...clean,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
  };
}

const nodeLsRemote = (args: string[]): Promise<GitResult> =>
  new Promise((done) => {
    const command = lsRemoteCommand(args, process.env);
    execFile(
      'git',
      command.argv,
      { encoding: 'utf8', timeout: TAG_LOOKUP_TIMEOUT_MS, cwd: command.cwd, env: command.env },
      (error, stdout, stderr) => {
        done({ exitCode: error ? 1 : 0, stdout, stderr });
      },
    );
  });

const nodeFetch: Fetch = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, ok: response.ok, text: await response.text() };
};

function runCommand(argv: string[]): Promise<{ exitCode: number; stdout: string }> {
  return new Promise((done) => {
    const [file, ...args] = argv;
    if (!file) {
      done({ exitCode: 1, stdout: '' });
      return;
    }
    execFile(file, args, { timeout: 10_000, encoding: 'utf8' }, (error, stdout) => {
      done({
        exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout,
      });
    });
  });
}

function write(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((done) => {
    if (text === '') done();
    else stream.write(text, () => done());
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    // One byte over the cap is enough for the parser to refuse it.
    if (size > MAX_EDIT_INPUT_BYTES) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const version = (
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    }
  ).version;
  const output = await run(process.argv.slice(2), {
    env: process.env,
    cwd: process.cwd(),
    version,
    fetch: nodeFetch,
    sleep: (ms, signal) => nodeSleep(ms, undefined, { signal }),
    now: () => new Date(),
    git: nodeGit,
    runCommand,
    readFile: (path) => readFileSync(path, 'utf8'),
    readStdin,
  });
  await write(process.stderr, output.stderr ?? '');
  await write(process.stdout, output.stdout);
  // A timeout timer that lost the race would otherwise hold the process open.
  process.exit(output.exitCode);
}

if (isEntryPoint(import.meta)) await main();
