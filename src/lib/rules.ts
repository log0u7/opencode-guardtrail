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
