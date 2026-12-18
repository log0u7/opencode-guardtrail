import { describe, expect, it } from "vitest";

import {
  MAX_REMEDIATIONS,
  createDegenerationGuard,
  isDegeneration,
} from "../src/lib/degeneration.js";

describe("isDegeneration (the repetition-loop check)", () => {
  it("flags the same word repeated to the threshold", () => {
    expect(isDegeneration("the the the the the the")).toBe(true); // 6 = the threshold
    expect(isDegeneration("The The The The The The.")).toBe(true); // the case rides
    expect(isDegeneration("okay so the the the the the the the end")).toBe(true); // 7, inside prose
  });
  it("spares the runs under the threshold and the normal prose", () => {
    expect(isDegeneration("the the the the the")).toBe(false); // 5 = under
    expect(isDegeneration("the cat sat on the mat")).toBe(false);
    expect(isDegeneration("very very good very very fast")).toBe(false); // separated repeats
  });
  it("ignores code fences and single-char words", () => {
    expect(isDegeneration("```\nthe the the the the the\n```")).toBe(false); // the code block
    expect(isDegeneration("a a a a a a")).toBe(false); // 1-char words never count
    expect(isDegeneration("is is is is is is")).toBe(true); // 2-char words do
  });
  it("catches the punctuation loops the letter check missed (the ricinus misses 18-12)", () => {
    expect(isDegeneration("--------")).toBe(false); // a short separator stays legit
    expect(isDegeneration("--------------------")).toBe(true); // a 20-dash run = the loop
    expect(isDegeneration("===================")).toBe(true); // the 19-char = run
    expect(isDegeneration("le ==== le =================== le ==")).toBe(true); // the mixed loop
  });
  it("catches the identical-line repetition (the separator-line loop)", () => {
    expect(isDegeneration("--------\n--------\n--------")).toBe(true); // 3 identical lines
    expect(isDegeneration("--------\n--------")).toBe(false); // 2 = under
    expect(isDegeneration("| a | b |\n| c | d |\n| e | f |")).toBe(false); // distinct rows = a real table
  });
  it("handles the empty and the short", () => {
    expect(isDegeneration("")).toBe(false);
    expect(isDegeneration("the")).toBe(false);
  });
});

describe("createDegenerationGuard (the remediation sequence)", () => {
  const LOOP = "the the the the the the";
  const api = () => {
    const calls: string[] = [];
    return {
      calls,
      interrupt: async (input: unknown) => {
        calls.push(`interrupt:${JSON.stringify(input)}`);
      },
      compact: async (input: unknown) => {
        calls.push(`compact:${JSON.stringify(input)}`);
      },
      prompt: async (input: unknown) => {
        calls.push(`prompt:${JSON.stringify(input)}`);
      },
    };
  };

  it("runs interrupt -> compact -> prompt once on a loop", async () => {
    const a = api();
    const guard = createDegenerationGuard(a);
    const remediated = await guard.handle(LOOP, "s1");
    expect(remediated).toBe(true);
    expect(a.calls.map((c) => c.slice(0, c.indexOf(":")))).toEqual([
      "interrupt",
      "compact",
      "prompt",
    ]);
    expect(a.calls[0]).toContain('"resume":false');
    expect(a.calls[1]).toContain("s1");
    expect(a.calls[2]).toContain("remediation");
  });
  it("does nothing on a healthy text", async () => {
    const a = api();
    const guard = createDegenerationGuard(a);
    expect(await guard.handle("the plan is solid", "s1")).toBe(false);
    expect(a.calls).toEqual([]);
  });
  it("caps the remediations per session", async () => {
    const a = api();
    const guard = createDegenerationGuard(a);
    for (let i = 0; i < MAX_REMEDIATIONS; i++) {
      expect(await guard.handle(LOOP, "s1")).toBe(true);
    }
    expect(await guard.handle(LOOP, "s1")).toBe(false); // the cap holds
    expect(a.calls.filter((c) => c.startsWith("interrupt"))).toHaveLength(MAX_REMEDIATIONS);
  });
  it("the cap is per session, not global", async () => {
    const a = api();
    const guard = createDegenerationGuard(a);
    expect(await guard.handle(LOOP, "s1")).toBe(true);
    expect(await guard.handle(LOOP, "s2")).toBe(true); // the other session rides
  });
  it("holds the inFlight lock: no concurrent remediation of one session", async () => {
    const a = api();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = {
      ...a,
      interrupt: async (input: unknown) => {
        a.calls.push(`interrupt:${JSON.stringify(input)}`);
        await gate;
      },
    };
    const guard = createDegenerationGuard(slow);
    const first = guard.handle(LOOP, "s1");
    const second = await guard.handle(LOOP, "s1"); // arrives while the first runs
    expect(second).toBe(false);
    release?.();
    expect(await first).toBe(true);
  });
  it("reports the detection sample through the callback", async () => {
    const a = api();
    const samples: string[] = [];
    const guard = createDegenerationGuard(a, (sample) => samples.push(sample));
    await guard.handle(`prefix ${LOOP} suffix`, "s1");
    expect(samples[0]).toContain("the the");
  });
  it("a failing remediation never throws and does not count", async () => {
    const a = api();
    let broken = true;
    const flaky = {
      ...a,
      interrupt: async (input: unknown) => {
        if (broken) {
          broken = false;
          throw new Error("host gone");
        }
        await a.interrupt(input);
      },
    };
    const guard = createDegenerationGuard(flaky);
    expect(await guard.handle(LOOP, "s1")).toBe(false); // swallowed, no throw
    expect(await guard.handle(LOOP, "s1")).toBe(true); // the count did not move: the retry runs
  });
});
