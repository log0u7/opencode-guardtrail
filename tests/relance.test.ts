import { describe, expect, it } from "vitest";
import { RELANCE_WINDOW_MS, relanceHit, relanceKey, recordRelance } from "../src/lib/relance.js";

describe("relanceKey", () => {
  it("normalizes the recipient and the subject", () => {
    expect(relanceKey("sysops-ricinus", "status: deploy done")).toBe(
      relanceKey("sysops-ricinus", "STATUS:  deploy   done"),
    );
  });

  it("separates the recipients", () => {
    expect(relanceKey("a", "s")).not.toBe(relanceKey("b", "s"));
  });

  it("separates the subjects", () => {
    expect(relanceKey("a", "s1")).not.toBe(relanceKey("a", "s2"));
  });
});

describe("the relance window", () => {
  it("blocks the exact re-send within the window", () => {
    const state = new Map();
    recordRelance(state, relanceKey("a", "s"), 0);
    expect(relanceHit(state, relanceKey("a", "s"), RELANCE_WINDOW_MS - 1)).toBe(0);
  });

  it("passes after the window", () => {
    const state = new Map();
    recordRelance(state, relanceKey("a", "s"), 0);
    expect(relanceHit(state, relanceKey("a", "s"), RELANCE_WINDOW_MS + 1)).toBeNull();
  });

  it("the window runs from the FIRST send, a blocked retry does not extend it", () => {
    const state = new Map();
    recordRelance(state, relanceKey("a", "s"), 0);
    // the retry at 14 min is blocked and must NOT refresh the timestamp
    expect(relanceHit(state, relanceKey("a", "s"), RELANCE_WINDOW_MS - 1)).toBe(0);
    expect(relanceHit(state, relanceKey("a", "s"), RELANCE_WINDOW_MS + 1)).toBeNull();
  });

  it("prunes the stale entries on record", () => {
    const state = new Map();
    recordRelance(state, relanceKey("a", "s"), 0);
    recordRelance(state, relanceKey("b", "t"), RELANCE_WINDOW_MS * 2);
    expect(state.has(relanceKey("a", "s"))).toBe(false);
    expect(state.has(relanceKey("b", "t"))).toBe(true);
  });

  it("different keys never collide", () => {
    const state = new Map();
    recordRelance(state, relanceKey("a", "s1"), 0);
    expect(relanceHit(state, relanceKey("a", "s2"), 1)).toBeNull();
    expect(relanceHit(state, relanceKey("b", "s1"), 1)).toBeNull();
  });
});
