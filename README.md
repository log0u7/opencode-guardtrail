# @log0u7/opencode-guardtrail

Guardrails for OpenCode agents: environment hardening, user-editable rules,
recurrence detection. **Controls, not prompts.**

Agents repeat the same mistakes (git hanging on an editor, forbidden commands,
release actions during a freeze) despite AGENTS.md and memory: a prompt line
is optional for a model. guardtrail turns them into machine-executed controls:

- **L1 environment**: the shell tool's env is hardened at hook time, so
  interactive hangs are impossible (`GIT_EDITOR=true`, `PAGER=cat`, ...).
- **L2 rules**: user-editable rules (shipped packs + one user file) evaluated
  by OpenCode's own permission engine. A rule denies with a readable reason,
  or asks the operator. Only ever tightens, never lowers.
- **Agent modes**: the `readonly-mode` pack keeps `plan`/`review` agents
  read-only on the shell too (the native plan agent only guards edits).
- **Detection**: the same failure twice becomes a *promotion* - a candidate
  for a real control in the repos it came from (lint rule, type, test, CI
  check). Never in guardtrail itself.

Standalone. opencode-memory / opencode-mesh extend it through a filesystem
contract only (same pattern as opencode-mesh `src/lib/memory-sync.ts`). No
cross-plugin import.

## Install

```sh
opencode.json -> plugins: [{ "package": "@log0u7/opencode-guardtrail@0.2.0" }]
```

Then restart OpenCode and run the smoke test (docs/CONFIGURATION.md).

## Dry run

`guardtrail_check` with `{ "command": "git push origin v1.2.3" }` (optionally
`"agent": "plan"`) explains which rule would fire without running anything.
