import { abridge } from '../../core/transcript.ts';

export const MAX_FILES = 300;
export const FILE_DIFF_CHARS = 3000;
export const TOTAL_DIFF_CHARS = 48_000;

/** A binary file has no line counts. */
export type FileChange = { path: string; added: number | null; removed: number | null };

export type ChangeInput = {
  files: readonly FileChange[];
  diff: string;
  declaredClass?: string;
};

export type ChangeState = {
  declared_class?: string;
  totals: { files: number; added: number; removed: number; binary_files: number };
  files: FileChange[];
  files_omitted: number;
  diff: string;
  diff_sections_omitted: number;
};

export type ChangeStats = {
  files: number;
  added: number;
  removed: number;
  files_omitted: number;
  diff_sections_omitted: number;
  diff_chars_sent: number;
};

/** Reads `git diff --numstat -z --no-renames`: `added<TAB>removed<TAB>path` and a NUL per file. */
export function parseNumstat(text: string): FileChange[] {
  const files: FileChange[] = [];
  for (const entry of text.split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
    if (!match) continue;
    files.push({
      path: match[3] as string,
      added: match[1] === '-' ? null : Number(match[1]),
      removed: match[2] === '-' ? null : Number(match[2]),
    });
  }
  return files;
}

export function splitDiff(diff: string): string[] {
  return diff.split(/^(?=diff --git )/m).filter((section) => section.startsWith('diff --git '));
}

/**
 * The state sent to the model. Each file's section is redacted first and cut
 * after, so a secret is never cut in half and left partly visible; sections
 * are taken in git's order until the total cap is reached.
 */
export function changeState(
  input: ChangeInput,
  redact: (text: string) => string,
): { state: ChangeState; stats: ChangeStats } {
  const counted = input.files.filter((file) => file.added !== null && file.removed !== null);
  const added = counted.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = counted.reduce((sum, file) => sum + (file.removed ?? 0), 0);

  const shownFiles = input.files
    .slice(0, MAX_FILES)
    .map((file) => ({ ...file, path: redact(file.path) }));

  const sections = splitDiff(input.diff);
  const kept: string[] = [];
  let total = 0;
  for (const section of sections) {
    const text = abridge(redact(section), FILE_DIFF_CHARS);
    if (total + text.length > TOTAL_DIFF_CHARS) break;
    kept.push(text);
    total += text.length;
  }
  const diff = kept.join('');

  const state: ChangeState = {
    ...(input.declaredClass ? { declared_class: input.declaredClass } : {}),
    totals: {
      files: input.files.length,
      added,
      removed,
      binary_files: input.files.length - counted.length,
    },
    files: shownFiles,
    files_omitted: Math.max(0, input.files.length - MAX_FILES),
    diff,
    diff_sections_omitted: sections.length - kept.length,
  };
  return {
    state,
    stats: {
      files: input.files.length,
      added,
      removed,
      files_omitted: state.files_omitted,
      diff_sections_omitted: state.diff_sections_omitted,
      diff_chars_sent: diff.length,
    },
  };
}
