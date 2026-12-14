import { describe, expect, it } from "vitest";

import {
  DELEGATION_MARKER,
  DELEGATION_SUFFIX,
  appendDelegationSuffix,
  INLINE_SCAN_HEADS,
  isInlineScan,
} from "../src/lib/nudge.js";

describe("appendDelegationSuffix (the tool-description enrichment)", () => {
  it("appends once, then is idempotent", () => {
    const bare = "Spawn a subagent: inspect or edit code outside this session.";
    const once = appendDelegationSuffix(bare);
    expect(once).toContain(DELEGATION_MARKER);
    expect(appendDelegationSuffix(once!)).toBeUndefined(); // the marker = the idempotence key
  });
  it("carries the investigate and the surgical-edit guidance", () => {
    const once = appendDelegationSuffix("Spawn a subagent.");
    expect(once).toContain("read-only investigator");
    expect(once).toContain("surgical");
  });
  it("keeps the description when it is not a string", () => {
    expect(appendDelegationSuffix(undefined as unknown as string)).toBeUndefined();
  });
});

describe("isInlineScan (the recurrence detector)", () => {
  it("matches the scan heads", () => {
    for (const head of [
      "rg x src",
      "grep -rn x src",
      "find . -name x",
      "ag pattern",
      "ack pattern",
    ]) {
      expect(INLINE_SCAN_HEADS.some((h) => isInlineScan(`${h} ...`))).toBe(true);
    }
  });
  it("does not match the non-scan commands", () => {
    for (const cmd of ["git log -5", "ls -la", "pnpm test", "node -e x"]) {
      expect(isInlineScan(cmd)).toBe(false);
    }
  });
  it("matches the bare head too (the trailing ' *' semantics)", () => {
    expect(isInlineScan("rg")).toBe(true);
    expect(isInlineScan("grep")).toBe(true);
  });
});
