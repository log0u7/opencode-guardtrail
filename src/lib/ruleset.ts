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
  // nano-ontology load-time check) for the MISSING pack file - a broken
  // install. A pack with INVALID rules degrades instead: the good rules
  // load, the bad is skipped with an error (a guard must never vanish over
  // one operator edit - the ricinus incident 2026-12-14).
  const packLayers: Array<{ source: string; rules: RuleInput[] }> = [];
  const packErrors: string[] = [];
  for (const pack of o.packs) {
    const file = join(o.packDir, `${pack}.json`);
    if (!existsSync(file)) throw new Error(`guardtrail: pack not found: ${pack} (${file})`);
    try {
      packLayers.push({
        source: `pack:${pack}`,
        rules: validate(JSON.parse(readFileSync(file, "utf8")), `pack ${pack}`),
      });
    } catch {
      // The salvage: validate rule by rule, keep the good ones. The first
      // validate error names the rule that failed; per-rule validation
      // keeps the rest of the pack alive.
      const raw = JSON.parse(readFileSync(file, "utf8")) as { rules?: unknown[] };
      const good: RuleInput[] = [];
      for (const [n, rule] of (raw.rules ?? []).entries()) {
        try {
          good.push(...validate({ rules: [rule] }, `pack ${pack}`));
        } catch (ruleError) {
          const detail = ruleError instanceof Error ? ruleError.message : String(ruleError);
          packErrors.push(detail); // the validate message already names the rule id
        }
      }
      if (good.length > 0) {
        packLayers.push({ source: `pack:${pack}`, rules: good });
      }
    }
  }
  const inlineLayer = { source: "inline", rules: validate({ rules: o.inline }, "inline") };

  // The user layer: the last VALID rules + the mtime they were read at.
  let userRules: RuleInput[] = [];
  let userMtime: number | null = null;
  let userError: string | null = null;
  // The pack salvage errors ride the same warning channel as the user file
  // errors: the operator hears them (the log + the TUI error line).
  for (const packError of packErrors) o.onInvalid(packError);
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
        error: userError ?? (packErrors.length > 0 ? packErrors.join("; ") : null),
      };
    },
  };
}
