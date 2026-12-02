import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { compose, validate, type Rule, type RuleInput } from "./rules.js";

export type RulesetOptions = {
  packs: string[];
  rulesFile: string;
  inline: RuleInput[];
  packDir: string;
  onInvalid: (msg: string) => void;
};

export type Ruleset = {
  /** One statSync of the user rulesFile; recomposes (and recompiles) only when its mtime changed. */
  current(): Rule[];
  status(): { rules: number; sources: string[]; error: string | null };
};

/** mtime of the user file, or null when it does not exist (one syscall). */
function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

export function createRuleset(o: RulesetOptions): Ruleset {
  // Packs + inline read and validated ONCE at setup: fail fast (the
  // nano-ontology load-time check).
  const packLayers: Array<{ source: string; rules: RuleInput[] }> = o.packs.map((pack) => {
    const file = join(o.packDir, `${pack}.json`);
    if (!existsSync(file)) throw new Error(`guardtrail: pack not found: ${pack} (${file})`);
    return {
      source: `pack:${pack}`,
      rules: validate(JSON.parse(readFileSync(file, "utf8")), `pack ${pack}`),
    };
  });
  const inlineLayer = { source: "inline", rules: validate({ rules: o.inline }, "inline") };

  // The user layer: the last VALID rules + the mtime they were read at.
  let userRules: RuleInput[] = [];
  let userMtime: number | null = null;
  let userError: string | null = null;
  let composed: Rule[] = compose([...packLayers, inlineLayer]);

  const refresh = (): void => {
    const mtime = mtimeOf(o.rulesFile);
    if (mtime === userMtime) return;
    userMtime = mtime;
    if (mtime === null) {
      // File removed: back to packs + inline, no stale error.
      userRules = [];
      userError = null;
    } else {
      try {
        userRules = validate(JSON.parse(readFileSync(o.rulesFile, "utf8")), o.rulesFile);
        userError = null;
      } catch (error) {
        // Fail-safe: KEEP the previous valid user rules, warn once per mtime.
        userError = error instanceof Error ? error.message : String(error);
        o.onInvalid(userError);
      }
    }
    composed = compose([
      ...packLayers,
      ...(userRules.length > 0 ? [{ source: "user", rules: userRules }] : []),
      inlineLayer,
    ]);
  };

  return {
    current(): Rule[] {
      refresh();
      return composed;
    },
    status() {
      refresh();
      return {
        rules: composed.length,
        sources: [...new Set(composed.map((r) => r.source))],
        error: userError,
      };
    },
  };
}
