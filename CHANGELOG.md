# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-27

### Added

- Relance-doublon guard: the same `mesh_send` (recipient, subject) or
  `mesh_ask` (recipient, body) twice within 15 min in one session is blocked
  with an actionable message (check the board/inbox first; a deliberate
  relance = a new subject). The block feeds the promotion ledger (#40).

## [0.3.0] - 2026-12-18

### Added

- The local dev loop (#35).
- Nudge: the delegation guidance rides the subagent tool description (#36).

### Fixed

- Degeneration: the punctuation runs and the identical lines were invisible -
  the loops wrote `--------` / `============` and the mixed `le ==== le ===`
  forms undetected. Three classes now: the word run (6x), the punctuation run
  (15x, a markdown hr stays under), the identical-line repetition (3x) (#38).
- Ruleset: a pack with an invalid rule degrades instead of dying (#37).

## [0.2.1] - 2026-12-14

### Fixed

- The publish step no longer swallows npm's error: auth/permission refusals
  fail at once with npm's message.

## [0.2.0] - 2026-12-14

First published version (the v0.1.0 and v0.2.0 tags of 2026-12-01 never
reached npm; v0.2.0 is re-tagged on the release commit).

### Added

- L1: the shell environment is hardened at hook time (`GIT_EDITOR=true`,
  `PAGER=cat`, `CI=1`, ...): interactive hangs are impossible.
- L2: user-editable rules evaluated through OpenCode's permission engine
  (deny with a readable reason, or ask the operator); shipped packs
  `opencode-ops`, `release-freeze`, `tty-hang`, `agent-spawn`, `destructive`,
  `readonly-mode`; one hot-reloaded user file; inline rules.
- Rule fields `match: "regex"` and `agents: [...]`; every pattern is
  validated and compiled at load; duplicate ids in one file are rejected.
- Matching on the raw command AND without its `VAR=value` prefixes and
  wrappers (`env`, `nice`, `nohup`, `time`, `timeout <n>`, ...).
- Detection: the same failure `promoteAt` times within 30 days = a promotion
  (`promotions.jsonl`, plugin.log, `guardtrail_status`, the TUI).
- `guardtrail_check` (dry run, optional `agent`), the TUI sidebar and
  `/guardtrail` commands (status, promotions, rules, check, freeze on|off).
- The publish workflow refuses a tag that does not match package.json.

### Changed

- The plan/review read-only enforcement is the `readonly-mode` pack (user
  editable, `agents`-scoped) instead of hardcoded lists.
- Packs: precise patterns (no more `rm -rf /tmp/x`, `ping srv-fr1`,
  `systemctl status opencode`, `ssh -o BatchMode=yes`, `psql -c` false
  positives; `git push -f`, `dd ... of=/dev/sda`, `bun publish` now caught).
- A deny signature is `<action>|denied:<rule id>` (the rule is the loop).

### Removed

- The plan-mode system preamble (the native plan agent already carries its
  instructions; ours contradicted its plan-dir allowance and cost tokens on
  every request).
- The edit deny for the native `plan` agent (it blocked the plan directory
  the host allows).
- The `longTaskMs` option and the plugin.log detach hint (unused threshold,
  nobody read the hint; OpenCode's background notice already guides the agent).

### Fixed

- A chained command (`ls && rm -rf x`) no longer hides a write from a
  read-only agent (every parsed command is checked, not the first one).
- The tools registration is disposed with the plugin (no duplicate tools after
  a reload).
- Detection can never break a tool call (store errors are logged).
- `freeze off` removes the marker instead of leaving `freeze.off.<ts>` files.
- A deleted invalid user rules file clears its error.
- Rules are composed and compiled once per user-file change (was: per
  evaluation), promotions listed in one query (was: N+1).
