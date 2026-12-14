# Configuration

## Options (plugin `options`)

| Option | Type | Default | Meaning |
|---|---|---|---|
| `dataDir` | string | `~/.local/share/opencode-guardtrail` | Store + contract files live here |
| `env` | object | `{}` | Merged over `DEFAULT_ENV`; a `null` value removes the default (the inherited value stays) |
| `packs` | string[] | `["opencode-ops", "release-freeze", "tty-hang", "agent-spawn", "destructive", "readonly-mode"]` | Shipped rule packs to load, in order |
| `rulesFile` | string | `~/.config/opencode/guardtrail.rules.json` | The user rules file (optional, hot-reloaded on mtime change) |
| `rules` | RuleInput[] | `[]` | Inline rules, applied after packs |
| `promoteAt` | number | `2` | Occurrences of one signature before a promotion; integer >= 2 |
| `icons` | boolean | `true` | TUI icons (same as the other log0u7 plugins) |

## L1 environment defaults

`GIT_EDITOR=true`, `GIT_SEQUENCE_EDITOR=true`, `GIT_TERMINAL_PROMPT=0`,
`GIT_PAGER=cat`, `PAGER=cat`, `GH_PROMPT_DISABLED=1`, `CI=1`,
`DEBIAN_FRONTEND=noninteractive`. guardtrail wins over the inherited env;
user options win over defaults; `null` removes a default.

## Rules (user-editable)

Rule shape:

```json
{
  "id": "freeze-git-tag",
  "action": "shell",
  "resource": "git tag *",
  "except": ["git tag", "git tag -l*"],
  "effect": "deny",
  "when": "freeze",
  "reason": "release freeze: tags need the operator's explicit GO"
}
```

Optional fields: `"match": "regex"` (the `resource`/`except` are JavaScript
regexes, anchored by you, flag `s`) and `"agents": ["plan"]` (the rule fires
only for those OpenCode agent ids).

- `resource` = a glob on each parsed command (OpenCode's wildcard semantics:
  `*` any, `?` one char, a trailing ` *` also matches the bare command), or a
  regex with `"match": "regex"`. Each command is matched raw AND without its
  leading `VAR=value` assignments and wrappers (`env`, `command`, `nice`,
  `nohup`, `time`, `exec`, `stdbuf`, `timeout <n>`): a wrapper never hides a rule.
- `except` = globs that suppress the rule for that command.
- `effect`: `deny` | `ask` | `off` (`off` removes a rule inherited from a pack).
- `when`: `always` (default) | `freeze` (only while `<dataDir>/freeze` exists).
- `reason` = required unless `effect` is `off`; shown to the agent.
- `agents` = the OpenCode agent ids the rule applies to (absent = all).
- Same `id` in a later layer replaces the earlier one; the same `id` twice in
  one file is an error. Every pattern is validated (and compiled) at load.

### Shipped packs

- `opencode-ops`: the opencode server is operator-only (`opencode service *`,
  `systemctl start|stop|restart|reload|kill|enable|disable|mask ... opencode`,
  `pkill`/`killall ... opencode`). `systemctl status/show` stay open.
- `release-freeze`: tags, publishes and releases need the operator's explicit
  GO (only while `<dataDir>/freeze` exists): `git tag <name>` (list forms
  excepted), `git push --tags/--follow-tags/refs/tags/*/v?.*`,
  `npm|pnpm|yarn|bun publish`, `npm unpublish|dist-tag|deprecate`,
  `gh release create|upload|edit|delete`.
- `tty-hang`: interactive hangs, each with its non-interactive escape in
  `except` (the deny reason names it): editors (`emacs --batch` excepted),
  `sudo` (use `sudo -n`), `ssh`/`scp` (use `-o BatchMode=yes`),
  `psql`/`mysql` REPLs (use `-c`/`-e`/a file); resource DoS: fork bombs,
  `dd` from `/dev/zero|random` without `count=`, `ping -f`, `hping3`,
  `kill -9 -1`, `find / ... -delete`.
- `agent-spawn`: agent CLIs that would run outside the guard's hooks
  (`opencode run|serve|web`, `opencode --agent`, `claude`, `codex`, `aider`,
  `gemini`, `cursor-agent`, `goose`).
- `destructive`: recursive delete of `/`, `~`, `$HOME`; `--no-preserve-root`;
  `mkfs`; `dd of=/dev/*` (`/dev/null` excepted); power state; `crontab -r`;
  `git clean` with `-x` and `-f`; forced pushes (`--force`, `-f`, `+ref`;
  `--force-with-lease` stays open).
- `readonly-mode` (`agents: ["plan", "review"]`): the mutating shell commands
  (git history/worktree, platform CLI writes, installs, docker, filesystem,
  services, `sed -i`/`perl -i`, HTTP writes) are denied with the instruction
  to write the command into the plan as a build step; reads stay open. The
  native `plan` agent keeps its own edit policy (its plan directory stays
  writable); a `review` agent gets an edit deny.

### User file

`~/.config/opencode/guardtrail.rules.json`:

```json
{
  "v": 1,
  "rules": [
    { "id": "freeze-git-tag", "effect": "ask",
      "resource": "git tag *", "except": ["git tag", "git tag -l*"],
      "reason": "ask the operator instead of hard-denying during a freeze" },
    { "id": "some-pack-rule", "effect": "off" },
    { "id": "custom", "resource": "docker *", "effect": "deny",
      "reason": "docker is not allowed in this environment" }
  ]
}
```

Invalid JSON or an invalid rule = the previous valid set stays active and one
warning is written to plugin.log (`rules file invalid: ...`).

## Contract files (dataDir)

- `freeze` - exists = the `when: "freeze"` rules are active. Written and
  removed by the TUI (`/guardtrail freeze on|off`, logged to plugin.log).
- `promotions.jsonl` - one `{v:1, id, signature, created_at, count, sample}`
  per promotion: the same failure `promoteAt` times within 30 days. A deny
  signature is `<action>|denied:<rule id>`; a shell failure is
  `shell|<argv0 sub>|error|backgrounded`.
- `enforced.jsonl` - one `{v:1, id, closed_at, ref}` per promotion turned into
  a real control; listed ids disappear from the open promotions.
- `inbox/` - RESERVED (schema v1 documented, not read yet).

## Smoke test

1. Agent session: `git tag -a smoke-gt -m x && git tag -d smoke-gt` -> returns
   immediately, no editor.
2. `env | grep -E 'GIT_EDITOR|PAGER'` -> `true` / `cat`.
3. `opencode service status` -> blocked with the opencode-ops reason.
4. `/guardtrail freeze on`, then `git tag smoke-gt2` -> blocked with the
   freeze reason; `/guardtrail freeze off`, retry -> allowed (delete the tag).
5. In guardtrail.rules.json:
   `{"v":1,"rules":[{"id":"freeze-git-tag","effect":"ask"}]}` is INVALID
   (no resource/reason for a non-off rule) -> the TUI shows the rules error
   and the previous set stays; fix it with resource + reason -> freeze on +
   `git tag smoke-gt3` now ASKS in the TUI.
6. `/guardtrail check git push origin v1.2.3` -> the expected rule.
7. `mysql db < f.sql` -> expected: no rule fires (non-interactive). If it is
   blocked by hang-mysql, OpenCode's parser drops the `<` redirect: report it;
   the fix is a pack change, not a doc change. `mysql db` bare -> blocked by
   hang-mysql (the REPL).

## Local dev loop

- The host config plugin pin = the local path (this repo): OpenCode loads THIS
  `dist/`, never npm. `pnpm dev` = the full local loop in one command (biome,
  both typechecks, vitest, build, smoke-dist) = a usable dist, zero push.
- The reload = the session restart. The hot-reload watcher exists but is not
  relied on (a cooldown can eat a touch).
- The GitHub push = for the PR/merge only. The CI tests = the safety net, not
  the dev path.
