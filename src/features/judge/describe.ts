export const CONTRACT_VERSION = '1.1';

type Arg = {
  name: string;
  kind: 'option' | 'flag' | 'positional';
  type?: 'string' | 'path' | 'number';
  required: boolean;
  repeatable: boolean;
  means: string;
  values?: string[];
  conflicts_with?: string[];
};

const option = (
  name: string,
  type: NonNullable<Arg['type']>,
  means: string,
  extra: Partial<Arg> = {},
): Arg => ({ name, kind: 'option', type, required: false, repeatable: false, means, ...extra });

const ARGS: Arg[] = [
  option(
    '--base',
    'string',
    'The git revision the change is measured against; required unless --replay is given.',
    { conflicts_with: ['--replay'] },
  ),
  option(
    '--head',
    'string',
    'The git revision that holds the change; HEAD when left out. Uncommitted edits are not judged.',
    { conflicts_with: ['--replay'] },
  ),
  option(
    '--provider',
    'string',
    'The decision model asked; DECISION_AGENT_KIT_PROVIDER, then subq, when left out.',
    {
      values: ['subq', 'jev'],
    },
  ),
  option(
    '--threshold',
    'number',
    'The score from 0 to 1 at or above which the change is held; 0.5 when left out.',
  ),
  option(
    '--class',
    'string',
    'The garita risk class the change is judged under, recorded in the verdict.',
  ),
  option(
    '--replay',
    'path',
    'A JSON Lines file of recorded changes to judge, each with an id, a base and a head; prints one report per line and a summary.',
    { conflicts_with: ['--base', '--head'] },
  ),
];

const SCORE_ARGS: Arg[] = [
  option('--base', 'string', 'The git revision the change is measured against.', {
    required: true,
  }),
  ...ARGS.filter((arg) => arg.name !== '--base' && arg.name !== '--replay').map(
    ({ conflicts_with: _, ...arg }) => arg,
  ),
];

const EXIT_CODES = [
  {
    code: 0,
    means:
      'The change passed: its score is below the threshold. For a replay: every line was judged, whatever the scores.',
  },
  { code: 1, means: 'The change is held: its score is at or above the threshold.' },
  {
    code: 2,
    means:
      'The check could not run: a usage error, a missing key, a git or provider failure, a timeout, or a replay with nothing to judge. The report is a not-run report.',
  },
];

const SCORE_EXIT_CODES = [
  {
    code: 0,
    means: 'The change was scored, whatever the score; the caller applies its threshold.',
  },
  { code: 2, means: 'The change could not be scored. The output is a not-run report.' },
];

const EDIT_EXIT_CODES = [
  {
    code: 0,
    means:
      'The edit was judged: stdout is one JSON object {verdict, reason}, verdict allow or escalate (refuse is reserved and not produced yet), and stderr one JSON line with the rule, source and any model advice. Invalid input or an error escalates and still exits 0.',
  },
  { code: 2, means: 'A usage error on the command line, such as an unknown flag.' },
];

const EDIT_STDIN = {
  format: 'json',
  means:
    'One edit to a protected path in the urzua.judge/1 schema: {schema, path, tool, actor, repo, gate, before, after, diff, urzua_version, released_versions, harness_update}. Over 8 MB is escalated.',
};

const ENV = [
  { name: 'SUBQ_API_KEY', means: 'The API key for the subq provider.' },
  { name: 'JEV_API_KEY', means: 'The API key for the jev provider.' },
  {
    name: 'DECISION_AGENT_KIT_PROVIDER',
    means: 'The provider used when --provider is not given: subq or jev.',
  },
  {
    name: 'DECISION_AGENT_KIT_KEY_COMMAND',
    means: 'A command whose output is the API key, run when the provider key variable is not set.',
  },
];

export function describeTool(version: string): Record<string, unknown> {
  return {
    name: 'judge',
    version,
    contract_version: CONTRACT_VERSION,
    system: 1,
    args: [],
    env: ENV,
    config: [],
    log: null,
    commands: [
      {
        name: 'check',
        profile: 'gate',
        kind: 'other',
        safe: true,
        scopes: ['base-ref'],
        metrics: [
          'files',
          'added',
          'removed',
          'files_omitted',
          'diff_sections_omitted',
          'diff_chars_sent',
          'redactions',
          'input_tokens',
        ],
        args: ARGS,
        stdin: null,
        exit_codes: EXIT_CODES,
      },
      {
        name: 'score',
        profile: 'base',
        kind: 'other',
        safe: true,
        scopes: ['base-ref'],
        metrics: [],
        args: SCORE_ARGS,
        stdin: null,
        exit_codes: SCORE_EXIT_CODES,
      },
      {
        name: 'edit',
        profile: 'base',
        kind: 'other',
        safe: true,
        scopes: ['stdin'],
        metrics: [],
        args: ARGS.filter((arg) => arg.name === '--provider'),
        stdin: EDIT_STDIN,
        exit_codes: EDIT_EXIT_CODES,
      },
    ],
  };
}
