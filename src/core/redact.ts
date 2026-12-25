type Pattern = { kind: string; regex: RegExp };

// Where a key can start: not inside a word, but after an escaped newline or tab, as in JSON text.
const START = '(?:(?<![A-Za-z0-9_])|(?<=\\\\[nrt]))';

const PATTERNS: Pattern[] = [
  // The first part is bounded, or taken from the start of its run, so that a long run is read once.
  {
    kind: 'jwt',
    regex: new RegExp(
      `(?:(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}|${START}eyJ[A-Za-z0-9_-]{10,500})(?:\\.[A-Za-z0-9_-]{10,}){2}`,
      'g',
    ),
  },
  { kind: 'api-key', regex: new RegExp(`${START}sk-[A-Za-z0-9_-]{20,}`, 'g') },
  {
    kind: 'github-token',
    regex: new RegExp(`${START}(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})`, 'g'),
  },
  { kind: 'gitlab-token', regex: new RegExp(`${START}glpat-[A-Za-z0-9_-]{20,}`, 'g') },
  { kind: 'aws-key', regex: new RegExp(`${START}A[KS]IA[0-9A-Z]{16}\\b`, 'g') },
  { kind: 'slack-token', regex: new RegExp(`${START}xox[baprs]-[A-Za-z0-9-]{10,}`, 'g') },
  {
    kind: 'service-token',
    regex: new RegExp(`${START}ops_(?:ey[A-Za-z0-9_-]{8,}|[A-Za-z0-9_-]{40,})`, 'g'),
  },
  { kind: 'bearer', regex: new RegExp(`${START}[Bb]earer\\s+[A-Za-z0-9._~+/-]{20,}=*`, 'g') },
  {
    kind: 'authorization',
    regex: /(?<=\bauthorization\\*["']?\s?[=:]\s?\\*["']?(?:basic|token) )[A-Za-z0-9._~+/=-]{8,}/gi,
  },
  { kind: 'url-password', regex: /(?<=:\/\/[^\s/:@"'[]{0,200}:)[^\s/:@"']+(?=@)/g },
  // Also catches transaction and content hashes; losing those in the model's view costs little.
  { kind: 'hex-256', regex: new RegExp(`${START}(?:0x)?[0-9a-fA-F]{64}\\b`, 'g') },
];

const KEY_BEGIN = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_END = /-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const LINE_JOINT = /(?:\\[nr]|[\s>+-]){0,10000}/y;
const KEY_HEADER = /[A-Za-z][A-Za-z-]{0,39}: [^\n\\]{1,100}/y;
// A whole line of the key, so that `password=…` or a path on the next line is not read as one.
const NAME_JOINT = /[A-Za-z0-9+/]{1,200}\\*["']?\s{0,20}[=:]/y;
const KEY_BODY = /[A-Za-z0-9/][A-Za-z0-9+/]{13,10000}={0,2}(?=[\s\\"'`,;)]|-----|$)/y;

/** Where an open private key stops, read a line at a time from the end of its first line, or -1. */
function openKeyEnd(text: string, from: number): number {
  const step = (pattern: RegExp, at: number): number => {
    pattern.lastIndex = at;
    return pattern.test(text) ? pattern.lastIndex : -1;
  };
  let end = -1;
  let headers = 0;
  let at = step(LINE_JOINT, from);
  while (at >= 0) {
    const body = step(KEY_BODY, at);
    // In `databasePassword = …` the name reads as a line of key. It may also follow one directly.
    const joint = step(NAME_JOINT, at);
    const name = joint < 0 ? -1 : text.slice(at, joint).search(SECRET_NAME);
    if (name >= 0) return name >= 40 ? at + name : end;
    if (body >= 0) end = body;
    else if (end >= 0 || headers++ === 4) break;
    const next = body >= 0 ? body : step(KEY_HEADER, at);
    at = next < 0 ? -1 : step(LINE_JOINT, next);
  }
  return end;
}

/**
 * Replaces private keys up to the next end line, or as far as the key reads when
 * its end was cut away. This is code because one pattern for the headers and the
 * body can read the same text in so many ways that it hangs.
 */
function redactKeyBlocks(text: string, replace: (kind: string, value: string) => string): string {
  const ends = [...text.matchAll(KEY_END)].map((match) => match.index + match[0].length);
  let nextEnd = 0;
  let out = '';
  let done = 0;
  for (const begin of text.matchAll(KEY_BEGIN)) {
    if (begin.index < done) continue;
    const from = begin.index + begin[0].length;
    while ((ends[nextEnd] ?? Infinity) < from) nextEnd++;
    const end = ends[nextEnd] ?? openKeyEnd(text, from);
    if (end < 0) continue;
    out +=
      text.slice(done, begin.index) + replace('private-key-block', text.slice(begin.index, end));
    done = end;
  }
  return out + text.slice(done);
}

const SECRET_NAME =
  /SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|API[-_]?KEY|ACCESS[-_]?KEY|PRIVATE[-_]?KEY|MNEMONIC|SEED[-_]PHRASE/i;
const COUNT_NAME = /tokens|token[-_]?(?:budget|count|limit)/i;
const VERSION =
  /^(?:workspace:[*^~]|[\^~]?\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|dev|next|canary|experimental)(?:\.\d+)?)?)$/;
const FLAG_ABOUT = /^--no-|(?:file|path|env|name|type|url|id)$/i;
const PLACEHOLDER = /^\[redacted:[a-z0-9-]+\]$/;
const BARE = /[^\s"']*/y;
const MIN_VALUE = 8;

// A name and what joins it to a value. The name may be quoted, as in JSON, and
// the quotes escaped, as in JSON inside a string. A blank joins only a flag.
const NAME =
  /(?<![A-Za-z0-9_-]|\[redacted:)([A-Za-z0-9_-]+)(\\*(?:["']\]?)?\s*(?::=|[=:])\s*|\]\s*[=:]\s*(?=["'])|[ \t]+(?!-))/g;

/** The end of the quoted value that starts at `from`, or -1 when its line ends first. */
function closingQuote(text: string, from: number, quote: string, escapes: number): number {
  let slashes = 0;
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (char === '\\') {
      slashes++;
      continue;
    }
    if (char === '\n') return -1;
    if (char === quote && (escapes === 0 ? slashes % 2 === 0 : slashes <= escapes)) {
      return at - (escapes === 0 ? 0 : slashes);
    }
    slashes = 0;
  }
  return -1;
}

/** Replaces the value beside each name that reads as a secret's. */
function redactNamed(text: string, replace: (kind: string, value: string) => string): string {
  let out = '';
  let done = 0;
  for (const match of text.matchAll(NAME)) {
    const [whole, name = '', joint = ''] = match;
    const flag = /^[ \t]+$/.test(joint);
    if (!SECRET_NAME.test(name)) continue;
    if (flag && (!name.startsWith('--') || FLAG_ABOUT.test(name))) continue;
    // A name inside a replaced value still counts when its own value lies after it.
    const start = match.index + whole.length;
    if (start < done) continue;

    const [opening = '', slashes = '', quote = ''] =
      /^(\\*)(["'])/.exec(text.slice(start, start + 16)) ?? [];
    const from = start + opening.length;
    // In `'token='` the quote after the name ends a string and opens no value.
    const ends = text[match.index - 1] === quote && !joint.includes(quote);
    let to = quote && !ends ? closingQuote(text, from, quote, slashes.length) : -1;
    if (to < 0) {
      BARE.lastIndex = from;
      to = from + (BARE.exec(text)?.[0].length ?? 0);
    }
    let value = text.slice(from, to);
    if (value.length < MIN_VALUE || /^\s/.test(value)) continue;
    if (!quote || ends)
      value = value.replace(/(?<!\[redacted:[a-z0-9-]{1,40})[,;)}\]\\]{1,16}$/, '');
    if (value === '' || PLACEHOLDER.test(value)) continue;
    const counts = COUNT_NAME.test(name) && /^\d+$/.test(value);
    if ((counts || VERSION.test(value)) && !/PASS|SECRET/i.test(name)) continue;
    out += text.slice(done, from) + replace(flag ? 'secret-flag' : 'secret-assignment', value);
    done = from + value.length;
  }
  return out + text.slice(done);
}

// Ids that name a record, a session, a commit or a time, alone or inside a longer name.
const IDS =
  /(?<![A-Za-z0-9])(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|0[0-9A-HJKMNP-TV-Z]{25}|\d{8}T\d{6}Z?)(?![A-Za-z0-9])|(?<![0-9a-f])(?:0x)?(?:[0-9a-f]{40}|[0-9a-f]{32})(?![0-9a-f])/g;

/**
 * Whether a long run of letters, digits, `-` and `_` reads as a generated key.
 * A key switches between lower case, upper case and digits far more often than
 * a name does, and has a long stretch with no `-` or `_`. Hex, UUIDs, ULIDs and
 * times are left alone: they name commits and records the model has to tell
 * apart.
 */
export function looksRandom(run: string): boolean {
  const parts = run.replace(IDS, '').split(/[-_]/);
  const chars = parts.join('');
  if (chars.length < 28 || /^[0-9a-f]+$/i.test(chars)) return false;
  if (!parts.some((part) => part.length >= 12)) return false;
  if ((chars.match(/\d/g) ?? []).length < 2) return false;
  // The words of a camel-case name count as lower case.
  const plain = chars.replace(/[A-Z][a-z]{2,}/g, (word) => word.toLowerCase());
  const classes = [...plain].map((c) => (c >= '0' && c <= '9' ? 0 : c >= 'a' ? 1 : 2));
  const switches = classes.filter((kind, at) => at > 0 && kind !== classes[at - 1]).length;
  const oneCase = !/[a-z]/.test(chars) || !/[A-Z]/.test(chars);
  return switches / (chars.length - 1) >= (oneCase ? 0.15 : 0.32);
}

export type Redactor = {
  (text: string): string;
  /** How many matches were replaced so far. */
  count: number;
};

/**
 * Replaces credential-shaped text before it leaves the machine. Pattern
 * matching misses secrets with no recognisable shape (a mnemonic, a password,
 * or a UUID or short hex key with no name beside it), so it lowers exposure and
 * does not remove it. Run it on the whole text, before any cut: a cut can leave
 * a piece of a key that no longer has its shape. The number of lines stays the
 * same, so a line number means the same before and after.
 */
export function createRedactor(): Redactor {
  const redact = ((text: string): string => {
    const replace = (kind: string, match: string): string => {
      redact.count += 1;
      return `[redacted:${kind}]${'\n'.repeat(match.split('\n').length - 1)}`;
    };
    let out = redactKeyBlocks(text, replace);
    for (const { kind, regex } of PATTERNS) {
      out = out.replace(regex, (match) => replace(kind, match));
    }
    out = redactNamed(out, replace);
    return out.replace(/[A-Za-z0-9_-]{32,100000}/g, (run) =>
      looksRandom(run) ? replace('random-string', run) : run,
    );
  }) as Redactor;
  redact.count = 0;
  return redact;
}
