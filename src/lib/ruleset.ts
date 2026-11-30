import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compose, validate, type Rule, type RuleInput } from "./rules.js";
<<<<<<< HEAD
=======
import { pluginWarn, storeLogDir } from "./plugin-log.js";
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)

export type RulesetOptions = {
  packs: string[];
  rulesFile: string;
  inline: RuleInput[];
  packDir: string;
  onInvalid: (msg: string) => void;
};

export type Ruleset = {
  /** Re-stats the user rulesFile; reloads when its mtime changed. */
  current(): Rule[];
  status(): { rules: number; sources: string[]; error: string | null };
};

export function createRuleset(o: RulesetOptions): Ruleset {
  const packDir = o.packDir ?? join(dirname(fileURLToPath(import.meta.url)), "..", "rules");
  // Packs read ONCE at setup: fail fast (like the nano-ontology load-time check).
  const packLayers: Array<{ source: string; rules: RuleInput[] }> = [];
  for (const pack of o.packs) {
    const file = join(packDir, `${pack}.json`);
    if (!existsSync(file)) throw new Error(`guardtrail: pack not found: ${pack} (${file})`);
    packLayers.push({
      source: `pack:${pack}`,
      rules: validate(JSON.parse(readFileSync(file, "utf8")), `pack ${pack}`),
    });
  }
  const inlineLayer = { source: "inline", rules: o.inline };
  for (const rule of o.inline) {
    // Validate inline rules too (compose accepts them raw otherwise).
    validate({ rules: [rule] }, "inline");
  }

  let lastValidated: { mtime: number; rules: RuleInput[] } | null = null;
  let userError: string | null = null;

  const userLayer = (): { source: string; rules: RuleInput[] } | null => {
    if (!existsSync(o.rulesFile)) return null;
    const mtime = statSync(o.rulesFile).mtimeMs;
    if (lastValidated && lastValidated.mtime === mtime) {
      return { source: "user", rules: lastValidated.rules };
    }
    try {
      const raw = JSON.parse(readFileSync(o.rulesFile, "utf8"));
      const rules = validate(raw, o.rulesFile);
      lastValidated = { mtime, rules };
      userError = null;
      return { source: "user", rules };
    } catch (error) {
      // Fail-safe: KEEP the previous valid set, warn once per mtime.
      userError = error instanceof Error ? error.message : String(error);
      lastValidated = { mtime, rules: lastValidated?.rules ?? [] };
      o.onInvalid(userError);
      return lastValidated.rules.length > 0 ? { source: "user", rules: lastValidated.rules } : null;
    }
  };

  return {
    current(): Rule[] {
      const layers = [...packLayers];
      const user = userLayer();
      if (user) layers.push(user);
      layers.push(inlineLayer);
      return compose(layers);
    },
    status() {
      const rules = this.current();
      const sources = [...new Set(rules.map((r) => r.source))];
      return { rules: rules.length, sources, error: userError };
    },
  };
}
