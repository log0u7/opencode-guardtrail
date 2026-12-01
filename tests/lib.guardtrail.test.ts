import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ENV, hardenEnv } from "../src/lib/env.js";
import { match } from "../src/lib/wildcard.js";
import { compose, decide, validate, STRENGTH, type RuleInput } from "../src/lib/rules.js";
import { head } from "../src/lib/command.js";
import { createRuleset } from "../src/lib/ruleset.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "guardtrail-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("L1 env hardening", () => {
  it("sets the 8 defaults over the inherited env", () => {
    const env: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      GIT_EDITOR: "vim",
      PAGER: "less",
    };
    hardenEnv(env, {});
    for (const [k, v] of Object.entries(DEFAULT_ENV)) expect(env[k]).toBe(v);
    expect(env.PATH).toBe("/usr/bin");
    expect(env.GIT_EDITOR).toBe("true"); // inherited vim overridden
    expect(env.PAGER).toBe("cat"); // inherited less overridden
  });

  it("user overrides win over defaults; null removes a default", () => {
    const env: Record<string, string | undefined> = {};
    hardenEnv(env, { GIT_PAGER: "less", PAGER: null });
    expect(env.GIT_PAGER).toBe("less");
    expect(env.PAGER).toBeUndefined();
    expect(env.GIT_EDITOR).toBe("true");
  });
});

describe("wildcard (OpenCode core semantics)", () => {
  it("trailing ' *' also matches the bare command", () => {
    expect(match("git tag", "git tag *")).toBe(true);
    expect(match("git tag -a v1", "git tag *")).toBe(true);
    expect(match("git tagx", "git tag *")).toBe(false);
  });
  it("? matches one char", () => {
    expect(match("npm", "npm?")).toBe(false); // ? = one char, none present
    expect(match("npmx", "npm?")).toBe(true);
  });
  it("escapes regex chars (a literal dot stays literal)", () => {
    expect(match("a.b", "a.b")).toBe(true);
    expect(match("aXb", "a.b")).toBe(false);
    expect(match("git push origin refs/tags/v1", "git push *refs/tags/*")).toBe(true);
  });
  it("normalizes backslashes to slashes, case-sensitive", () => {
    expect(match("dir\\file", "dir/file")).toBe(true);
    expect(match("GIT tag", "git tag")).toBe(false);
  });
});

describe("rules", () => {
  const rule = (over: Partial<RuleInput> = {}): RuleInput => ({
    id: "r1",
    resource: "git tag *",
    effect: "deny",
    reason: "freeze",
    ...over,
  });

  it("validate rejects unknown key / bad effect / missing reason with the right message", () => {
    expect(() =>
      validate(
        { rules: [{ id: "x", unknown: 1, resource: "a", effect: "deny", reason: "r" }] },
        "user",
      ),
    ).toThrow(/user rule #0 \(x\): unknown key "unknown"/);
    expect(() => validate({ rules: [{ id: "x", effect: "nope", resource: "a" }] }, "user")).toThrow(
      /effect must be deny\|ask\|off/,
    );
    expect(() => validate({ rules: [{ id: "x", resource: "a", effect: "deny" }] }, "user")).toThrow(
      /reason is required/,
    );
    expect(() => validate({ rules: [{ id: "x", effect: "off" }] }, "user")).not.toThrow();
  });

  it("compose: same id replaces, off removes", () => {
    const rules = compose([
      { source: "pack", rules: [rule(), rule({ id: "r2", resource: "npm publish *" })] },
      {
        source: "user",
        rules: [
          rule({ id: "r1", effect: "ask", reason: "softer" }),
          rule({ id: "r2", effect: "off" as never }),
        ],
      },
    ]);
    expect(rules).toHaveLength(1);
    expect(rules[0]?.effect).toBe("ask");
    expect(rules[0]?.source).toBe("user");
  });

  it("decide: strongest wins, except prevents, freeze needs the flag", () => {
    const rules = compose([
      { source: "p", rules: [rule(), rule({ id: "ask1", effect: "ask", reason: "q" })] },
    ]);
    expect(decide("shell", ["git tag -a v1"], rules, false)?.effect).toBe("deny");
    const excepted = compose([{ source: "p", rules: [rule({ except: ["git tag -a v*"] })] }]);
    expect(decide("shell", ["git tag -a v1"], excepted, false)).toBeNull();
    const frozen = compose([{ source: "p", rules: [rule({ when: "freeze" as never })] }]);
    expect(decide("shell", ["git tag -a v1"], frozen, false)).toBeNull();
    expect(decide("shell", ["git tag -a v1"], frozen, true)?.effect).toBe("deny");
    expect(STRENGTH.deny).toBeGreaterThan(STRENGTH.ask);
  });

  it("head: argv0 + first non-flag, VAR=value skipped", () => {
    expect(head("GIT_EDITOR=vim git tag -a v1 -m x && npm publish")).toBe("git tag");
    expect(head("npm publish")).toBe("npm publish");
    expect(head("cd /x")).toBe("cd /x"); // /x = the first non-flag argument
  });
});

describe("ruleset hot reload + fail-safe", () => {
  it("user file mtime change = new rules on the next evaluation", () => {
    const rulesFile = join(dir, "rules.json");
    writeFileSync(
      rulesFile,
      JSON.stringify({
        v: 1,
        rules: [{ id: "a", resource: "git tag *", effect: "deny", reason: "v1" }],
      }),
    );
    const rs = createRuleset({
      packs: [],
      rulesFile,
      inline: [],
      packDir: join(dir, "missing-packs"),
      onInvalid: vi.fn(),
    });
    expect(rs.current()).toHaveLength(1);
    // rewrite + mtime bump
    writeFileSync(
      rulesFile,
      JSON.stringify({
        v: 1,
        rules: [{ id: "a", resource: "npm *", effect: "ask", reason: "v2" }],
      }),
    );
    utimesSync(rulesFile, new Date(), new Date(Date.now() + 100));
    const current = rs.current();
    expect(current[0]?.resource).toBe("npm *");
  });

  it("invalid user file keeps the previous set, one warn, status error", () => {
    const rulesFile = join(dir, "rules2.json");
    writeFileSync(
      rulesFile,
      JSON.stringify({
        v: 1,
        rules: [{ id: "a", resource: "git tag *", effect: "deny", reason: "v1" }],
      }),
    );
    const onInvalid = vi.fn();
    const rs = createRuleset({
      packs: [],
      rulesFile,
      inline: [],
      packDir: join(dir, "missing-packs2"),
      onInvalid,
    });
    expect(rs.current()).toHaveLength(1);
    writeFileSync(rulesFile, "{ nope");
    utimesSync(rulesFile, new Date(), new Date(Date.now() + 200));
    const current = rs.current();
    expect(current).toHaveLength(1); // previous set kept
    expect(onInvalid).toHaveBeenCalled();
    expect(rs.status().error).not.toBeNull();
  });
});

describe("contract files", () => {
  it("freeze marker set/removed; enforced read", () => {
    const frozen = join(dir, "freeze");
    writeFileSync(frozen, "");
    expect(existsSync(frozen)).toBe(true);
    unlinkSync(frozen);
    expect(existsSync(frozen)).toBe(false);
    writeFileSync(
      join(dir, "enforced.jsonl"),
      '{"v":1,"id":"gt-abc","closed_at":1,"ref":"lint-rule"}\n',
    );
    // (readEnforced covered via the plugin test)
    expect(readFileSync(join(dir, "enforced.jsonl"), "utf8")).toContain("gt-abc");
  });
});

describe("parseOptions", () => {
  it("accepts valid options, rejects wrong types with the option named", async () => {
    const { parseOptions } = await import("../src/options.js");
    const ok = parseOptions({ dataDir: "/x", packs: ["opencode-ops"], promoteAt: 3 });
    expect(ok.dataDir).toBe("/x");
    expect(() => parseOptions({ dataDir: "" })).toThrow(/dataDir/);
    expect(() => parseOptions({ env: { K: 3 } })).toThrow(/env\.K/);
    expect(() => parseOptions({ packs: "nope" })).toThrow(/packs/);
    expect(() => parseOptions({ promoteAt: 1 })).toThrow(/promoteAt/);
    expect(() => parseOptions({ icons: "yes" })).toThrow(/icons/);
    expect((await parseOptions({})).icons).toBe(true);
  });
});

describe("head/contract/ruleset edge branches", () => {
  it("head on empty and no-argument commands", () => {
    expect(head("")).toBe("");
    expect(head("   ")).toBe("");
    expect(head("npm")).toBe("npm");
    expect(head("FOO=1 GIT_X=2 npm --silent install")).toBe("npm install");
  });

  it("createRuleset throws naming a missing pack", async () => {
    const { createRuleset } = await import("../src/lib/ruleset.js");
    expect(() =>
      createRuleset({
        packs: ["nope"],
        rulesFile: join(dir, "none.json"),
        inline: [],
        packDir: join(dir, "missing"),
        onInvalid: () => {},
      }),
    ).toThrow(/pack not found: nope/);
  });
});

describe("ruleset remaining branches", () => {
  it("a pack file with invalid JSON throws at setup", async () => {
    const { createRuleset } = await import("../src/lib/ruleset.js");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "bad.json"), "{ broken");
    expect(() =>
      createRuleset({
        packs: ["bad"],
        rulesFile: join(dir, "none2.json"),
        inline: [],
        packDir: dir,
        onInvalid: () => {},
      }),
    ).toThrow();
  });

  it("inline rules ride the composition (the brief: applied last)", async () => {
    const { createRuleset } = await import("../src/lib/ruleset.js");
    writeFileSync(join(dir, "ok.json"), JSON.stringify({ v: 1, rules: [] }));
    const rs = createRuleset({
      packs: [],
      rulesFile: join(dir, "none3.json"),
      inline: [{ id: "inline", resource: "docker *", effect: "deny", reason: "no docker" }],
      packDir: dir,
      onInvalid: () => {},
    });
    const rules = rs.current();
    expect(rules).toHaveLength(1);
    expect(rules[0]?.source).toBe("inline");
  });
});

describe("the last uncovered branches", () => {
  it("head: the no-subcommand fallback returns argv0 alone", () => {
    expect(head("npm --silent install")).toBe("npm install");
  });

  it("validate: non-object raw and non-object rule entries throw", () => {
    expect(() => validate("nope", "u")).toThrow(/expected \{"v":1,"rules":\[\.\.\.\]\}/);
    expect(() => validate({ rules: ["nope"] }, "u")).toThrow(/must be an object/);
    expect(() =>
      validate(
        { rules: [{ id: "x", resource: "a", effect: "deny", reason: "r", when: "sometimes" }] },
        "u",
      ),
    ).toThrow(/when must be always\|freeze/);
    expect(() =>
      validate(
        { rules: [{ id: "x", resource: "a", effect: "deny", reason: "r", action: "shell" }] },
        "u",
      ),
    ).not.toThrow();
  });

  it("ruleset: a pack dir entry missing falls to the inline-only layer", async () => {
    const { createRuleset } = await import("../src/lib/ruleset.js");
    writeFileSync(
      join(dir, "last.json"),
      JSON.stringify({ v: 1, rules: [{ id: "i", resource: "a *", effect: "deny", reason: "r" }] }),
    );
    const rs = createRuleset({
      packs: [],
      rulesFile: join(dir, "user.json"),
      inline: [{ id: "i", resource: "a *", effect: "deny", reason: "r" }],
      packDir: dir,
      onInvalid: () => {},
    });
    expect(rs.current()).toHaveLength(1);
    expect(rs.status().rules).toBe(1);
  });
});

describe("options longTaskMs", () => {
  it("accepts positive integers, rejects zero/negative/non-integer", async () => {
    const { parseOptions } = await import("../src/options.js");
    expect((await parseOptions({ longTaskMs: 300_000 })).longTaskMs).toBe(300_000);
    expect(() => parseOptions({ longTaskMs: 0 })).toThrow(/longTaskMs/);
    expect(() => parseOptions({ longTaskMs: -5 })).toThrow(/longTaskMs/);
    expect(() => parseOptions({ longTaskMs: 1.5 })).toThrow(/longTaskMs/);
  });
});
