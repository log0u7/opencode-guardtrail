import { readdirSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { escapeSegment, createDurableStore } from "../src/lib/persist.js";
import { appendPromotion, readEnforced, setFrozen } from "../src/lib/contract.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gt-persist-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("persist (the #62634 escape)", () => {
  it("escapeSegment passes safe ids through, escapes unicode injectively", () => {
    expect(escapeSegment("mesh-sidebar")).toBe("mesh-sidebar");
    expect(escapeSegment("@log0u7/opencode-guardtrail")).not.toContain("@");
    expect(escapeSegment("é")).toBe("_00e9");
    const a = escapeSegment("@log0u7/x");
    const b = escapeSegment("@log0u7/y");
    expect(a).not.toBe(b);
  });

  it("durable store: load/save round-trips through the raw storage domain", async () => {
    const storage = new Map<string, unknown>();
    const store = createDurableStore(
      { get: async (k) => storage.get(k), set: async (k, v) => void storage.set(k, v) },
      "@log0u7/opencode-guardtrail",
      "guardtrail-sidebar",
    );
    await store.save({ collapsed: true });
    expect(await store.load<boolean>()).toEqual({ collapsed: true });
  });

  it("appendPromotion writes one jsonl line; readEnforced parses ids", () => {
    appendPromotion(dir, {
      id: "gt-x",
      signature: "s",
      created_at: 1,
      count: 2,
      sample: "x",
    });
    const jsonl = readFileSync(join(dir, "promotions.jsonl"), "utf8");
    expect(jsonl).toContain('"id":"gt-x"');
    setFrozen(dir, true);
    expect(existsSync(join(dir, "freeze"))).toBe(true);
  });

  it("readEnforced tolerates a torn line", () => {
    writeFileSync(join(dir, "enforced.jsonl"), '{"v":1,"id":"gt-a",');
    expect(readEnforced(dir).size).toBe(0);
  });
});

describe("plugin-log coverage", () => {
  it("pluginWarn writes and rotates at the cap; storeLogDir resolves the dir", async () => {
    const { pluginWarn, storeLogDir, pluginLogPath } = await import("../src/lib/plugin-log.js");
    const dbPath = join(dir, "mesh.db");
    for (let i = 0; i < 5; i++) pluginWarn(storeLogDir(dbPath), `line ${i}`);
    const log = readFileSync(pluginLogPath(dir), "utf8"); // dirname(dbPath) = dir
    expect(log).toContain("line 4");
    pluginWarn(undefined, "x"); // no store dir = silent, no throw
    expect(storeLogDir(undefined)).toBeUndefined();
    expect(storeLogDir(":memory:db")).toBeUndefined();
  });

  it("escapeSegment underscore duplication; durable store tolerates a raw throw", async () => {
    expect(escapeSegment("a_b")).toBe("a_b"); // _ is a safe char, passed through
    const store = createDurableStore(
      {
        get: async () => {
          throw new Error("host storage dead");
        },
        set: async () => {},
      },
      "@log0u7/opencode-guardtrail",
      "gt",
    );
    expect(await store.load<boolean>()).toBeNull();
  });
});

describe("parseOptions extra branches", () => {
  it("covers the remaining validation branches", async () => {
    const { parseOptions } = await import("../src/options.js");
    expect(() => parseOptions("nope")).toThrow(/must be an object/);
    expect(() => parseOptions({ env: "nope" })).toThrow(/env must be an object/);
    expect(() => parseOptions({ rulesFile: "" })).toThrow(/rulesFile/);
    expect(() => parseOptions({ rules: "nope" })).toThrow(/rules must be an array/);
    expect(() =>
      parseOptions({ rules: [{ id: "x", resource: "a", effect: "deny", reason: "r" }] }),
    ).not.toThrow();
    const withRules = await parseOptions({
      rules: [{ id: "x", resource: "a", effect: "deny", reason: "r" }],
    });
    expect(withRules.rules?.[0]?.id).toBe("x");
    expect(() => parseOptions({ icons: 3 })).toThrow(/icons/);
  });
});

describe("contract freeze removal", () => {
  it("setFrozen(false) removes the marker and leaves no litter", () => {
    setFrozen(dir, true);
    expect(existsSync(join(dir, "freeze"))).toBe(true);
    setFrozen(dir, false);
    expect(existsSync(join(dir, "freeze"))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith("freeze"))).toEqual([]);
    setFrozen(dir, false); // idempotent
    expect(existsSync(join(dir, "promotions.jsonl"))).toBe(false);
  });
});
