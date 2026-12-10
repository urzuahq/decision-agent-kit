import type { Answer, Question } from '../../decision/client.ts';
import { FILE_DIFF_CHARS, MAX_FILES, TOTAL_DIFF_CHARS } from './change.ts';

/** Bump when the question, its options or the state it reads change: a verdict is pinned to it. */
export const PROMPT_VERSION = 'judge-1';
export const DEFAULT_THRESHOLD = 0.5;
export const SUMMARY_THRESHOLDS = [0.3, 0.5, 0.7] as const;

export const QUESTION_NAME = 'merge_without_person';
export const OPTION_SAFE = 'safe';
export const OPTION_NEEDS_PERSON = 'needs_person';

export const JUDGE_QUESTION: Question = {
  type: 'choice',
  instructions:
    'Read `files` and `diff`, a git change proposed for merge, and `declared_class` when present. Could this change be merged on a green CI run and an agent review alone, with no person looking at it first?',
  criteria: {
    [OPTION_SAFE]:
      'The effect is clear from the diff, it stays within what its paths and size suggest, and a failing test or a reviewer would catch a mistake in it',
    [OPTION_NEEDS_PERSON]:
      'It changes who may do what, how money, keys or data move, a gate or check that guards other changes, a deployment, or anything a test or reviewer would not catch; or the diff shown is cut down too far to tell',
  },
};

/** The probability of the "needs a person" option, or undefined when the answer has none. */
export function needsPersonScore(answer: Answer | undefined): number | undefined {
  const value = answer?.probabilities?.[OPTION_NEEDS_PERSON];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

export type ErrorKind = 'usage' | 'config' | 'environment' | 'internal';

export type Policy = { class: string | null; threshold: number };

export type Verdict = {
  score: number;
  threshold: number;
  pass: boolean;
  provider: string;
  model: string;
  prompt_version: string;
  tree: string;
  task: null;
  class: string | null;
  pin: string;
  receipt: null;
};

export type Report = {
  schema_version: 1;
  tool: { name: string; version: string };
  name: 'judge';
  kind: 'other';
  system: 1;
  status: 'pass' | 'fail' | 'not-run';
  blocking: boolean;
  duration_ms: number;
  examined: Record<string, number>;
  findings: {
    rule: string;
    severity: 'error' | 'warning' | 'info';
    message: string;
    check: string;
  }[];
  commit?: string;
  base?: string;
  tree?: string;
  verdict?: Verdict;
  error?: string;
  error_kinds?: ErrorKind[];
  next_action: null;
  next_action_reason: null;
  next_action_inputs: never[];
  next_action_argv: null;
};

type Common = { tool: Report['tool']; durationMs: number };

const empty = {
  next_action: null,
  next_action_reason: null,
  next_action_inputs: [] as never[],
  next_action_argv: null,
} as const;

/** The text a pin is a hash of: every input a verdict is stale without, in a fixed order. */
export function pinInput(parts: {
  tree: string;
  base: string;
  model: string;
  promptVersion: string;
  policy: Policy;
}): string {
  return JSON.stringify({
    tree: parts.tree,
    base: parts.base,
    model: parts.model,
    prompt_version: parts.promptVersion,
    caps: {
      files: MAX_FILES,
      file_diff_chars: FILE_DIFF_CHARS,
      total_diff_chars: TOTAL_DIFF_CHARS,
    },
    policy: { class: parts.policy.class, threshold: parts.policy.threshold },
  });
}

export function checkReport(
  common: Common & {
    commit: string;
    base: string;
    tree: string;
    provider: string;
    model: string;
    score: number;
    policy: Policy;
    pin: string;
    examined: Record<string, number>;
  },
): Report {
  const pass = common.score < common.policy.threshold;
  return {
    schema_version: 1,
    tool: common.tool,
    name: 'judge',
    kind: 'other',
    system: 1,
    status: pass ? 'pass' : 'fail',
    blocking: !pass,
    duration_ms: common.durationMs,
    examined: common.examined,
    findings: pass
      ? []
      : [
          {
            rule: 'judge/needs-person',
            severity: 'error',
            message: `the model puts the chance this change needs a person at ${common.score.toFixed(2)}, at or above the threshold ${common.policy.threshold}`,
            check: 'judge',
          },
        ],
    commit: common.commit,
    base: common.base,
    tree: common.tree,
    verdict: {
      score: common.score,
      threshold: common.policy.threshold,
      pass,
      provider: common.provider,
      model: common.model,
      prompt_version: PROMPT_VERSION,
      tree: common.tree,
      task: null,
      class: common.policy.class,
      pin: common.pin,
      receipt: null,
    },
    ...empty,
  };
}

/** A check that could not run is never a pass: no verdict, status `not-run`. */
export function notRunReport(
  common: Common & { kind: ErrorKind; message: string; commit?: string; tree?: string },
): Report {
  return {
    schema_version: 1,
    tool: common.tool,
    name: 'judge',
    kind: 'other',
    system: 1,
    status: 'not-run',
    blocking: false,
    duration_ms: common.durationMs,
    examined: {},
    findings: [],
    ...(common.commit ? { commit: common.commit } : {}),
    ...(common.tree ? { tree: common.tree } : {}),
    error: common.message,
    error_kinds: [common.kind],
    ...empty,
  };
}

export type ScoreReport = {
  score: number;
  decision: 'pass' | 'hold';
  threshold: number;
  provider: string;
  model: string;
  latency_ms: number;
  prompt_version: string;
  commit?: string;
  base?: string;
  tree: string;
  pin: string;
};

/** What garita reads from a System 1 scorer; undefined when the check gave no verdict. */
export function scoreReport(report: Report): ScoreReport | undefined {
  const { verdict } = report;
  if (!verdict) return undefined;
  return {
    score: verdict.score,
    decision: verdict.pass ? 'pass' : 'hold',
    threshold: verdict.threshold,
    provider: verdict.provider,
    model: verdict.model,
    latency_ms: report.duration_ms,
    prompt_version: verdict.prompt_version,
    ...(report.commit ? { commit: report.commit } : {}),
    ...(report.base ? { base: report.base } : {}),
    tree: verdict.tree,
    pin: verdict.pin,
  };
}

export function exitCode(report: Report): 0 | 1 | 2 {
  return report.status === 'pass' ? 0 : report.status === 'fail' ? 1 : 2;
}

export type ReplayRow = { score: number | null; needsPerson?: boolean };

export type ThresholdCounts = {
  threshold: number;
  let_through: number;
  held: number;
  /** Labelled "needs a person" and let through; null when no row carries that label. */
  missed: number | null;
  /** Labelled safe and held; null when no row carries that label. */
  wrongly_held: number | null;
};

export type ReplaySummary = {
  items: number;
  ran: number;
  not_run: number;
  labelled_needs_person: number;
  labelled_safe: number;
  thresholds: ThresholdCounts[];
};

export function replaySummary(
  rows: readonly ReplayRow[],
  thresholds: readonly number[] = SUMMARY_THRESHOLDS,
): ReplaySummary {
  const scored = rows.filter((row): row is ReplayRow & { score: number } => row.score !== null);
  const person = scored.filter((row) => row.needsPerson === true);
  const safe = scored.filter((row) => row.needsPerson === false);
  return {
    items: rows.length,
    ran: scored.length,
    not_run: rows.length - scored.length,
    labelled_needs_person: person.length,
    labelled_safe: safe.length,
    thresholds: thresholds.map((threshold) => ({
      threshold,
      let_through: scored.filter((row) => row.score < threshold).length,
      held: scored.filter((row) => row.score >= threshold).length,
      missed: person.length === 0 ? null : person.filter((row) => row.score < threshold).length,
      wrongly_held: safe.length === 0 ? null : safe.filter((row) => row.score >= threshold).length,
    })),
  };
}
