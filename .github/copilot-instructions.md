# Guardtrail Guidelines

Guardrails for OpenCode agents: environment hardening, user-editable rules,
recurrence detection. Controls, not prompts.

## Purpose & Scope

- Two enforcement layers: L1 = the shell env hardening (`src/lib/env.ts`),
  L2 = user rules evaluated through OpenCode's permission engine.
- The rule packs live in `rules/*.json`, compiled by `src/lib/rules.ts`,
  hot-reloaded user file handled by `src/lib/ruleset.ts`.
- These instructions apply to every code change in this repository.

## Commands

- `pnpm verify` = the full gate: `biome check .`, both typechecks, vitest,
  build, smoke-dist. CI runs it; run it before pushing.
- `pnpm format` = `biome format --write .` (the only formatter).
- `pnpm test:coverage` = vitest + the v8 coverage thresholds.

## Code Style

- `biome check .` must pass with zero errors. Biome is the only formatter;
  never hand-format or use another tool.
- Comments explain WHY, never restate the code. English only. Never include
  hostnames, real names or session-specific details in committed artifacts.
- The existing comment voice stays: lowercase descriptive sentences
  ("the rule fires only when..."). Do not rewrite untouched comments.

## Testing

- Vitest. New code carries its own tests; a bug fix lands with a failing
  regression test first.
- The coverage thresholds in `vitest.config.ts` never move down. Cover the
  false branches of every new conditional (a formatter-only PR can still
  drop branch coverage below the gate).
- The shipped packs have a regression table (`tests/lib.guardtrail.test.ts`):
  every pack change adds both a must-fire and a must-not-fire row.

## Rule Pack Conventions

- Glob semantics follow OpenCode's wildcard: `*` any, `?` one char, a
  trailing ` *` also matches the bare command. `"match": "regex"` switches
  the pattern to a JavaScript regex (flag `s`, anchored by the author).
- `"agents": ["plan"]` scopes a rule to OpenCode agent ids; absent = all.
- Same `id` in a later layer replaces the earlier one; `"effect": "off"`
  removes an inherited rule; a duplicate id in one file is an error.
- Every deny `reason` names the non-interactive escape when one exists.

## Example

```json
// Good: precise regex, named escape, scoped agents
{ "id": "hang-ssh", "resource": "ssh *",
  "except": ["ssh *BatchMode=yes*"], "effect": "deny",
  "reason": "ssh may prompt and hang the shell agent: use ssh -o BatchMode=yes" }

// Bad: overbroad glob, no escape named
{ "id": "ssh", "resource": "ssh*", "effect": "deny", "reason": "no ssh" }
```
