import { describe, expect, it } from 'vitest';

import { createRedactor, looksRandom } from '../src/core/redact.ts';

// Made up, and joined here so that no whole key sits in the repository.
const KEY = ['q7Rk2Zp9', 'Xv4Tn8Lw', '3Bs6Hd1M', 'y5Jc0Gf7', 'Ua2Ee9'].join('');
const PLAIN = 'correct-horse-battery';

describe('createRedactor', () => {
  it('replaces credential shapes and counts them', () => {
    const redact = createRedactor();
    const out = redact(
      [
        'key sk-abcdefghijklmnopqrstuvwxyz012345',
        'auth: Bearer abcdefghijklmnopqrstuvwxyz.0123456789',
        `hash 0x${'a1'.repeat(32)}`,
        '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
      ].join('\n'),
    );
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz012345');
    expect(out).not.toContain('a1a1a1');
    expect(out).not.toContain('OPENSSH');
    expect(out).toContain('[redacted:api-key]');
    expect(redact.count).toBe(4);
  });

  it('keeps the name of an assigned secret and drops its value', () => {
    const redact = createRedactor();
    expect(redact('DATABASE_PASSWORD="hunter2hunter2"')).toBe(
      'DATABASE_PASSWORD="[redacted:secret-assignment]"',
    );
  });

  it('leaves ordinary text alone', () => {
    const redact = createRedactor();
    const text = 'Read src/core/redact.ts and ran 14 tests in 320ms; commit 3bcac71';
    expect(redact(text)).toBe(text);
    expect(redact.count).toBe(0);
  });

  it.each([
    ['JSON', `{"api_token": "${PLAIN}", "id": 7}`],
    ['JSON inside a string', `"{\\"api_token\\":\\"${PLAIN}\\",\\"id\\":7}"`],
    ['a header name', `x-api-key: ${PLAIN}`],
    ['a flag', `tool --token ${PLAIN} run`],
    ['a query string', `/cb?access_token=${KEY}&refresh_token=${PLAIN}`],
    ['a name beside a scrubbed value', `TOKEN_A=[redacted:api-key]&TOKEN_B=${PLAIN}`],
    ['JSON twice inside a string', String.raw`{\\\"token\\\":\\\"${PLAIN}\\\",\\\"id\\\":7}`],
    ['a value holding a quote', `{"password":"ab\\"cd ${PLAIN}"}`],
    ['a value holding the other quote', `PASSWORD="it's ${PLAIN}"`],
    ['a value with spaces', `--token "one ${PLAIN} two"`],
    ['a name straight after a value', `x-api-key: abcdefgh1;password: ${PLAIN}`],
    ['a long name', `my_password_${'x'.repeat(70)}: ${PLAIN}`],
    ['an index', `env["TOKEN"] = '${PLAIN}'`],
    ['a bracketed name', `c=([DB_PASSWORD]="${PLAIN}")`],
    ['a short declaration', `password := "${PLAIN}"`],
    ['the next line', `password:\n  ${PLAIN}`],
    ['a URL', `postgres://me:${PLAIN}@db.example/app`],
    ['a basic authorization header', `Authorization: Basic ${PLAIN}`],
  ])('drops a named value in %s', (_where, text) => {
    const redact = createRedactor();
    const out = redact(text);
    expect(out).not.toContain(PLAIN);
    expect(out).not.toContain(KEY);
    expect(redact.count).toBeGreaterThan(0);
  });

  it('scrubs a scrubbed text to itself', () => {
    const once = createRedactor()(`{"token": "${KEY}"} --token ${PLAIN} ${KEY}`);
    const again = createRedactor();
    expect(again(once)).toBe(once);
    expect(again.count).toBe(0);
  });

  it('drops a service token whatever its length', () => {
    const token = ['ops', `eyJ${'aGVsbG8'.repeat(100)}`].join('_');
    expect(createRedactor()(`token is ${token}.`)).toBe('token is [redacted:service-token].');
    expect(createRedactor()(token.slice(0, 40))).toBe('[redacted:service-token]');
  });

  it.each([
    ['aws-key', `AKIA${'ABCD'.repeat(4)}`],
    ['github-token', `ghp_${'a1B2'.repeat(9)}`],
    ['gitlab-token', `glpat-${'a1B2'.repeat(5)}`],
    ['slack-token', `xoxb-${'1234'.repeat(5)}`],
    ['api-key', `sk-${'abcd'.repeat(6)}`],
    ['jwt', `eyJ${'abcd'.repeat(5)}.${'efgh'.repeat(5)}.${'ijkl'.repeat(5)}`],
  ])('drops a %s, also after an escaped newline', (kind, key) => {
    expect(createRedactor()(`${key} out\\n${key}\\nend`)).toBe(
      `[redacted:${kind}] out\\n[redacted:${kind}]\\nend`,
    );
  });

  it('leaves one placeholder for a key in a URL or after a name', () => {
    const key = `ghp_${'a1B2'.repeat(9)}`;
    expect(createRedactor()(`https://${key}@host/r password=\\${key}`)).toBe(
      'https://[redacted:github-token]@host/r password=[redacted:secret-assignment]',
    );
  });

  it.each([
    ['plain', '\n'],
    ['twice-escaped', '\\\\n'],
    ['numbered', '\n 2\t'],
  ])('drops an unfinished private key before a whole one, %s lines', (_kind, joint) => {
    const begin = `-----BEGIN ${'PRIVATE KEY'}-----`;
    const body = 'aB3/'.repeat(16);
    const text = [begin, body, '...', body, begin, body, `-----END ${'PRIVATE KEY'}-----`, 'done'];
    const out = createRedactor()(text.join(joint));
    expect(out).not.toContain('aB3/');
    expect(out).toContain('done');
  });

  it('drops two private keys with no line break between them', () => {
    const body = 'aB3/'.repeat(16);
    const key = `-----BEGIN ${'PRIVATE KEY'}-----\n${body}\n-----END ${'PRIVATE KEY'}-----`;
    const out = createRedactor()(`${key}${key} done`);
    expect(out).not.toContain('aB3/');
    expect(out).toContain('done');
  });

  it.each([
    [`password=${PLAIN}`, 'password=[redacted:secret-assignment]'],
    [`clientSecret=${PLAIN}`, 'clientSecret=[redacted:secret-assignment]'],
    [`databasePassword = "${PLAIN}"`, 'databasePassword = "[redacted:secret-assignment]"'],
    [`databasePassword="${PLAIN}"`, 'databasePassword="[redacted:secret-assignment]"'],
    [`databasePassword": '${PLAIN}'`, `databasePassword": '[redacted:secret-assignment]'`],
    ['src/components/Button.tsx was edited', 'src/components/Button.tsx was edited'],
  ])('reads the line after an unfinished private key on its own: %s', (line, expected) => {
    const text = `-----BEGIN ${'PRIVATE KEY'}-----\n${'aB3/'.repeat(16)}\n${line}`;
    expect(createRedactor()(text)).toBe(`[redacted:private-key-block]\n\n${expected}`);
  });

  it('reads six million characters with no break in them', () => {
    expect(createRedactor()('A'.repeat(6_000_000))).toHaveLength(6_000_000);
  });

  it('reads a password shaped like a version or a count as a password', () => {
    const out = createRedactor()('password=123.456.789 TOKENS_PASSWORD=1234567890');
    expect(out).not.toMatch(/456/);
  });

  it.each(['\n', '\r\n', '\\n', '\n    ', '\n+', '\n> '])(
    'drops an encrypted private key with no end, its lines joined by %j',
    (joint) => {
      const lines = [
        `-----BEGIN RSA ${'PRIVATE KEY'}-----`,
        'Proc-Type: 4,ENCRYPTED',
        'DEK-Info: AES-128-CBC,00',
        '',
        'aB3/'.repeat(16),
        'aB3/'.repeat(16),
      ];
      expect(createRedactor()(lines.join(joint))).not.toContain('aB3/');
    },
  );

  it('drops a private key whose end is missing, and keeps the number of lines', () => {
    const text = `-----BEGIN ${'PRIVATE KEY'}-----\n${`${'aB3/'.repeat(16)}\n`.repeat(3)}done`;
    const out = createRedactor()(text);
    expect(out).not.toContain('aB3/');
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
    expect(out).toContain('done');
  });

  it.each([
    '{"max_tokens":12345678,"failed":3}',
    '"js-tokens": "^4.0.0-beta.1", "token-kit": "workspace:*"',
    'run --token-budget 200000000',
    '--no-token requests are refused',
    'a[token] = computeIt(b)',
    'oci://registry:5000:v1@sha256:ab',
    'deploy --token\nsrc/auth/refresh.test.ts:12 failed',
    "log('token: ' + value + ' end')",
    "if (h.startsWith('token=') && user.role !== 'admin') {",
  ])('keeps %s', (text) => {
    expect(createRedactor()(text)).toBe(text);
  });

  it('drops a long random string with no name beside it', () => {
    expect(createRedactor()(`it printed ${KEY}\nthen stopped`)).toBe(
      'it printed [redacted:random-string]\nthen stopped',
    );
  });

  it.each([
    'c0ffee12'.repeat(5),
    '1f0e8a52-93b7-4c1d-8e64-5a7b90c2d3f1',
    'run-2026-01-31T10-20-30-1f0e8a52-93b7-4c1d-8e64-5a7b90c2d3f1',
    '20260131T102030Z-commit-01J8ZQ4T9N6W3R5X7Y2V1K0MBC',
    'spec_3_vectors_25_to_29_select_a_member_by_kind',
    'the-kit-supports-3-decision-models-that-share-1-request-shape',
    `commit_${'c0ffee12'.repeat(5)}-dirty`,
    `config/index-${'c0ffee12'.repeat(4)}.js`,
    'test_sha256_hmac_aes128_x25519_ed25519_p256_v1',
    'index-BxK3j9Zq-chunk-Dp2mXv8A-vendor-C7h2',
    'maximumNumberOfRetriesBeforeTheClientGivesUpV2Or3',
  ])('keeps the ordinary id %s', (id) => {
    const redact = createRedactor();
    expect(redact(`see ${id} for more`)).toBe(`see ${id} for more`);
    expect(redact.count).toBe(0);
  });

  it.each([
    'TOKEN_',
    'token=a,',
    'token:"\\',
    '-eyJaaaaaaaaaaa',
    `-----BEGIN ${'PRIVATE KEY'}-----\n`,
    `-----BEGIN ${'PRIVATE KEY'}-----${`\na: ${' '.repeat(99)}`.repeat(4)}`,
    `-----BEGIN ${'PRIVATE KEY'}----- ${'a: '.repeat(140)}\n`,
    '://a:b:',
    'a-',
    ' ',
  ])('reads a long run of %j in a time that grows with its length', (unit) => {
    const text = `token="${unit.repeat(300_000 / unit.length)}`;
    const started = performance.now();
    createRedactor()(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('looksRandom', () => {
  it('needs 28 letters and digits', () => {
    expect(looksRandom(KEY)).toBe(true);
    expect(looksRandom(KEY.slice(0, 27))).toBe(false);
  });
});
