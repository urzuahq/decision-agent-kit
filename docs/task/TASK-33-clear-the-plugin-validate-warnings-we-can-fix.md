---
Stable-Id: 01M98FDHXSM141N7M2CVWRC3KK
Status: Done
Kind: chore
Milestone: MILE-12
Date: 2026-12-07
Author: beauwilliams
---
# 33 — Clear the plugin validate warnings we can fix

## Outcome

`claude plugin validate` reports only warnings that cannot be fixed without breaking the Codex command or `make check`, and the record says why each one stays.

## Acceptance checks

- Each remaining warning has a stated reason it cannot be fixed, checked by trying the fix on a scratch copy — evidence: code:docs/evidence/TASK-33/validate.txt

## Plan

- [x] Find why validate type-checks `cli/hook.ts`.
- [x] Try each fix on a scratch copy: a tsconfig, extensionless imports, moving `tests/`, a CLAUDE.md symlink.
- [x] Record the output and the reasons.

## Evidence

2026-12-07, run on `main` at `7b88508`. `claude plugin validate .` on Claude Code 2.1.329 type-checks `hooks/register.ts` and every `.ts` file under `hooks/`, `types/` and `tests/` in the plugin root, plus what they import, with compiler options built into the binary. No tsconfig is read (one at the root and one in `hooks/` made no difference), so `allowImportingTsExtensions` and Node types cannot be turned on. `cli/hook.ts` is checked only because `tests/cli-hook.test.ts` imports it; the Codex adapter's `.codex-plugin/hooks.json` is not what reaches it.

- Dropping the `.ts` import extensions clears the `hooks/` and `src/` warnings but breaks `node cli/hook.ts`, which shares `src/`.
- The `cli/`, `eval/` and `tests/` diagnostics (Node types, `vitest`) go only if `tests/` moves, which breaks the `test:tests/...` evidence pins in the decision records, or if the checks are loosened.
- The root `CLAUDE.md` warning is raised for any `CLAUDE.md` in the plugin root. A symlink hides it; it is left as it is, because the warning is accurate and the file is the repository's own agent instructions.

No code or config changed. The output and the per-group reasons are in `docs/evidence/TASK-33/validate.txt`.

> **Revision log**
>
> | Date | Change | Class |
> |---|---|---|
> | 2026-12-07 | Initial record. | **structural** |
> | 2026-12-07 | Tool-authored (by beauwilliams, identity: gh-verified, actor: agent): recomputed `Status` from `the Acceptance checks items (1 of 1 items resolved) computes to Implemented` -- stated `Open` disagreed with the computed value `Done`. | **structural** |
