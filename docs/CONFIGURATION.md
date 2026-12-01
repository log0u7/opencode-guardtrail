# Configuration

## Options (plugin `options`)

| Option | Type | Default | Meaning |
|---|---|---|---|
| `dataDir` | string | `~/.local/share/opencode-guardtrail` | Store + contract files live here |
| `env` | object | `{}` | Merged over `DEFAULT_ENV`; a `null` value removes the default (the inherited value stays) |
| `packs` | string[] | `["opencode-ops", "release-freeze", "tty-hang", "agent-spawn", "destructive"]` | Shipped rule packs to load, in order |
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

- `resource` = a glob on each parsed command (OpenCode's wildcard semantics:
  `*` any, `?` one char, a trailing ` *` also matches the bare command).
- `except` = globs that suppress the rule for that command.
- `effect`: `deny` | `ask` | `off` (`off` removes a rule inherited from a pack).
- `when`: `always` (default) | `freeze` (only while `<dataDir>/freeze` exists).
- `reason` = required unless `effect` is `off`; shown to the agent.
- Same `id` in a later layer replaces the earlier one.

### Shipped packs

- `opencode-ops`: the opencode server is operator-only (deny
  `opencode service *`, `systemctl *opencode*`, `pkill *opencode*`,
  `killall *opencode*`).
- `tty-hang`: interactive hangs (nano/vim/vi/emacs, sudo password prompts,
  ssh, mysql/psql REPLs) and resource DoS (fork bombs `:()*` incl. inside
  `bash -c`, `dd from /dev/{zero,urandom,random}`, `yes` floods, `ping -f`,
  `hping3`, `kill -9 -1`, mass-delete `find / -delete`).
- `release-freeze`: tags, publishes and releases need the operator's explicit GO
  (denied while `<dataDir>/freeze` exists): `git tag *` (list variants
  excepted), `git push --tags/--follow-tags/refs/tags/*`,
  `npm/pnpm/yarn publish *`, `npm unpublish *`, `npm dist-tag *`,
  `gh release create *`.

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

- `freeze` - exists = the release-freeze pack is active. TUI/RPC only.
- `promotions.jsonl` - one `{v:1, id, signature, created_at, count, sample}`
  per promotion (the same failure twice).
- `enforced.jsonl` - one `{v:1, id, closed_at, ref}` per promotion turned into
  a real control; listed ids disappear from the open promotions.
- `inbox/` - RESERVED (schema v1 documented, not read in 0.1.0).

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
