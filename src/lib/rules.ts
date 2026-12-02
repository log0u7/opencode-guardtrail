import { compileGlob } from "./wildcard.js";

export type Effect = "deny" | "ask";
export type RuleInput = {
  id: string;
  action?: string;
  resource?: string;
  except?: string[];
  effect: Effect | "off";
  when?: "always" | "freeze";
  reason?: string;
  /** "glob" (default, OpenCode wildcard semantics) or "regex" (anchored by the author). */
  match?: "glob" | "regex";
  /** The rule fires only for these OpenCode agent ids (e.g. ["plan"]); absent = every agent. */
  agents?: string[];
};
export type Rule = {
  id: string;
  action: string;
  resource: string;
  except: string[];
  effect: Effect;
  when: "always" | "freeze";
  reason: string;
  match: "glob" | "regex";
  agents: string[];
  source: string;
  /** Compiled once in compose(): the hot path never builds a RegExp. */
  test: RegExp;
  exceptTests: RegExp[];
};

const KEYS = new Set([
  "id",
  "action",
  "resource",
  "except",
  "effect",
  "when",
  "reason",
  "match",
  "agents",
]);

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

function compilePattern(pattern: string, kind: "glob" | "regex"): RegExp {
  return kind === "regex" ? new RegExp(pattern, "s") : compileGlob(pattern);
}

/** Throws TypeError("<source> rule #<n> (<id>): <problem>") on: unknown key,
 * missing id, bad effect/when/match, missing resource/reason when not "off",
 * non-string-array except/agents, a regex that does not compile. */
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
  const seen = new Set<string>();
  list.forEach((item, n) => {
    if (typeof item !== "object" || item === null) {
      throw new TypeError(`${source} rule #${n}: must be an object`);
    }
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id : "";
    const fail = (problem: string): never => {
      throw new TypeError(`${source} rule #${n} (${id}): ${problem}`);
    };
    for (const key of Object.keys(r)) if (!KEYS.has(key)) fail(`unknown key "${key}"`);
    if (id.length === 0) throw new TypeError(`${source} rule #${n}: id is required`);
    if (seen.has(id)) fail("duplicate id in the same source");
    seen.add(id);
    const effect = r.effect ?? "deny";
    if (effect !== "deny" && effect !== "ask" && effect !== "off") {
      fail("effect must be deny|ask|off");
    }
    const when = r.when ?? "always";
    if (when !== "always" && when !== "freeze") fail("when must be always|freeze");
    const kind = r.match ?? "glob";
    if (kind !== "glob" && kind !== "regex") fail("match must be glob|regex");
    if (r.except !== undefined && !isStringArray(r.except))
      fail("except must be an array of strings");
    if (r.agents !== undefined && !isStringArray(r.agents))
      fail("agents must be an array of strings");
    if (r.action !== undefined && typeof r.action !== "string") fail("action must be a string");
    if (effect !== "off") {
      if (typeof r.resource !== "string") fail(`resource is required for effect ${effect}`);
      if (typeof r.reason !== "string") fail(`reason is required for effect ${effect}`);
      for (const p of [r.resource as string, ...((r.except as string[] | undefined) ?? [])]) {
        try {
          compilePattern(p, kind as "glob" | "regex");
        } catch (error) {
          fail(`invalid ${kind} "${p}": ${(error as Error).message}`);
        }
      }
    }
    out.push({
      id,
      ...(r.action !== undefined ? { action: r.action as string } : {}),
      ...(r.resource !== undefined ? { resource: String(r.resource) } : {}),
      ...(r.except !== undefined ? { except: r.except as string[] } : {}),
      effect: effect as Effect | "off",
      ...(r.when !== undefined ? { when: when as "always" | "freeze" } : {}),
      ...(r.reason !== undefined ? { reason: String(r.reason) } : {}),
      ...(r.match !== undefined ? { match: kind as "glob" | "regex" } : {}),
      ...(r.agents !== undefined ? { agents: r.agents as string[] } : {}),
    });
  });
  return out;
}

/** Packs in order, then the user file, then inline: same id replaces, "off" removes.
 * Every pattern is compiled HERE, once per composition. */
export function compose(layers: Array<{ source: string; rules: RuleInput[] }>): Rule[] {
  const byId = new Map<string, Rule>();
  for (const layer of layers) {
    for (const rule of layer.rules) {
      if (rule.effect === "off") {
        byId.delete(rule.id);
        continue;
      }
      const kind = rule.match ?? "glob";
      const resource = rule.resource ?? "";
      const except = rule.except ?? [];
      byId.set(rule.id, {
        id: rule.id,
        action: rule.action ?? "shell",
        resource,
        except,
        effect: rule.effect,
        when: rule.when ?? "always",
        reason: rule.reason ?? "",
        match: kind,
        agents: rule.agents ?? [],
        source: layer.source,
        test: compilePattern(resource, kind),
        exceptTests: except.map((e) => compilePattern(e, kind)),
      });
    }
  }
  return [...byId.values()];
}

export const STRENGTH = { allow: 0, ask: 1, deny: 2 } as const;

const VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  env: new Set(["-u", "-C", "--unset", "--chdir"]),
  nice: new Set(["-n", "--adjustment"]),
  stdbuf: new Set(["-i", "-o", "-e"]),
};
const WRAPPERS = new Set(["env", "command", "nice", "nohup", "time", "exec", "stdbuf", "timeout"]);

/** The command without its leading VAR=value assignments and precommand
 * wrappers (env, command, nice, nohup, time, exec, stdbuf, timeout <n>), so
 * "FOO=1 timeout 60 git tag v1" is matched as "git tag v1" too. Matching is
 * done on BOTH the raw and the stripped form: a wrapper never hides a rule. */
export function stripPrefix(resource: string): string {
  const t = resource.trim().split(/\s+/);
  let i = 0;
  while (i < t.length) {
    const w = t[i] as string;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    if (!WRAPPERS.has(w)) break;
    i++;
    const valueFlags = VALUE_FLAGS[w];
    while (i < t.length && (t[i] as string).startsWith("-")) {
      const flag = t[i++] as string;
      if (valueFlags?.has(flag)) i++;
    }
    if (w === "timeout") i++; // the duration
  }
  return t.slice(i).join(" ");
}

/** The forms a resource is matched under: raw, plus the prefix-stripped
 * form when it differs (computed ONCE per evaluation, not per rule). */
function formsOf(resource: string): string[] {
  const normalized = resource.replaceAll("\\", "/");
  const stripped = stripPrefix(normalized);
  return stripped === normalized ? [normalized] : [normalized, stripped];
}

const fires = (rule: Rule, forms: readonly string[]): boolean =>
  forms.some((f) => rule.test.test(f) && !rule.exceptTests.some((e) => e.test(f)));

/** The strongest firing rule for one evaluation, or null. `agent` = the
 * OpenCode agent id of the evaluation (rules with `agents` fire only there). */
export function decide(
  action: string,
  resources: readonly string[],
  rules: readonly Rule[],
  frozen: boolean,
  agent = "",
): Rule | null {
  let best: Rule | null = null;
  let forms: string[][] | null = null;
  for (const r of rules) {
    if (r.action !== action || (r.when === "freeze" && !frozen)) continue;
    if (r.agents.length > 0 && !r.agents.includes(agent)) continue;
    if (best !== null && STRENGTH[r.effect] <= STRENGTH[best.effect]) continue;
    forms ??= resources.map(formsOf);
    if (forms.some((f) => fires(r, f))) best = r;
  }
  return best;
}

/** guardtrail_check / the RPC check: a rough split of a whole command line
 * into simple commands (OpenCode's real parser may split differently). */
export const splitCommand = (command: string): string[] =>
  command
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

export const ruleMessage = (r: Rule) => `guardtrail (${r.id}): ${r.reason}`;
export const RULE_MESSAGE_RE = /^guardtrail \(([^)]+)\):/;
