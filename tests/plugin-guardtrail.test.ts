import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { GuardtrailV2 } from "../src/plugin-v2.js";
import { formatGuardtrailSidebarCollapsed, formatGuardtrailSidebarExpanded } from "../src/rpc.js";

const dirs: string[] = [];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gt-plugin-"));
  dirs.push(dir);
});
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

type Hook = { dispose: () => Promise<void> };
type ShellHook = (input: { env: Record<string, string | undefined> }) => void;
type PermHook = (event: Record<string, unknown>) => void;
type AfterHook = (input: Record<string, unknown>) => void;
type BeforeHook = (input: Record<string, unknown>) => void;
type PermEvent = {
  sessionID: string;
  agent?: string;
  action: string;
  resources: string[];
  effect: string;
  message?: string;
};
type Captured = {
  shell?: ShellHook;
  perm?: PermHook;
  after?: AfterHook;
  before?: BeforeHook;
  context?: (input: { agent?: string; system: Array<{ type: string; text: string }> }) => void;
  eventSubscribe?: { types?: readonly string[]; signal?: AbortSignal };
  updated: Array<{ id: string; description: string }>;
  sessionApi: { interrupt: Array<unknown>; compact: Array<unknown>; prompt: Array<unknown> };
  pushTextEvent: (data: { sessionID: string; text: string }) => Promise<void>;
  tools: Array<{
    name: string;
    execute: (args: Record<string, unknown>) => Promise<{ content: string }>;
  }>;
  rpcHandlers: Record<string, (input: unknown) => Promise<unknown>>;
  storage: Map<string, unknown>;
  disposed: string[];
};

function fakeCtx(): { ctx: { options: Record<string, unknown> }; cap: Captured } {
  const cap: Captured = {
    tools: [],
    rpcHandlers: {},
    storage: new Map(),
    disposed: [],
    sessionApi: { interrupt: [], compact: [], prompt: [] },
    pushTextEvent: async () => {},
    updated: [],
  };
  const hooks: Record<string, (cb: never) => Hook> = {
    "create.before": (cb) => {
      cap.shell = cb as unknown as ShellHook;
      return { dispose: async () => {} };
    },
    evaluate: (cb) => {
      cap.perm = cb as unknown as PermHook;
      return { dispose: async () => {} };
    },
    "execute.before": (cb) => {
      cap.before = cb as unknown as BeforeHook;
      return { dispose: async () => {} };
    },
    "execute.after": (cb) => {
      cap.after = cb as unknown as AfterHook;
      return { dispose: async () => {} };
    },
    context: (cb) => {
      cap.context = cb as unknown as NonNullable<Captured["context"]>;
      return { dispose: async () => {} };
    },
  };
  const ctx = {
    options: { dataDir: dir },
    location: { directory: "/tmp", project: { id: "p", directory: "/tmp", canonical: "/tmp" } },
    shell: { hook: async (name: string, cb: never) => hooks[name]?.(cb) },
    session: {
      hook: async (name: string, cb: never) => hooks[name]?.(cb),
      interrupt: async (input: unknown) => {
        cap.sessionApi.interrupt.push(input);
      },
      compact: async (input: unknown) => {
        cap.sessionApi.compact.push(input);
      },
      prompt: async (input: unknown) => {
        cap.sessionApi.prompt.push(input);
      },
    },
    event: {
      subscribe: (input?: { types?: readonly string[]; signal?: AbortSignal }) => {
        if (input) cap.eventSubscribe = input;
        const buffer: Array<{ type: string; data: unknown }> = [];
        const waiters: Array<(r: IteratorResult<unknown>) => void> = [];
        let closed = false;
        const wake = () => {
          if (buffer.length === 0 && !closed) return; // no spurious wake: an empty open stream waits
          const w = waiters.shift();
          if (w)
            w(
              buffer.length > 0
                ? { value: buffer.shift(), done: false }
                : { value: undefined, done: true },
            );
        };
        cap.pushTextEvent = async (data) => {
          buffer.push({ type: "session.text.ended", data });
          wake();
        };
        input?.signal?.addEventListener("abort", () => {
          closed = true;
          wake();
        });
        const iterable: AsyncIterable<unknown> = {
          [Symbol.asyncIterator]() {
            return {
              next: () =>
                buffer.length > 0
                  ? Promise.resolve({ value: buffer.shift(), done: false })
                  : closed
                    ? Promise.resolve({ value: undefined, done: true })
                    : new Promise<IteratorResult<unknown>>((resolve) => waiters.push(resolve)),
            };
          },
        };
        return iterable;
      },
    },
    permission: { hook: async (name: string, cb: never) => hooks[name]?.(cb) },
    tool: {
      hook: async (name: string, cb: never) => hooks[name]?.(cb),
      transform: async (
        fn: (editor: {
          add: (t: never) => void;
          update: (id: string, fn: (tool: { description?: string }) => void) => void;
        }) => void,
      ) => {
        fn({
          add: (spec: never) => {
            const s = spec as { name: string; execute: Captured["tools"][0]["execute"] };
            cap.tools.push({ name: s.name, execute: s.execute });
          },
          update: (id, fn) => {
            const tool = { description: `Spawn a subagent for ${id}.` };
            fn(tool);
            cap.updated.push({ id, description: tool.description ?? "" });
          },
        });
        return {
          dispose: async () => {
            cap.disposed.push("tools");
          },
        };
      },
    },
    rpc: {
      register: async (
        _def: unknown,
        handlers: Record<string, (input: unknown) => Promise<unknown>>,
      ) => {
        Object.assign(cap.rpcHandlers, handlers);
        return { dispose: async () => {} };
      },
    },
    storage: {
      get: async (key: string) => cap.storage.get(key),
      set: async (key: string, value: unknown) => void cap.storage.set(key, value),
    },
  };
  return { ctx: ctx as { options: Record<string, unknown> }, cap };
}

describe("guardtrail relance-doublon hook", () => {
  const call = (
    cap: { before?: BeforeHook },
    tool: string,
    sessionID: string,
    input: Record<string, unknown>,
  ) => cap.before?.({ tool, sessionID, agent: "orq", id: "c1", messageID: "m1", input });

  it("blocks the identical mesh_send within the window and names the escape", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const send = (subject: string) =>
      call(cap, "mesh_send", "s1", { to: "sysops-ricinus", subject, body: "b" });
    expect(() => send("status: deploy")).not.toThrow();
    expect(() => send("status: deploy")).toThrow(/guardtrail \(relance-doublon\)/);
    expect(() => send("status: deploy")).toThrow(/new subject/);
    expect(() => send("status: other")).not.toThrow();
    await cleanup?.();
  });

  it("keys mesh_ask on the body and ignores the other tools", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const ask = (body: string) => call(cap, "mesh_ask", "s1", { to: "a", body });
    expect(() => ask("the question?")).not.toThrow();
    expect(() => ask("the question?")).toThrow(/relance-doublon/);
    expect(() => ask("the other question?")).not.toThrow();
    expect(() => call(cap, "shell", "s1", { command: "ls" })).not.toThrow();
    expect(() => call(cap, "mesh_send", "s1", { to: "a" })).not.toThrow(); // no subject = untouched
    await cleanup?.();
  });

  it("the dedupe is per session", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const send = (sessionID: string) =>
      call(cap, "mesh_send", sessionID, { to: "a", subject: "s", body: "b" });
    expect(() => send("s1")).not.toThrow();
    expect(() => send("s2")).not.toThrow();
    expect(() => send("s1")).toThrow(/relance-doublon/);
    await cleanup?.();
  });
});

describe("guardtrail L2 evaluate hook", () => {
  it("opencode service restart -> deny with the guardtrail message", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const event: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["opencode service restart"],
      effect: "allow",
    };
    cap.perm?.(event);
    expect(event.effect).toBe("deny");
    expect(String(event.message)).toContain("guardtrail (opencode-service):");
    expect(String(event.message)).toContain("operator-only");
    await cleanup?.();
  });

  it("plan agent + the shell writes = deny with the reformulation; the reads stay open", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    for (const cmd of [
      "git push origin main",
      "git commit -m x",
      "git tag v1",
      "curl -s https://x -X POST --data a=b",
      "npm publish",
      "docker run -it node",
      "rm -rf build",
      "gh pr merge 12 --squash",
    ]) {
      const ev: PermEvent = { sessionID: "s1", action: "shell", resources: [cmd], effect: "allow" };
      cap.perm?.(Object.assign(ev, { agent: "plan" }));
      expect(ev.effect).toBe("deny");
      expect(String(ev.message)).toContain("guardtrail (readonly-");
      expect(String(ev.message)).toContain("build step");
    }
    for (const cmd of [
      "git log --oneline -5",
      "ls",
      "grep -rn x src",
      "curl -s https://x",
      "docker ps",
      "gh pr view 12",
    ]) {
      const ev: PermEvent = { sessionID: "s1", action: "shell", resources: [cmd], effect: "allow" };
      cap.perm?.(Object.assign(ev, { agent: "plan" }));
      expect(ev.effect).toBe("allow");
    }
    await cleanup?.();
  });

  it("no plan-mode preamble: the native plan agent owns its instructions (0 tokens added)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    expect(cap.context).toBeUndefined(); // no session context hook registered
    await cleanup?.();
  });

  it("a chained command cannot hide a write from a read-only agent", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const ev: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["ls -la", "rm -rf build"],
      effect: "allow",
    };
    cap.perm?.(Object.assign(ev, { agent: "plan" }));
    expect(ev.effect).toBe("deny");
    expect(String(ev.message)).toContain("guardtrail (readonly-shell-write)");
    await cleanup?.();
  });

  it("every registration is disposed (no duplicate tools after a reload)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    await cleanup?.();
    expect(cap.disposed).toEqual(["tools"]);
  });

  it("the degeneration watch: the loop text remediates, the healthy text does not", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    expect(cap.eventSubscribe?.types).toEqual(["session.text.ended"]); // the durable text event
    await cap.pushTextEvent({ sessionID: "s9", text: "the the the the the the" });
    await new Promise((r) => setTimeout(r, 50)); // the fire-and-forget consumer
    expect(cap.sessionApi.interrupt).toHaveLength(1);
    expect(cap.sessionApi.compact).toHaveLength(1);
    expect(cap.sessionApi.prompt).toHaveLength(1);
    expect(JSON.stringify(cap.sessionApi.prompt[0])).toContain("s9");
    await cap.pushTextEvent({ sessionID: "s9", text: "the plan is solid and the tests pass" });
    await new Promise((r) => setTimeout(r, 20));
    expect(cap.sessionApi.interrupt).toHaveLength(1); // the healthy text: nothing
    await cleanup?.();
  });

  it("the delegation nudge: the subagent description enriched once, the inline scan promoted at 2", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const subagent = cap.updated.find((u) => u.id === "subagent");
    expect(subagent?.description).toContain("guardtrail delegation guidance"); // the suffix rides
    expect(subagent?.description).toContain("read-only investigator");
    // the recurrence: the same scan head twice = one promotion
    const ok = (command: string) => ({
      tool: "shell",
      input: { command },
      sessionID: "s1",
      agent: "build",
      status: "success",
      result: { output: "x", metadata: {} },
    });
    cap.after?.(ok("rg pattern src") as never);
    cap.after?.(ok("rg pattern src") as never);
    const jsonl = readFileSync(join(dir, "promotions.jsonl"), "utf8");
    expect(jsonl).toContain("shell|rg pattern|inline-scan"); // the head = 2 tokens: the recurrence is per-pattern
    await cleanup?.();
  });

  it("resources list: the second command still fires; configured deny stays deny", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const event: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["cd /x", "opencode service status"],
      effect: "allow",
    };
    cap.perm?.(event);
    expect(event.effect).toBe("deny");
    const alreadyDenied: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["echo hi"],
      effect: "deny",
      message: "custom",
    };
    cap.perm?.(alreadyDenied);
    expect(alreadyDenied.effect).toBe("deny"); // never lowered
    expect(alreadyDenied.message).toBe("custom");
    await cleanup?.();
  });

  it("a guardtrail ask never lowers a deny; an ask stays ask", async () => {
    writeFileSync(
      join(dir, "rules.json"),
      JSON.stringify({
        v: 1,
        rules: [{ id: "soft", resource: "git tag *", effect: "ask", reason: "soft" }],
      }),
    );
    const { ctx, cap } = fakeCtx();
    ctx.options = { dataDir: dir, rulesFile: join(dir, "rules.json") };
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const denied: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["git tag -a v1"],
      effect: "deny",
    };
    cap.perm?.(denied);
    expect(denied.effect).toBe("deny"); // the ask rule does not lower
    const asked: {
      sessionID: string;
      action: string;
      resources: string[];
      effect: string;
      message?: string;
    } = { sessionID: "s2", action: "shell", resources: ["git tag -a v1"], effect: "ask" };
    cap.perm?.(asked);
    expect(asked.effect).toBe("ask");
    await cleanup?.();
  });

  it("freeze rules: off without the file, on with it, off after removal (no reload)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const mk = (): PermEvent => ({
      sessionID: "s1",
      action: "shell",
      resources: ["git tag -a v1"],
      effect: "allow",
    });
    const noFile = mk();
    cap.perm?.(noFile);
    expect(noFile.effect).toBe("allow");
    writeFileSync(join(dir, "freeze"), "");
    const frozen = mk();
    cap.perm?.(frozen);
    expect(frozen.effect).toBe("deny");
    expect(String(frozen.message)).toContain("release freeze");
    rmSync(join(dir, "freeze"));
    const after = mk();
    cap.perm?.(after);
    expect(after.effect).toBe("allow");
    await cleanup?.();
  });

  it("the user file overrides a pack rule to ask (the same id wins)", async () => {
    writeFileSync(
      join(dir, "rules.json"),
      JSON.stringify({
        v: 1,
        rules: [
          {
            id: "opencode-service",
            effect: "ask",
            resource: "opencode service *",
            reason: "ask first",
          },
        ],
      }),
    );
    const { ctx, cap } = fakeCtx();
    ctx.options = { dataDir: dir, rulesFile: join(dir, "rules.json") };
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const event: PermEvent = {
      sessionID: "s1",
      action: "shell",
      resources: ["opencode service status"],
      effect: "allow",
    };
    cap.perm?.(event);
    expect(event.effect).toBe("ask");
    expect(String(event.message)).toContain("ask first");
    await cleanup?.();
  });
});

describe("recurrence detection", () => {
  const backgrounded = (command: string) => ({
    tool: "shell",
    sessionID: "s1",
    agent: "build",
    status: "completed",
    input: { command },
    result: { output: { exitCode: 0 }, metadata: { status: "running" } },
  });

  it("a backgrounded command twice -> exactly 1 promotion, 1 jsonl line, 1 log", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    cap.after?.(backgrounded("git tag -a v1 -m x"));
    expect(existsSync(join(dir, "promotions.jsonl"))).toBe(false);
    cap.after?.(backgrounded("git tag -a v1 -m x"));
    const jsonl = readFileSync(join(dir, "promotions.jsonl"), "utf8");
    expect(jsonl.split("\n").filter((l) => l.trim().length > 0)).toHaveLength(1);
    expect(jsonl).toContain('"signature":"shell|git tag|backgrounded"');
    expect(jsonl).toContain('"count":2');
    cap.after?.(backgrounded("git tag -a v1 -m x"));
    expect(
      readFileSync(join(dir, "promotions.jsonl"), "utf8")
        .split("\n")
        .filter((l) => l.trim().length > 0),
    ).toHaveLength(1);
    await cleanup?.();
  });

  it("background:true still running = ignored; exitCode 1 = ignored; our own deny error = not recorded twice", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    cap.after?.({
      tool: "shell",
      sessionID: "s1",
      agent: "build",
      status: "completed",
      input: { command: "npm test", background: true },
      result: { output: { exitCode: null }, metadata: { status: "running" } },
    });
    cap.after?.({
      tool: "shell",
      sessionID: "s1",
      agent: "build",
      status: "completed",
      input: { command: "npm test" },
      result: { output: { exitCode: 1 }, metadata: { status: "exited" } },
    });
    expect(existsSync(join(dir, "promotions.jsonl"))).toBe(false);
    // a guardtrail denial error -> not recorded again (already in the deny path)
    cap.after?.({
      tool: "shell",
      sessionID: "s1",
      agent: "build",
      status: "error",
      input: { command: "git tag -a v2" },
      error: { message: "guardtrail (freeze-git-tag): release freeze" },
    });
    expect(existsSync(join(dir, "promotions.jsonl"))).toBe(false);
    await cleanup?.();
  });

  it("two denials -> 1 promotion with the denied signature; the concurrent stores -> 1 promotion", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const event = () => ({
      sessionID: "s1",
      action: "shell",
      resources: ["systemctl restart opencode"],
      effect: "allow",
    });
    cap.perm?.(event());
    cap.perm?.(event());
    const jsonl = existsSync(join(dir, "promotions.jsonl"))
      ? readFileSync(join(dir, "promotions.jsonl"), "utf8")
      : "";
    expect(jsonl).toContain('"signature":"shell|denied:opencode-systemctl"');
    expect(jsonl.split("\n").filter((l) => l.trim().length > 0)).toHaveLength(1);
    await cleanup?.();
  });

  it("enforced.jsonl id -> status shows closed 1, open 0", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    cap.perm?.({
      sessionID: "s1",
      action: "shell",
      resources: ["systemctl restart opencode"],
      effect: "allow",
    });
    cap.perm?.({
      sessionID: "s1",
      action: "shell",
      resources: ["systemctl restart opencode"],
      effect: "allow",
    });
    const jsonl = readFileSync(join(dir, "promotions.jsonl"), "utf8");
    const id = (JSON.parse(jsonl.trim()) as { id: string }).id;
    writeFileSync(
      join(dir, "enforced.jsonl"),
      `${JSON.stringify({ v: 1, id, closed_at: 1, ref: "lint" })}\n`,
    );
    const status = (await cap.rpcHandlers.snapshot?.({})) as { open: number; closed: number };
    expect(status.open).toHaveLength(0);
    expect(status.closed).toBe(1);
    await cleanup?.();
  });
});

describe("guardtrail tools + rpc", () => {
  it("status and check tools", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    expect(cap.tools.map((t) => t.name).sort()).toEqual(["guardtrail_check", "guardtrail_status"]);
    const status = await cap.tools.find((t) => t.name === "guardtrail_status")?.execute({});
    expect(String(status?.content)).toContain("frozen: no");
    expect(String(status?.content)).toContain("opencode-ops");
    expect(String(status?.content)).toContain("release-freeze");
    const check = await cap.tools
      .find((t) => t.name === "guardtrail_check")
      ?.execute({ command: "git push origin v1.2.3" });
    expect(String(check?.content)).toContain("no rule fires");
    await cleanup?.();
  });

  it("guardtrail_check: deny / ask / no rule", async () => {
    const { ctx, cap } = fakeCtx();
    writeFileSync(
      join(dir, "rules.json"),
      JSON.stringify({
        v: 1,
        rules: [{ id: "asky", resource: "docker *", effect: "ask", reason: "careful" }],
      }),
    );
    ctx.options = { dataDir: dir, rulesFile: join(dir, "rules.json") };
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const deny = (await cap.rpcHandlers.check?.({ command: "opencode service status" })) as {
      text: string;
    };
    expect(deny.text).toContain("deny by opencode-service");
    const ask = (await cap.rpcHandlers.check?.({ command: "docker ps" })) as { text: string };
    expect(ask.text).toContain("ask by asky");
    const none = (await cap.rpcHandlers.check?.({ command: "echo hi" })) as { text: string };
    expect(none.text).toContain("no rule fires");
    await cleanup?.();
  });

  it("setFreeze flips the marker; the sidebar persists", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const before = (await cap.rpcHandlers.snapshot?.({})) as { frozen: boolean };
    expect(before.frozen).toBe(false);
    const after = (await cap.rpcHandlers.setFreeze?.({ on: true })) as { frozen: boolean };
    expect(after.frozen).toBe(true);
    expect(existsSync(join(dir, "freeze"))).toBe(true);
    (await cap.rpcHandlers.setSidebar?.({ collapsed: true })) as unknown;
    expect((await cap.rpcHandlers.getSidebar?.({})) as { collapsed: boolean }).toEqual({
      collapsed: true,
    });
    await cleanup?.();
  });
});

describe("TUI sidebar formatters", () => {
  const snap = {
    frozen: true,
    rules: 15,
    rulesError: null,
    open: [{ id: "gt-abc123", signature: "shell|git tag|backgrounded", count: 2 }],
    closed: 1,
  };
  it("expanded + collapsed (the glyphs + the labels)", () => {
    const expanded = formatGuardtrailSidebarExpanded(snap);
    expect(expanded.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain("⊘  freeze on"); // the glyph + the word (the mesh unread pattern)
    expect(expanded.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain("⛨  15 rules"); // the glyph + the word
    const bare = formatGuardtrailSidebarExpanded(snap, { icons: false });
    expect(bare.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain("freeze on"); // the no-icons fallback keeps the label
    expect(bare.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain("rules 15"); // the de-dup

    const collapsed = formatGuardtrailSidebarCollapsed(snap);
    expect(collapsed.map((s) => s.text).join("")).toContain("⊘"); // the bare freeze glyph, no dot
    expect(collapsed.map((s) => s.text).join("")).toContain(" ·1 Open"); // the count glued to the dot, caps
    const foldBare = formatGuardtrailSidebarCollapsed(snap, { icons: false });
    expect(foldBare.map((s) => s.text).join("")).toContain("▶ Guardtrail Frozen"); // the no-icons fallback word
  });
  it("collapsed at rest: no signals, the singular rule label (the false branches)", () => {
    const rest = formatGuardtrailSidebarCollapsed({ ...snap, frozen: false, open: [], rules: 1 });
    expect(rest.map((s) => s.text).join("")).toContain("1 Rule"); // the singular label
    expect(rest.map((s) => s.text).join("")).not.toContain("Frozen"); // the off = omitted
    expect(rest.map((s) => s.text).join("")).not.toContain("open"); // the 0 = omitted
  });
  it("rules error rides the expanded panel", () => {
    const withError = formatGuardtrailSidebarExpanded({ ...snap, rulesError: "bad json" });
    expect(withError.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain(
      "rules file invalid",
    );
  });
});

describe("the remaining hook + rpc surfaces (coverage)", () => {
  it("L1 shell hook: hardenEnv runs on the hook input", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const input = {
      env: { PATH: "/usr/bin", GIT_EDITOR: "vim" } as Record<string, string | undefined>,
    };
    cap.shell?.(input);
    expect(input.env.GIT_EDITOR).toBe("true");
    expect(input.env.PAGER).toBe("cat");
    expect(input.env.PATH).toBe("/usr/bin");
    await cleanup?.();
  });

  it("rpc rules handler lists the composed rules", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const rules = (await cap.rpcHandlers.rules?.({})) as Array<{ id: string; effect: string }>;
    expect(rules.length).toBeGreaterThan(4);
    expect(rules.some((r) => r.id === "opencode-service")).toBe(true);
    expect(rules.some((r) => r.id === "freeze-git-tag")).toBe(true);
    await cleanup?.();
  });

  it("status dialog prints 'none' when no promotions are open", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const status = (await cap.rpcHandlers.snapshot?.({})) as { open: unknown[] };
    expect(status.open).toEqual([]);
    const tool = cap.tools.find((t) => t.name === "guardtrail_status");
    const out = await tool?.execute({});
    expect(String(out?.content)).toContain("none");
    await cleanup?.();
  });

  it("rpc getSidebar defaults false; the false branch of the freeze flag rides the same handlers", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    expect((await cap.rpcHandlers.getSidebar?.({})) as { collapsed: boolean }).toEqual({
      collapsed: false,
    });
    const before = (await cap.rpcHandlers.snapshot?.({})) as { frozen: boolean };
    expect(before.frozen).toBe(false);
    await cleanup?.();
  });
});

describe("formatter branches (the overflow and closed lines)", () => {
  it("expanded: >3 open promotions cap at 3 + the closed line", () => {
    const snap = {
      frozen: false,
      rules: 4,
      rulesError: null,
      open: [
        { id: "gt-a", signature: "shell|a|backgrounded", count: 2 },
        { id: "gt-b", signature: "shell|b|backgrounded", count: 2 },
        { id: "gt-c", signature: "shell|c|backgrounded", count: 2 },
        { id: "gt-d", signature: "shell|d|backgrounded", count: 2 },
        { id: "gt-e", signature: "shell|e|backgrounded", count: 2 },
      ],
      closed: 2,
    };
    const expanded = formatGuardtrailSidebarExpanded(snap);
    const flat = expanded.map((l) => l.map((s) => s.text).join("")).join("\n");
    expect(flat).toContain("gt-c"); // the first 3 listed
    expect(flat).not.toContain("gt-d"); // the overflow dropped
    expect(flat).toContain("✔  2 closed"); // the closed glyph + the word
    expect(flat).not.toContain("closed: "); // the bare old label gone
    expect(flat).toContain("⟳"); // the promotions glyph
  });

  it("rules() handler returns the freeze pack entries too", async () => {
    const { ctx, cap } = fakeCtx();
    writeFileSync(join(dir, "freeze"), "");
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const rules = (await cap.rpcHandlers.rules?.({})) as Array<{ id: string; when: string }>;
    expect(rules.some((r) => r.when === "freeze" && r.id === "freeze-push-tags")).toBe(true);
    await cleanup?.();
  });
});

describe("backgrounded foreground commands", () => {
  it("the 2nd backgrounded run of the same head = 1 promotion, no plugin.log hint", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const running = (command: string) => ({
      tool: "shell",
      sessionID: "s1",
      agent: "build",
      status: "completed",
      input: { command },
      result: { output: { exitCode: null }, metadata: { status: "running" } },
    });
    cap.after?.(running("pnpm verify"));
    expect(existsSync(join(dir, "promotions.jsonl"))).toBe(false);
    cap.after?.(running("pnpm verify"));
    cap.after?.(running("cargo build"));
    const lines = readFileSync(join(dir, "promotions.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"signature":"shell|pnpm verify|backgrounded"');
    const log = readFileSync(join(dir, "plugin.log"), "utf8");
    expect(log).not.toContain("long foreground task");
    await cleanup?.();
  });
});

describe("the agent-mode enforcement (0.2.0)", () => {
  it("a plan agent edit is left to the native plan policy (its plan dir stays writable)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const event: PermEvent = {
      sessionID: "s1",
      agent: "plan",
      action: "edit",
      resources: ["/home/u/.opencode/plan/plan.md"],
      effect: "allow", // the native plan agent allows its own plan dir
    };
    cap.perm?.(event);
    expect(event.effect).toBe("allow");
    await cleanup?.();
  });

  it("a review agent write -> deny; a build agent edit -> untouched", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const review = {
      sessionID: "s1",
      agent: "review",
      action: "edit",
      resources: ["f.ts"],
      effect: "allow",
    };
    cap.perm?.(review);
    expect(review.effect).toBe("deny");
    const build = {
      sessionID: "s1",
      agent: "build",
      action: "edit",
      resources: ["f.ts"],
      effect: "allow",
    };
    cap.perm?.(build);
    expect(build.effect).toBe("allow"); // the build agent keeps its surface
    await cleanup?.();
  });

  it("an already-deny plan event keeps its deny (only-tightens holds)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const denied = {
      sessionID: "s1",
      agent: "plan",
      action: "edit",
      resources: ["f.ts"],
      effect: "deny",
      message: "custom",
    };
    cap.perm?.(denied);
    expect(denied.effect).toBe("deny");
    expect(denied.message).toBe("custom");
    await cleanup?.();
  });

  it("a plan agent shell command is NOT gated by the mode (the rules handle it)", async () => {
    const { ctx, cap } = fakeCtx();
    const cleanup = await GuardtrailV2.setup(ctx as never);
    const shell = {
      sessionID: "s1",
      agent: "plan",
      action: "shell",
      resources: ["opencode service status"],
      effect: "allow",
    };
    cap.perm?.(shell);
    expect(shell.effect).toBe("deny"); // the opencode-ops pack fires (the action = shell)
    await cleanup?.();
  });
});
