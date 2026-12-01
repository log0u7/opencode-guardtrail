import { match } from "./wildcard.js";

export type Effect = "deny" | "ask";
export type RuleInput = {
  id: string;
  action?: string;
  resource?: string;
  except?: string[];
  effect: Effect | "off";
  when?: "always" | "freeze";
  reason?: string;
};
export type Rule = Required<Omit<RuleInput, "effect" | "except">> & {
  effect: Effect;
  except: string[];
  source: string;
};

const KEYS = new Set(["id", "action", "resource", "except", "effect", "when", "reason"]);

/** Throws TypeError("<source> rule #<n> (<id>): <problem>") on: unknown key,
 * missing id, bad effect/when, missing resource/reason when not "off". */
export function validate(raw: unknown, source: string): RuleInput[] {
  if (
    typeof raw !== "object" ||
    raw === null ||
    !Array.isArray((raw as { rules?: unknown }).rules)
  ) {
    throw new TypeError(`${source}: expected {"v":1,"rules":[...]}`);
  }
  const list = (raw as { rules: unknown[] }).rules;
  const out: RuleInput[] = [];
  list.forEach((item, n) => {
    if (typeof item !== "object" || item === null) {
      throw new TypeError(`${source} rule #${n}: must be an object`);
    }
    const r = item as Record<string, unknown>;
    const id = String(r.id ?? "");
    for (const key of Object.keys(r)) {
      if (!KEYS.has(key)) throw new TypeError(`${source} rule #${n} (${id}): unknown key "${key}"`);
    }
    if (id.length === 0) throw new TypeError(`${source} rule #${n}: id is required`);
    const effect = r.effect ?? "deny";
    if (effect !== "deny" && effect !== "ask" && effect !== "off") {
      throw new TypeError(`${source} rule #${n} (${id}): effect must be deny|ask|off`);
    }
    const when = r.when ?? "always";
    if (when !== "always" && when !== "freeze") {
      throw new TypeError(`${source} rule #${n} (${id}): when must be always|freeze`);
    }
    if (effect !== "off" && typeof r.resource !== "string") {
      throw new TypeError(
        `${source} rule #${n} (${id}): resource is required for effect ${effect}`,
      );
    }
    if (effect !== "off" && typeof r.reason !== "string") {
      throw new TypeError(`${source} rule #${n} (${id}): reason is required for effect ${effect}`);
    }
    out.push({
      id,
      ...(r.action !== undefined ? { action: String(r.action) } : {}),
      ...(r.resource !== undefined ? { resource: String(r.resource) } : {}),
      ...(Array.isArray(r.except) ? { except: r.except.map(String) } : {}),
      effect,
      ...(r.when !== undefined ? { when: when as "always" | "freeze" } : {}),
      ...(r.reason !== undefined ? { reason: String(r.reason) } : {}),
    });
  });
  return out;
}

/** Packs in order, then the user file, then inline: same id replaces, "off" removes. */
export function compose(layers: Array<{ source: string; rules: RuleInput[] }>): Rule[] {
  const byId = new Map<string, Rule>();
  for (const layer of layers) {
    for (const rule of layer.rules) {
      if (rule.effect === "off") {
        byId.delete(rule.id);
        continue;
      }
      byId.set(rule.id, {
        id: rule.id,
        action: rule.action ?? "shell",
        resource: rule.resource ?? "",
        except: rule.except ?? [],
        effect: rule.effect,
        when: rule.when ?? "always",
        reason: rule.reason ?? "",
        source: layer.source,
      });
    }
  }
  return [...byId.values()];
}

export const STRENGTH = { allow: 0, ask: 1, deny: 2 } as const;

/** The strongest firing rule for one evaluation, or null. */
export function decide(
  action: string,
  resources: readonly string[],
  rules: readonly Rule[],
  frozen: boolean,
): Rule | null {
  let best: Rule | null = null;
  for (const r of rules) {
    if (r.action !== action || (r.when === "freeze" && !frozen)) continue;
    const fires = resources.some((res) => {
      if (!match(res, r.resource)) return false;
      return !r.except.some((e) => match(res, e));
    });
    if (fires && (best === null || STRENGTH[r.effect] > STRENGTH[best.effect])) best = r;
  }
  return best;
}

export const ruleMessage = (r: Rule) => `guardtrail (${r.id}): ${r.reason}`;
export const RULE_MESSAGE_RE = /^guardtrail \(([^)]+)\):/;

// The agent-mode enforcement (0.2.0): guardtrail forces the agent modes
// machine-executed, not prompt lines. A plan/review agent is READ-ONLY: the
// mutating tools are denied with the switch instruction. A build agent keeps
// the full surface. The host mode rides the permission event's agent field.
export const READONLY_AGENT_MODES = new Set(["plan", "review"]);
export const MUTATING_TOOL_ACTIONS = new Set(["edit", "write", "patch", "apply_patch"]);
export const agentModeMessage = (agent: string) =>
  `guardtrail (agent-mode): agent '${agent}' is read-only - switch to the build agent to edit`;

// The plan-mode shell write deny (the filet on top of MUTATING_TOOL_ACTIONS:
// a plan/review agent keeps the shell for reads and the mesh for questions,
// but the mutating commands are denied with the reformulation instruction -
// the exact command becomes a build step of the plan).
export const READONLY_SHELL_WRITES = [
  // git: the history and worktree mutations
  "git push*",
  "git commit*",
  "git tag*",
  "git revert*",
  "git rebase*",
  "git merge*",
  "git reset*",
  "git checkout*",
  "git cherry-pick*",
  "git clean*",
  "git rm*",
  "git mv*",
  "git apply*",
  "git am*",
  "git stash*",
  // the http writes (the flag rides anywhere in the command)
  "* -X POST*",
  "* -X PUT*",
  "* -X PATCH*",
  "* -X DELETE*",
  "wget --method=*",
  // the platform CLIs: the write subcommands only (the reads stay open)
  "gh pr merge*",
  "gh pr close*",
  "gh release create*",
  "gh release delete*",
  "gh api*-X POST*",
  "gh api*-X PUT*",
  "gh api*-X PATCH*",
  "gh api*-X DELETE*",
  "gh repo delete*",
  "gh issue close*",
  "gh label delete*",
  "glab mr merge*",
  "glab mr close*",
  "glab mr delete*",
  "glab api*-X POST*",
  "glab api*-X PUT*",
  "glab api*-X PATCH*",
  "glab api*-X DELETE*",
  "glab issue close*",
  "glab release*",
  // the packages and environments
  "npm publish*",
  "pnpm publish*",
  "bun publish*",
  "npm install*",
  "npm uninstall*",
  "npm ci*",
  "pnpm add*",
  "pnpm remove*",
  "pnpm update*",
  "pnpm install*",
  "yarn add*",
  "yarn remove*",
  "pip install*",
  "pip uninstall*",
  "uv pip install*",
  "uv pip uninstall*",
  "uv add*",
  "uv remove*",
  "cargo install*",
  "cargo add*",
  // docker and the system mutations
  "docker run*",
  "docker build*",
  "docker push*",
  "docker rmi*",
  "docker rm*",
  "docker system prune*",
  "docker compose up*",
  "docker compose down*",
  "docker compose rm*",
  // the filesystem mutations
  "rm *",
  "rmdir*",
  "mv *",
  "cp *",
  "ln *",
  "mkdir*",
  "touch *",
  "truncate*",
  "shred*",
  "chmod*",
  "chown*",
  "chattr*",
  // the process and service control (the operator's own lane)
  "systemctl start*",
  "systemctl stop*",
  "systemctl restart*",
  "systemctl kill*",
  "service *",
  "kill *",
  "killall*",
  "pkill*",
  "reboot*",
  "shutdown*",
  "poweroff*",
  "crontab *",
  "mount*",
  "umount*",
  "dd *",
  "mkfs*",
  "parted*",
  "fdisk*",
];

/** True when the command mutates state and a read-only agent must not run it. */
export function isReadonlyShellWrite(command: string): boolean {
  return READONLY_SHELL_WRITES.some((p) => match(command, p));
}

export const agentShellWriteMessage = (agent: string) =>
  `guardtrail (agent-mode): agent '${agent}' is read-only - this command mutates. Reformulate: write the exact command into the plan as a build step and let the build agent (or the operator) run it.`;
