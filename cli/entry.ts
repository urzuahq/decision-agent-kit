import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Node before 24.2 has no `import.meta.main`. Trusting it there makes a command
 * print nothing and exit 0, which a gate reads as a pass.
 */
export function isEntryPoint(
  meta: { main?: boolean; url: string },
  script: string | undefined = process.argv[1],
): boolean {
  if (meta.main !== undefined) return meta.main;
  if (script === undefined || !existsSync(script)) return false;
  return realpathSync(script) === realpathSync(fileURLToPath(meta.url));
}
