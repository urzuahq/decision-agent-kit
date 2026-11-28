const TOKEN = /[A-Za-z0-9_./:-]{12,}/g;

/** Long identifier-like strings: paths, names, hashes, flags. Needs a letter and a digit or one of `_./-`; a trailing run of `.` or `:` is punctuation, not part of it (so `dir/..` reads as `dir/`). */
export function names(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.match(TOKEN) ?? []) {
    const token = match.replace(/[.:]+$/, '');
    if (token.length >= 12 && /[A-Za-z]/.test(token) && /[0-9_./-]/.test(token)) found.add(token);
  }
  return [...found];
}
