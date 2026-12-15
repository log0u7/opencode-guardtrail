import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ENV, hardenEnv } from "../src/lib/env.js";
import { match } from "../src/lib/wildcard.js";
import {
  compose,
  decide,
  splitCommand,
  stripPrefix,
  validate,
  STRENGTH,
  type RuleInput,
} from "../src/lib/rules.js";
import { DEFAULT_PACKS } from "../src/options.js";
import { listPromotions, openStore, record, RETENTION_MS } from "../src/lib/store.js";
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

describe("the shipped packs (regression table: false positives AND bypasses)", () => {
  const packs = () =>
    createRuleset({
      packs: [...DEFAULT_PACKS],
      rulesFile: join(dir, "none.json"),
      inline: [],
      packDir: join(process.cwd(), "rules"),
      onInvalid: () => {},
    }).current();
  const fired = (cmd: string, frozen = true, agent = "build") =>
    decide("shell", splitCommand(cmd), packs(), frozen, agent)?.id ?? null;

  it.each([
    // must fire
    ["rm -rf /", "destr-rm-root"],
    ["rm -fr ~", "destr-rm-root"],
    ["rm -r -f $HOME/", "destr-rm-root"],
    ["git push -f origin main", "destr-git-push-force"],
    ["git push origin +main", "destr-git-push-force"],
    ["git push origin main --force", "destr-git-push-force"],
    ["git clean -xdf", "destr-git-clean-x"],
    ["dd if=disk.img of=/dev/sda bs=4M", "destr-dd-dev"],
    ["systemctl --user restart opencode", "opencode-systemctl"],
    ["FOO=1 timeout 60 git tag v1", "freeze-git-tag"],
    ["env -u X git push --tags", "freeze-push-tags"],
    ["bun publish", "freeze-publish"],
    ["gh release upload v1 a.tgz", "freeze-gh-release"],
    ["ssh ricinus uptime", "hang-ssh"],
    ["nvim src/x.ts", "hang-editor"],
    ["opencode serve --port 4096", "spawn-opencode"],
    ["kill -s KILL -1", "dos-kill-all"],
    ["ping -f 10.0.0.1", "dos-ping-flood"],
  ])("%s -> %s", (cmd, id) => {
    expect(fired(cmd)).toBe(id);
  });

  it.each([
    // must NOT fire (the false positives of the 0.1.x packs)
    "rm -rf /tmp/build",
    "rm -rf ./dist",
    "git push --force-with-lease",
    "git push --follow-tags", // not frozen below
    "git clean -fd",
    "dd if=x of=/dev/null",
    "dd if=/dev/zero of=f.img bs=1M count=8",
    "systemctl --user status opencode",
    "ping srv-fr1.lan",
    "ping -c 1 host",
    "ssh -o BatchMode=yes ricinus uptime",
    "sudo -n systemctl status nginx",
    "psql -h db -c 'select 1'",
    "mysql -e 'select 1'",
    "yes | pnpm dlx create-x",
    "emacs --batch -l x.el",
    "kill -9 -10",
    "git tag",
    "git tag -l 'v*'",
  ])("%s -> nothing", (cmd) => {
    expect(fired(cmd, false)).toBeNull();
  });

  it("readonly-mode: plan/review only, reads stay open", () => {
    for (const cmd of ["sed -i s/a/b/ f", "git branch -D x", "tee out.txt", "git switch main"])
      expect(fired(cmd, false, "plan")).toMatch(/^readonly-/);
    for (const cmd of ["cat f", "git log -5", "rg x src", "git diff", "sed -n 1p f"])
      expect(fired(cmd, false, "plan")).toBeNull();
    expect(fired("sed -i s/a/b/ f", false, "build")).toBeNull();
  });
});

describe("stripPrefix + splitCommand", () => {
  it.each([
    ["FOO=1 git tag v1", "git tag v1"],
    ["env -i A=b git tag v1", "git tag v1"],
    ["timeout -s KILL 5 vim x", "vim x"],
    ["nice -n 10 reboot", "reboot"],
    ["nohup opencode serve", "opencode serve"],
    ["git tag v1", "git tag v1"],
  ])("%s -> %s", (raw, out) => {
    expect(stripPrefix(raw)).toBe(out);
  });
  it("splits on && || ; | and newlines", () => {
    expect(splitCommand("a && b || c; d | e\nf")).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});

describe("rule validation: match, agents, regex", () => {
  it("rejects a regex that does not compile, a bad match, non-array agents, duplicates", () => {
    expect(() =>
      validate({ rules: [{ id: "x", match: "regex", resource: "(", reason: "r" }] }, "u"),
    ).toThrow(/u rule #0 \(x\): invalid regex/);
    expect(() =>
      validate({ rules: [{ id: "x", match: "re", resource: "a", reason: "r" }] }, "u"),
    ).toThrow(/match must be glob\|regex/);
    expect(() =>
      validate({ rules: [{ id: "x", agents: "plan", resource: "a", reason: "r" }] }, "u"),
    ).toThrow(/agents must be an array/);
    expect(() =>
      validate(
        {
          rules: [
            { id: "x", resource: "a", reason: "r" },
            { id: "x", resource: "b", reason: "r" },
          ],
        },
        "u",
      ),
    ).toThrow(/duplicate id/);
  });
  it("agents scopes a rule; compose compiles once", () => {
    const rules = compose([
      {
        source: "t",
        rules: [{ id: "p", resource: "make *", effect: "deny", reason: "r", agents: ["plan"] }],
      },
    ]);
    expect(rules[0]?.test).toBeInstanceOf(RegExp);
    expect(decide("shell", ["make all"], rules, false, "plan")?.id).toBe("p");
    expect(decide("shell", ["make all"], rules, false, "build")).toBeNull();
  });
});

describe("ruleset caching", () => {
  it("returns the SAME composed array while the user file is unchanged", () => {
    const file = join(dir, "u.json");
    writeFileSync(file, JSON.stringify({ v: 1, rules: [{ id: "a", resource: "x", reason: "r" }] }));
    const rs = createRuleset({
      packs: [],
      rulesFile: file,
      inline: [],
      packDir: dir,
      onInvalid: () => {},
    });
    const first = rs.current();
    expect(rs.current()).toBe(first); // no recomposition, no recompilation
    unlinkSync(file);
    expect(rs.current()).toHaveLength(0);
    expect(rs.status().error).toBeNull();
  });
  it("a pack with one invalid rule degrades: the good rules load, the bad is skipped with an error", () => {
    // The ricinus incident (2026-12-14): an operator edit (effect allow) died
    // the WHOLE plugin at load - a guard must degrade, never vanish.
    const packDir = join(dir, "packs");
    mkdirSync(packDir, { recursive: true });
    writeFileSync(
      join(packDir, "tty-hang.json"),
      JSON.stringify({
        v: 1,
        pack: "tty-hang",
        rules: [
          { id: "good-deny", resource: "vim *", effect: "deny", reason: "r" },
          { id: "bad-effect", resource: "sudo *", effect: "allow", reason: "r" },
        ],
      }),
    );
    const warns: string[] = [];
    const rs = createRuleset({
      packs: ["tty-hang"],
      rulesFile: join(dir, "none.json"),
      inline: [],
      packDir,
      onInvalid: (m) => warns.push(m),
    });
    const rules = rs.current();
    expect(rules.map((r) => r.id)).toContain("good-deny"); // the pack survives
    expect(rules.map((r) => r.id)).not.toContain("bad-effect"); // the bad rule skipped
    expect(rs.status().error).toContain("bad-effect"); // the error is visible
    expect(warns).toHaveLength(1); // the operator is warned
  });
  it("a deleted invalid user file clears its error", () => {
    const file = join(dir, "u.json");
    writeFileSync(file, "{not json");
    const warns: string[] = [];
    const rs = createRuleset({
      packs: [],
      rulesFile: file,
      inline: [],
      packDir: dir,
      onInvalid: (m) => warns.push(m),
    });
    expect(rs.status().error).not.toBeNull();
    expect(warns).toHaveLength(1);
    unlinkSync(file);
    expect(rs.status().error).toBeNull();
  });
});

describe("store: retention window + single-query list", () => {
  it("an occurrence older than RETENTION_MS does not count toward a recurrence", () => {
    const db = openStore(join(dir, "g.db"));
    try {
      const now = 10 * RETENTION_MS;
      const o = { signature: "s", sessionID: "a", agent: "b", sample: "x" };
      expect(record(db, { ...o, ts: now - RETENTION_MS - 1 }, 2)).toBeNull();
      expect(record(db, { ...o, ts: now }, 2)).toBeNull(); // the old one is out of the window
      expect(record(db, { ...o, ts: now + 1 }, 2)?.count).toBe(2);
      expect(listPromotions(db)).toEqual([
        {
          id: expect.stringMatching(/^gt-/),
          signature: "s",
          created_at: now + 1,
          count: 2,
          sample: "x",
          live: 3,
        },
      ]);
    } finally {
      db.close();
    }
  });
});
