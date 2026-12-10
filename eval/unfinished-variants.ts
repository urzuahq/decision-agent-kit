import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { checkStop } from '../src/features/stop-check/check.ts';
import { createAsker, type Asker, type Fetch, type Question } from '../src/decision/client.ts';
import { resolveProvider } from '../src/decision/providers.ts';
import { VARIANTS } from './unfinished-wordings.ts';
import { parseSession } from './sessions.ts';

type Key = { session: string; turn: number };

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const nodeFetch: Fetch = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, ok: response.ok, text: await response.text() };
};

function sessionPaths(root: string): Map<string, string> {
  const paths = new Map<string, string>();
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    for (const entry of readdirSync(join(root, project.name), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        paths.set(entry.name.replace(/\.jsonl$/, ''), join(root, project.name, entry.name));
      }
    }
  }
  return paths;
}

/**
 * Asks the chosen turns the stop check's own questions and, in the same
 * request, each named wording of the unfinished and waiting questions. Questions
 * that share a request change each other's scores, so these scores compare the
 * wordings with each other and do not predict how one scores when shipped.
 */
async function main(): Promise<void> {
  const keysPath = option('keys');
  const outPath = option('out');
  if (!keysPath || !outPath) throw new Error('needs --keys <file> and --out <file>');
  const names = (option('variants') ?? '').split(',').filter(Boolean);
  for (const name of names) {
    if (!Object.hasOwn(VARIANTS, name)) throw new Error(`unknown wording ${name}`);
  }
  const root = option('sessions') ?? join(homedir(), '.claude', 'projects');
  const provider = resolveProvider('subq');
  const apiKey = process.env[provider.keyVariable] ?? '';
  if (apiKey === '') throw new Error(`needs ${provider.keyVariable}`);
  const real = createAsker({
    apiKey,
    fetch: nodeFetch,
    sleep,
    url: provider.url,
    model: provider.model,
  });

  const keys = JSON.parse(readFileSync(keysPath, 'utf8')) as Key[];
  const paths = sessionPaths(root);
  const lines: string[] = [];
  let requests = 0;
  for (const key of keys) {
    const path = paths.get(key.session);
    const turn = path
      ? parseSession(readFileSync(path, 'utf8')).find((candidate) => candidate.index === key.turn)
      : undefined;
    if (!turn) continue;
    const extra: Record<string, number> = {};
    const ask: Asker = async (state, questions) => {
      const added: Record<string, Question> = { ...questions };
      for (const name of names) {
        for (const [part, question] of Object.entries(VARIANTS[name] ?? {})) {
          added[`${name}__${part}`] = question;
        }
      }
      const answered = await real(state, added);
      requests += answered.requests;
      for (const [id, answer] of Object.entries(answered.answers)) {
        if (id.includes('__') && typeof answer.noul === 'number') extra[id] = answer.noul;
      }
      return answered;
    };
    const result = await checkStop(turn.messages, turn.answer, ask);
    if (!result.asked) continue;
    lines.push(
      JSON.stringify({
        session: key.session,
        turn: key.turn,
        verdict: result.verdict,
        statesUnfinished: result.probabilities.statesUnfinished,
        needsUser: result.probabilities.needsUser,
        ...extra,
      }),
    );
  }
  writeFileSync(outPath, `${lines.join('\n')}\n`);
  console.log(`scored ${lines.length} of ${keys.length} turns in ${requests} requests`);
}

await main();
