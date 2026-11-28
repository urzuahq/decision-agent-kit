const TOKEN = /[A-Za-z0-9_./:-]{12,}/g;

/** Long identifier-like strings: paths, names, hashes, flags. Needs a letter and a digit or one of `_./-`. */
export function names(text: string): string[] {
  const found = new Set<string>();
  for (const token of text.match(TOKEN) ?? []) {
    if (/[A-Za-z]/.test(token) && /[0-9_./-]/.test(token)) found.add(token);
  }
  return [...found];
}
