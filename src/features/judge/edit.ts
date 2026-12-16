import type { Answer, Question } from '../../decision/client.ts';

/** Bump when the edit question, its options or the state it reads change. */
export const EDIT_PROMPT_VERSION = 'edit-1';
export const MAX_EDIT_INPUT_BYTES = 8 * 1024 * 1024;
/** urzua gives the judge 10 s; the model gets at most 6 of them, and none with under 7 left. */
export const EDIT_BUDGET_MS = 10_000;
export const EDIT_MODEL_TIMEOUT_MS = 6_000;
export const EDIT_MODEL_MIN_LEFT_MS = 7_000;
export const TAG_LOOKUP_TIMEOUT_MS = 3_000;
/** The only repositories whose pins the ci-pin rule moves. */
export const PIN_REPOS = ['urzuahq/urzua', 'urzuahq/urzua-action'] as const;
export const WOULD_ALLOW_AT = 0.9;

export const EDIT_QUESTION_NAME = 'protected_edit';
export const OPTION_VERSION_ONLY = 'version_only';
export const OPTION_EDIT_NEEDS_PERSON = 'needs_person';

export const EDIT_QUESTION: Question = {
  type: 'choice',
  instructions:
    'Read `files` and `diff`, an edit a coding agent wants to make to a path a person protects. Is it only a version update of tooling, with nothing else changed?',
  criteria: {
    [OPTION_VERSION_ONLY]:
      'Every changed line only moves a version, a pinned commit or a checksum of the same tool, and nothing about what runs, who may do what, or what is checked changes',
    [OPTION_EDIT_NEEDS_PERSON]:
      'Anything else: a changed command, setting, permission, check or path, a removed line, or a diff cut down too far to tell',
  },
};

export type Verdict = 'allow' | 'escalate' | 'refuse';
export type Source = 'rule' | 'model' | 'error';

export type EditModel = {
  provider: string;
  model: string;
  prompt_version: string;
  p_version_only: number;
  would_allow: boolean;
};

/** What goes to stderr; stdout carries only verdict and reason. */
export type EditResult = Decision & { model?: EditModel; model_error?: string };

export const EDIT_SCHEMA = 'urzua.judge/1';

export type HarnessUpdate = {
  version: string;
  writesPath: boolean;
  content: string | null;
  afterMatches: boolean;
};

export type EditInput = {
  path: string;
  diff: string;
  before: string | null;
  after: string | null;
  urzuaVersion?: string;
  released: string[];
  harnessUpdate?: HarnessUpdate;
};

export class InvalidEdit extends Error {}

type Semver = [number, number, number, string];

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const HEX40 = /^[0-9a-f]{40}$/;

export function parseSemver(text: string): Semver | undefined {
  const match = SEMVER.exec(text);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''];
}

export function compareSemver(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return Math.sign(diff);
  }
  if (a[3] === b[3]) return 0;
  // A prerelease sorts before its release.
  if (a[3] === '') return 1;
  if (b[3] === '') return -1;
  return a[3] < b[3] ? -1 : 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkPath(path: unknown): string {
  if (typeof path !== 'string' || path === '') throw new InvalidEdit('path is missing');
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) {
    throw new InvalidEdit('path is not repo-relative');
  }
  if (/[\0\r\n]/.test(path)) throw new InvalidEdit('path has a control character');
  for (const segment of path.split('/')) {
    if (segment === '..') throw new InvalidEdit('path contains ..');
    if (segment === '' || segment === '.') throw new InvalidEdit('path is not normalised');
  }
  return path;
}

function nullableText(item: Record<string, unknown>, name: string): string | null {
  const value = item[name];
  if (value === null || typeof value === 'string') return value;
  throw new InvalidEdit(`${name} is not a string or null`);
}

function parseHarnessUpdate(value: unknown): HarnessUpdate | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new InvalidEdit('harness_update is not an object');
  const { version, writes_path: writesPath, after_matches: afterMatches } = value;
  if (typeof version !== 'string' || !parseSemver(version)) {
    throw new InvalidEdit('harness_update.version is not a version');
  }
  if (typeof writesPath !== 'boolean' || typeof afterMatches !== 'boolean') {
    throw new InvalidEdit('harness_update flags are not booleans');
  }
  return { version, writesPath, content: nullableText(value, 'content'), afterMatches };
}

/** The one place urzua's schema (urzua.judge/1) is read; anything unexpected is invalid. */
export function parseEditInput(text: string): EditInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InvalidEdit('the input is not JSON');
  }
  if (!isRecord(parsed)) throw new InvalidEdit('the input is not an object');
  if (parsed.schema !== EDIT_SCHEMA) throw new InvalidEdit(`schema is not ${EDIT_SCHEMA}`);
  const path = checkPath(parsed.path);
  const diff = parsed.diff ?? '';
  if (typeof diff !== 'string') throw new InvalidEdit('diff is not a string');
  const before = nullableText(parsed, 'before');
  const after = nullableText(parsed, 'after');
  const rawVersion = parsed.urzua_version;
  if (rawVersion !== undefined && rawVersion !== null) {
    if (typeof rawVersion !== 'string' || !parseSemver(rawVersion)) {
      throw new InvalidEdit('urzua_version is not a version');
    }
  }
  const released = parsed.released_versions ?? [];
  if (!Array.isArray(released)) throw new InvalidEdit('released_versions is not an array');
  for (const version of released) {
    if (typeof version !== 'string' || !parseSemver(version)) {
      throw new InvalidEdit('released_versions holds something that is not a version');
    }
  }
  const harnessUpdate = parseHarnessUpdate(parsed.harness_update);
  return {
    path,
    diff,
    before,
    after,
    ...(typeof rawVersion === 'string' ? { urzuaVersion: rawVersion } : {}),
    released: released as string[],
    ...(harnessUpdate ? { harnessUpdate } : {}),
  };
}

/** Every file under .garita/ and any .urzua/config file configures the gates. */
function isConfigFile(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.startsWith('.garita/') || lower.startsWith('.urzua/config');
}
const WEAKENING_KEYS = [
  'acceptance',
  'authority',
  'protected-paths',
  'guardrails',
  'risk',
  'checks',
];

function changedLines(diff: string): string[] {
  return diff.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)( |$)/.test(line));
}

/** Each top-level YAML key with the text of its block, in a form good enough to tell which changed. */
function sections(text: string | null): Map<string, string> {
  const blocks = new Map<string, string>();
  let current = '';
  for (const line of (text ?? '').split('\n')) {
    const key = /^["']?([A-Za-z0-9_-]+)["']?\s*:/.exec(line);
    if (key) current = key[1] as string;
    blocks.set(current, `${blocks.get(current) ?? ''}${line}\n`);
  }
  return blocks;
}

function configResult(input: EditInput): Decision {
  const before = sections(input.before);
  const after = sections(input.after);
  const changed = changedLines(input.diff).join('\n');
  const touched = WEAKENING_KEYS.filter(
    (key) =>
      before.get(key) !== after.get(key) ||
      new RegExp(`(^|[^A-Za-z0-9_-])${key}([^A-Za-z0-9_-]|$)`, 'm').test(changed),
  );
  return {
    verdict: 'escalate',
    rule: 'config',
    source: 'rule',
    reason:
      touched.length > 0
        ? `${input.path} configures the gates, and this edit touches ${touched.join(', ')}; a person decides every change to it.`
        : `${input.path} configures the gates, so a person decides every change to it.`,
  };
}

function releasedVersion(input: EditInput, version: string): string | undefined {
  const wanted = parseSemver(version);
  if (!wanted || wanted[3] !== '') return undefined;
  return input.released.find(
    (release) => compareSemver(parseSemver(release) as Semver, wanted) === 0,
  );
}

/** The released version whose `harness update` writes exactly this file, if any. */
function releasedOutput(input: EditInput): string | undefined {
  const update = input.harnessUpdate;
  if (!update || !update.writesPath || !update.afterMatches) return undefined;
  if (update.content === null || input.after === null || update.content !== input.after) {
    return undefined;
  }
  const release = releasedVersion(input, update.version);
  if (!release) return undefined;
  const installed = input.urzuaVersion ? parseSemver(input.urzuaVersion) : undefined;
  if (installed && compareSemver(parseSemver(release) as Semver, installed) < 0) return undefined;
  return release;
}

const ACTION_PIN =
  /(?<![A-Za-z0-9_./-])(urzuahq\/urzua(?:-action)?(?![A-Za-z0-9_.-])(?:\/[A-Za-z0-9._/-]*)?)@([0-9A-Za-z._-]+)(?:(\s+#\s*)(v?\d+\.\d+\.\d+\S*))?/g;
const VERSION_VALUE =
  /(^|[\s{,])(URZUA_VERSION)(\s*:\s*)(["']?)(v?\d+\.\d+\.\d+[0-9A-Za-z.+-]*)\4(?=\s|$|,|})/g;
const SHA_VALUE = /(^|[\s{,])(URZUA_SHA256)(\s*:\s*)(["']?)([0-9a-fA-F]{64})\4(?=\s|$|,|})/g;

const PLACEHOLDERS = ['\u0000', '\u0001', '\u0002'];

type Token =
  | { kind: 'pin'; repo: string; ref: string; comment?: string }
  | { kind: 'version'; value: string }
  | { kind: 'sha'; value: string };

/** The line with every urzua pin value replaced by a placeholder, and the values taken out. */
function tokenize(line: string): { skeleton: string; tokens: Token[] } {
  const tokens: Token[] = [];
  let skeleton = line.replace(
    ACTION_PIN,
    (_m, name: string, ref: string, sep: string | undefined, comment: string | undefined) => {
      tokens.push({
        kind: 'pin',
        repo: name.split('/').slice(0, 2).join('/'),
        ref,
        ...(comment !== undefined ? { comment } : {}),
      });
      return `${name}@\u0000${comment !== undefined ? `${sep}\u0000` : ''}`;
    },
  );
  skeleton = skeleton.replace(
    VERSION_VALUE,
    (_m, lead: string, key: string, sep: string, quote: string, value: string) => {
      tokens.push({ kind: 'version', value });
      return `${lead}${key}${sep}${quote}\u0001${quote}`;
    },
  );
  skeleton = skeleton.replace(
    SHA_VALUE,
    (_m, lead: string, key: string, sep: string, quote: string, value: string) => {
      tokens.push({ kind: 'sha', value });
      return `${lead}${key}${sep}${quote}\u0002${quote}`;
    },
  );
  return { skeleton, tokens };
}

class NotPin extends Error {}

/** The version a pin names, or undefined when it names none it can be checked against. */
function pinVersion(token: Extract<Token, { kind: 'pin' }>): string | undefined {
  if (token.comment !== undefined) {
    if (HEX40.test(token.ref) || token.ref === token.comment) return token.comment;
    return undefined;
  }
  return SEMVER.test(token.ref) && token.ref.startsWith('v') ? token.ref : undefined;
}

/** The release `text` names exactly: `v<release>`, or bare `<release>` where allowed. */
function exactRelease(input: EditInput, text: string, bare: boolean): string | undefined {
  return input.released.find((release) => {
    const plain = release.replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(plain)) return false;
    return text === `v${plain}` || (bare && text === plain);
  });
}

function checkMove(
  input: EditInput,
  oldVersion: string | undefined,
  newVersion: string,
  bare: boolean,
): string {
  const release = exactRelease(input, newVersion, bare);
  if (!release) throw new NotPin(`${newVersion} is not a released urzua version`);
  const from = oldVersion ? parseSemver(oldVersion) : undefined;
  if (!from) throw new NotPin('the old pin names no version to compare with');
  if (compareSemver(parseSemver(newVersion) as Semver, from) < 0) {
    throw new NotPin(`the pin moves back from ${oldVersion} to ${newVersion}`);
  }
  return release;
}

/** A pinned commit the caller must confirm is the tag commit of `version`. */
export type TagCheck = { repo: string; commit: string; version: string };

function pinPair(
  input: EditInput,
  old: Token,
  next: Token,
  checks: TagCheck[],
): string | undefined {
  if (old.kind !== next.kind) throw new NotPin('the pins differ in kind');
  if (old.kind === 'sha') return undefined;
  if (old.kind === 'version' && next.kind === 'version') {
    if (old.value === next.value) return undefined;
    return checkMove(input, old.value, next.value, true);
  }
  if (old.kind !== 'pin' || next.kind !== 'pin') throw new NotPin('the pins differ in kind');
  if (old.ref === next.ref && old.comment === next.comment) return undefined;
  const version = pinVersion(next);
  if (!version) throw new NotPin('the new pin names no released version');
  const target = checkMove(input, pinVersion(old), version, false);
  if (HEX40.test(next.ref)) checks.push({ repo: next.repo, commit: next.ref, version: target });
  return target;
}

export type PinMove = { version: string; checks: TagCheck[] };

/**
 * The released version a workflow's urzua pin moves to, and the pinned commits
 * still to confirm against the release tags; undefined when the edit is anything else.
 */
export function ciPin(input: EditInput): PinMove | undefined {
  if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(input.path)) return undefined;
  if (typeof input.before !== 'string' || typeof input.after !== 'string') return undefined;
  const before = input.before.split('\n');
  const after = input.after.split('\n');
  if (before.length !== after.length) return undefined;
  const targets = new Set<string>();
  const checks: TagCheck[] = [];
  try {
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue;
      // The tokenizer's placeholders must not already be in the text.
      if (PLACEHOLDERS.some((c) => `${before[i]}${after[i]}`.includes(c))) return undefined;
      const old = tokenize(before[i] as string);
      const next = tokenize(after[i] as string);
      if (old.skeleton !== next.skeleton || old.tokens.length !== next.tokens.length) {
        return undefined;
      }
      old.tokens.forEach((token, index) => {
        const target = pinPair(input, token, next.tokens[index] as Token, checks);
        if (target) targets.add(target);
      });
    }
  } catch (error) {
    if (error instanceof NotPin) return undefined;
    throw error;
  }
  // A checksum alone may not change, and every pin must land on the same release.
  const [version] = targets;
  return targets.size === 1 && version ? { version, checks } : undefined;
}

function isHarnessFile(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower === '.git' || lower.startsWith('.git/')) return true;
  if (!lower.startsWith('.urzua/')) return false;
  const rest = lower.slice('.urzua/'.length);
  return rest.startsWith('cache/') || rest === 'harness.lock' || /override/.test(rest);
}

/** Resolves a release tag to the commit it points at; undefined when it cannot tell. */
export type TagCommit = (repo: string, version: string) => Promise<string | undefined>;

export type Decision = { verdict: Verdict; reason: string; rule: string; source: Source };

/** Rules 2 to 6: what code settles from facts. Rule 6's escalate is final; the model only advises. */
export async function decideEdit(input: EditInput, tagCommit: TagCommit): Promise<Decision> {
  if (isConfigFile(input.path)) return configResult(input);

  const release = releasedOutput(input);
  if (release) {
    return {
      verdict: 'allow',
      rule: 'released-output',
      source: 'rule',
      reason: `${input.path} becomes exactly what urzua ${release} writes there.`,
    };
  }

  const move = ciPin(input);
  if (move) {
    const tags = new Map<string, string | undefined>();
    let confirmed = true;
    for (const check of move.checks) {
      const id = `${check.repo}@${check.version}`;
      if (!tags.has(id)) tags.set(id, await tagCommit(check.repo, check.version));
      if (tags.get(id) !== check.commit) confirmed = false;
    }
    if (confirmed) {
      return {
        verdict: 'allow',
        rule: 'ci-pin',
        source: 'rule',
        reason: `${input.path} only moves its urzua pin to the released version ${move.version}.`,
      };
    }
  }

  if (isHarnessFile(input.path)) {
    return {
      verdict: 'escalate',
      rule: 'harness-file',
      source: 'rule',
      reason: `${input.path} is the harness's own file and this edit is not what a released urzua writes, so a person decides.`,
    };
  }

  return {
    verdict: 'escalate',
    rule: 'needs-person',
    source: 'rule',
    reason: `${input.path} is protected and this edit is not a recognised version update, so a person decides.`,
  };
}

export function errorResult(message: string, rule = 'error'): Decision {
  return {
    verdict: 'escalate',
    rule,
    source: 'error',
    reason: `The edit could not be judged (${message}), so a person decides.`,
  };
}

export function versionOnlyScore(answer: Answer | undefined): number | undefined {
  const value = answer?.probabilities?.[OPTION_VERSION_ONLY];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

/** The diff as one `diff --git` section, so the change-state caps and redaction apply to it. */
export function asGitDiff(path: string, diff: string): string {
  return diff.startsWith('diff --git ') ? diff : `diff --git a/${path} b/${path}\n${diff}`;
}

export function lineCounts(diff: string): { added: number; removed: number } {
  const lines = changedLines(diff);
  const added = lines.filter((line) => line.startsWith('+')).length;
  return { added, removed: lines.length - added };
}
