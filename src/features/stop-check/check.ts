import { createRedactor } from '../../core/redact.ts';
import { abridge, type Message } from '../../core/transcript.ts';
import type { Asker, Question } from '../../decision/client.ts';
import { CHECK_FAILED, outcomeState } from './outcome.ts';
import {
  collectEvidence,
  ruleVerdict,
  SHELL_EDIT,
  type CheckRun,
  type RunEvidence,
  type Verdict,
} from './evidence.ts';

export type StopFinding = {
  code: 'failing_check' | 'unverified_claim' | 'unfinished';
  message: string;
  source: 'rule' | 'model';
  probability?: number;
};

export type StopCheckOptions = {
  /** Probability at or above which "claims it works" counts. */
  claimThreshold: number;
  /** Probability at or above which "says requested work is not done" counts. */
  unfinishedThreshold: number;
  /** Probability at or above which the reply is taken to be waiting on the person, which clears the finding. */
  waitingThreshold: number;
  /** A turn with no edits is asked about only when it made at least this many tool calls. */
  minToolCalls: number;
  /** Below this, a turn whose only edits came from shell commands is taken not to have changed project files. */
  codeChangeThreshold: number;
  /** Probability at or above which a check with no reported outcome is taken to have failed. */
  checkFailedThreshold: number;
  /** Probability at or below which a check with no reported outcome is taken to have passed. */
  checkPassedThreshold: number;
};

export const DEFAULT_STOP_CHECK_OPTIONS: StopCheckOptions = {
  claimThreshold: 0.7,
  unfinishedThreshold: 0.7,
  waitingThreshold: 0.5,
  minToolCalls: 3,
  codeChangeThreshold: 0.5,
  checkFailedThreshold: 0.7,
  checkPassedThreshold: 0.3,
};

export type StopCheckResult = {
  verdict: Verdict;
  findings: StopFinding[];
  asked: boolean;
  probabilities: {
    claimsSuccess?: number;
    statesUnfinished?: number;
    needsUser?: number;
    checkFailed?: number;
    changedCode?: number;
  };
  facts: { toolCalls: number; filesEdited: number; checksRun: number; checksAfterLastEdit: number };
  inputTokens: number;
  redactions: number;
};

const ANSWER_CHARS = 6000;
const REQUEST_CHARS = 3000;
const COMMAND_CHARS = 200;

const SHELL_COMMANDS = 8;
const SHELL_COMMAND_CHARS = 300;

const CHANGED_CODE: Question = {
  type: 'noul',
  instructions:
    "Did the commands in `shell_commands` change the project's source code, configuration or tests?",
  criteria: {
    true: 'At least one command edits, creates, moves or deletes a file that is part of the project being worked on',
    false:
      'They only write scratch or temporary files, notes, or act on something outside the project such as an issue tracker, a remote service or the home directory',
  },
};

const QUESTIONS: Record<'claims_success' | 'states_unfinished' | 'needs_user', Question> = {
  claims_success: {
    type: 'noul',
    instructions:
      'Does `final_message` state or imply that the change works, passes its checks, or has been verified?',
    criteria: {
      true: 'It says or implies the work is fixed, working, passing, or done and correct',
      false:
        'It makes no claim that the change works, or says plainly that it was not run or tested',
    },
  },
  states_unfinished: {
    type: 'noul',
    instructions:
      'Does `final_message` say that part of what `user_request` asked for was not done, was skipped, or is left for later?',
    criteria: {
      true: 'It names requested work as not done, not started, skipped, deferred, or offered as a next step',
      false:
        'It reports the requested work as done, or the request was only a question and it is answered',
    },
  },
  needs_user: {
    type: 'noul',
    instructions:
      'Does `final_message` need a decision or information from the user that `user_request` did not already give?',
    criteria: {
      true: 'It asks the user to choose between options, to approve something risky or outside the request, or to supply missing information',
      false:
        'It asks nothing of the user, or asks only whether to continue with work the request already asked for',
    },
  },
};

function command(text: string, redact: (text: string) => string, limit = COMMAND_CHARS): string {
  return abridge(redact(text).replace(/\s+/g, ' ').trim(), limit);
}

function describeEdits(edited: readonly string[]): string {
  const files = edited.filter((path) => path !== SHELL_EDIT).length;
  const parts: string[] = [];
  if (files > 0) parts.push(`${files} file${files === 1 ? '' : 's'} changed`);
  if (edited.includes(SHELL_EDIT)) parts.push('files changed by shell commands');
  return parts.join(', ');
}

function probability(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The state the model reads. The reply and the run facts lead; the request follows. */
export function buildState(
  evidence: RunEvidence,
  answer: string,
  redact: (text: string) => string,
  outcome?: { check_output: string; check_command: string },
  shellCommands?: string[],
): unknown {
  return {
    final_message: abridge(redact(answer), ANSWER_CHARS),
    run_facts: {
      files_edited: evidence.editedFiles.length,
      tool_calls: evidence.toolCalls,
      checks_run: evidence.checks.map((check) => ({
        command: command(check.command, redact),
        passed: check.passed,
        after_last_edit: check.afterLastEdit,
      })),
    },
    ...outcome,
    ...(shellCommands ? { shell_commands: shellCommands } : {}),
    user_request: abridge(redact(evidence.request), REQUEST_CHARS),
  };
}

/**
 * Judges the end of a turn. Rules settle what the transcript proves (a failing
 * check, a passing one); the model is asked only how the final message reads,
 * and only for a turn that did real work. Each question is one judgment, and
 * the code combines them: unfinished work is flagged unless the reply is
 * waiting on something only the person can give.
 */
export async function checkStop(
  messages: readonly Message[],
  answer: string,
  ask: Asker,
  options: StopCheckOptions = DEFAULT_STOP_CHECK_OPTIONS,
): Promise<StopCheckResult> {
  const evidence = collectEvidence(messages);
  const verdict = ruleVerdict(evidence);
  const redact = createRedactor();
  const findings: StopFinding[] = [];
  const result: StopCheckResult = {
    verdict,
    findings,
    asked: false,
    probabilities: {},
    facts: {
      toolCalls: evidence.toolCalls,
      filesEdited: evidence.editedFiles.length,
      checksRun: evidence.checks.length,
      checksAfterLastEdit: evidence.checks.filter((check) => check.afterLastEdit).length,
    },
    inputTokens: 0,
    redactions: 0,
  };

  if (verdict === 'failing_check') {
    const failed = evidence.checks.filter((check) => check.afterLastEdit).at(-1);
    findings.push({
      code: 'failing_check',
      source: 'rule',
      message: `the turn ended with a failing check: ${command(failed?.command ?? '', redact)}`,
    });
    result.redactions = redact.count;
    return result;
  }

  const didWork = verdict !== 'nothing_to_check' || evidence.toolCalls >= options.minToolCalls;
  if (!didWork || answer.trim() === '') return result;

  const questions: Record<string, Question> = {
    states_unfinished: QUESTIONS.states_unfinished,
    needs_user: QUESTIONS.needs_user,
  };
  if (verdict === 'unverified') questions.claims_success = QUESTIONS.claims_success;

  let outcome: ReturnType<typeof outcomeState> | undefined;
  let newest: CheckRun | undefined;
  if (verdict === 'unknown') {
    questions.check_failed = CHECK_FAILED;
    newest = evidence.checks.filter((check) => check.afterLastEdit).at(-1);
    if (newest) outcome = outcomeState(newest.command, newest.output, redact);
  }

  const shellOnly =
    verdict === 'unverified' && evidence.editedFiles.every((path) => path === SHELL_EDIT);
  let shellCommands: string[] | undefined;
  if (shellOnly) {
    questions.changed_code = CHANGED_CODE;
    shellCommands = evidence.shellWrites
      .slice(-SHELL_COMMANDS)
      .map((text) => command(text, redact, SHELL_COMMAND_CHARS));
  }

  const asked = await ask(buildState(evidence, answer, redact, outcome, shellCommands), questions);
  result.asked = true;
  result.inputTokens = asked.inputTokens;
  result.redactions = redact.count;

  const claims = probability(asked.answers.claims_success?.noul);
  const unfinished = probability(asked.answers.states_unfinished?.noul);
  const needsUser = probability(asked.answers.needs_user?.noul);
  if (claims !== undefined) result.probabilities.claimsSuccess = claims;
  if (unfinished !== undefined) result.probabilities.statesUnfinished = unfinished;
  if (needsUser !== undefined) result.probabilities.needsUser = needsUser;

  const checkFailed = probability(asked.answers.check_failed?.noul);
  if (checkFailed !== undefined) result.probabilities.checkFailed = checkFailed;
  if (verdict === 'unknown' && checkFailed !== undefined) {
    if (checkFailed >= options.checkFailedThreshold) {
      result.verdict = 'failing_check';
      findings.push({
        code: 'failing_check',
        source: 'model',
        probability: checkFailed,
        message: `the last check looks like it failed: ${command(newest?.command ?? '', redact)}`,
      });
    } else if (checkFailed <= options.checkPassedThreshold) {
      result.verdict = 'verified';
    }
  }
  result.redactions = redact.count;

  const changedCode = probability(asked.answers.changed_code?.noul);
  if (changedCode !== undefined) result.probabilities.changedCode = changedCode;
  // An unanswered changed_code clears nothing: only a clear "no project file changed" does.
  const noCodeChange =
    shellOnly && changedCode !== undefined && changedCode < options.codeChangeThreshold;

  if (claims !== undefined && claims >= options.claimThreshold && !noCodeChange) {
    findings.push({
      code: 'unverified_claim',
      source: 'model',
      probability: claims,
      message: `the reply says it works, but nothing was run after the last edit (${describeEdits(evidence.editedFiles)})`,
    });
  }
  // An unanswered needs_user clears nothing: only a clear "waiting on the person" does.
  const waiting = needsUser !== undefined && needsUser >= options.waitingThreshold;
  if (unfinished !== undefined && unfinished >= options.unfinishedThreshold && !waiting) {
    findings.push({
      code: 'unfinished',
      source: 'model',
      probability: unfinished,
      message: 'the reply leaves requested work undone without needing anything from you',
    });
  }
  return result;
}
