import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { createDurableStore } from "./lib/persist.js";
import { appendPromotion, isFrozen, readEnforced, setFrozen } from "./lib/contract.js";
import { head } from "./lib/command.js";
import { createRuleset, type Ruleset } from "./lib/ruleset.js";
import { record, listPromotions, openStore, type StoreDb } from "./lib/store.js";
import { decide, ruleMessage, RULE_MESSAGE_RE, splitCommand, STRENGTH } from "./lib/rules.js";
import { createDegenerationGuard } from "./lib/degeneration.js";
import { appendDelegationSuffix, isInlineScan } from "./lib/nudge.js";
import { hardenEnv } from "./lib/env.js";
import { relanceHit, relanceKey, recordRelance, type RelanceState } from "./lib/relance.js";
import { DEFAULT_PACKS, defaultDataDir, defaultRulesFile, parseOptions } from "./options.js";
import { pluginWarn } from "./lib/plugin-log.js";
import { GuardtrailRpc } from "./rpc.js";

const TAG = (m: string) => console.log(`[opencode-guardtrail] ${m}`);

export const GuardtrailV2 = Plugin.define({
  id: "@log0u7/opencode-guardtrail",
  async setup(ctx: Plugin.Context) {
    const o = parseOptions(ctx.options);
    const dataDir = o.dataDir ?? defaultDataDir();
    const env = o.env ?? {};
    const promoteAt = o.promoteAt ?? 2;
    mkdirSync(dataDir, { recursive: true });
    let db: StoreDb | null = null;
    const getDb = (): StoreDb => {
      db ??= openStore(join(dataDir, "guardtrail.db"));
      return db;
    };
    const ruleset: Ruleset = createRuleset({
      packs: o.packs ?? [...DEFAULT_PACKS],
      rulesFile: o.rulesFile ?? defaultRulesFile(),
      inline: o.rules ?? [],
      packDir: join(dirname(fileURLToPath(import.meta.url)), "..", "rules"),
      onInvalid: (m) => pluginWarn(dataDir, `rules file invalid: ${m}`),
    });
    /** Detection must NEVER break a tool call or a permission decision: a
     * busy/locked store or a full disk is logged, the call goes on. */
    const recordFailure = (o: Parameters<typeof record>[1]): void => {
      try {
        const p = record(getDb(), o, promoteAt);
        if (!p) return;
        appendPromotion(dataDir, p);
        pluginWarn(dataDir, `promotion ${p.id}: ${p.signature} x${p.count}`);
      } catch (error) {
        pluginWarn(
          dataDir,
          `detection skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    // ---- L1: environment hardening -----------------------------------------
    const shell = await ctx.shell.hook("create.before", (input) => {
      hardenEnv(input.env, env);
    });

    // ---- L2: user rules via the permission engine ---------------------------
    // Only ever TIGHTENS: a configured deny stays deny, an ask never drops to
    // allow, a guardtrail deny beats an ask. Weaker decisions return untouched.
    const perm = await ctx.permission.hook("evaluate", (event) => {
      const agent = String(event.agent ?? "");
      const rule = decide(
        event.action,
        event.resources,
        ruleset.current(),
        isFrozen(dataDir),
        agent,
      );
      if (rule === null || STRENGTH[rule.effect] <= STRENGTH[event.effect]) return;
      event.effect = rule.effect;
      event.message = ruleMessage(rule);
      if (rule.effect !== "deny") return;
      // The rule id IS the recurrence: the same rule hit twice = one loop,
      // whatever the exact command.
      recordFailure({
        signature: `${event.action}|denied:${rule.id}`,
        sessionID: event.sessionID,
        agent,
        ts: Date.now(),
        sample: event.resources.join(" && "),
      });
    });

    // ---- L3: the relance-doublon guard (mesh sends) --------------------------
    // The same (recipient, subject) twice within the window is the duplicate
    // follow-up the "state before relay" rule exists for. In-memory, per
    // session; the deny message names the escape (a new subject). The block
    // matches RULE_MESSAGE_RE so the after-hook does not re-record it, and the
    // recurrence feeds the promotion ledger like a rule denial.
    const relanceBySession = new Map<string, RelanceState>();
    await ctx.tool.hook("execute.before", (i) => {
      if (i.tool !== "mesh_send" && i.tool !== "mesh_ask") return;
      const input = i.input as { to?: unknown; subject?: unknown; body?: unknown };
      const to = typeof input.to === "string" ? input.to : "";
      const text =
        i.tool === "mesh_send" && typeof input.subject === "string"
          ? input.subject
          : typeof input.body === "string"
            ? input.body
            : "";
      if (to === "" || text === "") return;
      const key = relanceKey(to, text);
      let state = relanceBySession.get(i.sessionID);
      state ??= new Map();
      relanceBySession.set(i.sessionID, state);
      const now = Date.now();
      const hit = relanceHit(state, key, now);
      if (hit !== null) {
        const minutes = Math.max(1, Math.round((now - hit) / 60_000));
        recordFailure({
          signature: `${i.tool}|denied:relance-doublon`,
          sessionID: i.sessionID,
          agent: String(i.agent ?? ""),
          ts: now,
          sample: `${to}: ${text.slice(0, 120)}`,
        });
        throw new Error(
          `guardtrail (relance-doublon): the same (to=${to}, ${
            i.tool === "mesh_send" ? "subject" : "body"
          }) left ${minutes} min ago - check the board/inbox/state first; a deliberate relance = a new subject`,
        );
      }
      recordRelance(state, key, now);
    });

    // ---- Detection: non-rule failures worth promoting ----------------------
    // A plain non-zero exit is not a failure here (grep/test exit 1 is
    // normal); an error (spawn failure, rejected ask, native deny) or a
    // foreground command moved to the background (OpenCode's timeout) is.
    const after = await ctx.tool.hook("execute.after", (i) => {
      if (i.tool !== "shell") return;
      const input = i.input as { command?: unknown; background?: unknown };
      const command = typeof input.command === "string" ? input.command : "";
      let cls: string | null = null;
      if (i.status === "error") {
        cls = RULE_MESSAGE_RE.test(i.error.message) ? null : "error";
      } else if (input.background !== true && i.result.metadata?.status === "running") {
        cls = "backgrounded";
      } else if (isInlineScan(command)) {
        // A successful inline scan is not a failure - it is the delegation
        // nudge recurrence: the same head twice = a promotion candidate for
        // the review (rule or noise, the operator decides).
        cls = "inline-scan";
      }
      if (cls === null) return;
      recordFailure({
        signature: `shell|${head(command)}|${cls}`,
        sessionID: i.sessionID,
        agent: String(i.agent ?? ""),
        ts: Date.now(),
        sample: command,
      });
    });

    // ---- Degeneration detection + remediation (v0.2.x) ----------------------
    // The durable `session.text.ended` event carries the assembled assistant
    // text: a repetition loop ("the the the...") is checked there, and the
    // bounded remediation (interrupt -> compact -> prompt) heals the session.
    // The watch rides the memory plugin's reconnect pattern: a dead stream
    // retries with a doubling backoff, the dispose aborts it.
    const degenerationController = new AbortController();
    const degeneration = createDegenerationGuard(
      {
        interrupt: (input) => ctx.session.interrupt(input),
        compact: (input) => ctx.session.compact(input),
        prompt: (input) => ctx.session.prompt(input),
      },
      (sample) =>
        recordFailure({
          signature: "gen|repetition-loop",
          sessionID: "",
          agent: "",
          ts: Date.now(),
          sample,
        }),
    );
    void (async () => {
      let delay = 1_000;
      while (!degenerationController.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({
            types: ["session.text.ended"],
            signal: degenerationController.signal,
          })) {
            delay = 1_000; // a live stream resets the backoff
            const data = (event as { data?: { sessionID?: unknown; text?: unknown } }).data;
            if (typeof data?.sessionID !== "string" || typeof data.text !== "string") continue;
            if (await degeneration.handle(data.text, data.sessionID)) {
              pluginWarn(dataDir, `degeneration remediated: ${data.sessionID}`);
            }
          }
        } catch (error) {
          if (degenerationController.signal.aborted) break;
          pluginWarn(
            dataDir,
            `degeneration watch died: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 60_000);
      }
    })();

    // ---- Shared read models (tools + RPC) ------------------------------------
    const openPromotions = () => {
      const enforced = readEnforced(dataDir);
      return {
        open: listPromotions(getDb()).filter((p) => !enforced.has(p.id)),
        closed: enforced.size,
      };
    };
    /** The dry run: the same decide() as the permission hook, on a rough split. */
    const explain = (command: string, agent: string): string => {
      const rule = decide(
        "shell",
        splitCommand(command),
        ruleset.current(),
        isFrozen(dataDir),
        agent,
      );
      const display = head(command);
      return rule
        ? `${display} -> ${rule.effect} by ${rule.id} (${rule.source}): ${rule.reason}`
        : `${display} -> no rule fires`;
    };

    // ---- Tools --------------------------------------------------------------
    const tools = await ctx.tool.transform((editor) => {
      // The delegation nudge rides the subagent tool description (the model
      // reads it on every call): the idempotence marker keeps a re-transform
      // from appending twice. The V1 name `task` and the V2 `subagent` are
      // both candidates (the host renames drift).
      for (const id of ["subagent", "task"]) {
        editor.update(id, (tool) => {
          const next = appendDelegationSuffix(tool.description);
          if (next !== undefined) tool.description = next;
        });
      }
      editor.add({
        name: "guardtrail_status",
        description:
          "guardtrail state: freeze flag, active rules and sources, open/closed promotions",
        input: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const status = ruleset.status();
          const { open, closed } = openPromotions();
          const lines = [
            `frozen: ${isFrozen(dataDir) ? "yes" : "no"}`,
            `rules: ${status.rules} from ${status.sources.join(", ")}${
              status.error ? ` [rules file invalid: ${status.error}]` : ""
            }`,
            `open promotions (${open.length}): ${
              open
                .map((p) => `${p.id} ${p.signature} x${p.live} - ${p.sample.slice(0, 80)}`)
                .join("; ") || "none"
            }`,
            `closed: ${closed}`,
          ];
          return { content: lines.join("\n") };
        },
      });
      editor.add({
        name: "guardtrail_check",
        description:
          "Dry run: which guardtrail rule would fire for this command (optionally as another agent, e.g. plan). OpenCode's real parser may split the command differently: an explain, not a security control.",
        input: {
          type: "object",
          properties: {
            command: { type: "string", description: "The command to check" },
            agent: { type: "string", description: "The agent id to evaluate as (default: none)" },
          },
          required: ["command"],
          additionalProperties: false,
        },
        async execute(args) {
          const a = args as { command?: unknown; agent?: unknown };
          return {
            content: explain(
              typeof a.command === "string" ? a.command : "",
              typeof a.agent === "string" ? a.agent : "",
            ),
          };
        },
      });
    });

    // ---- RPC (the TUI sidebar) ---------------------------------------------
    // Sidebar collapse state persists HERE (the raw storage domain, the escaped
    // key) because TUI-side storage.store() throws for scoped plugin ids.
    const sidebarPersist = createDurableStore(
      ctx.storage,
      "@log0u7/opencode-guardtrail",
      "guardtrail-sidebar",
    );
    const rpc = await ctx.rpc.register(GuardtrailRpc, {
      snapshot: async () => {
        const status = ruleset.status();
        const { open, closed } = openPromotions();
        return {
          frozen: isFrozen(dataDir),
          rules: status.rules,
          rulesError: status.error,
          open: open.map((p) => ({ id: p.id, signature: p.signature, count: p.live })),
          closed,
        };
      },
      setFreeze: async (raw: unknown) => {
        const on = (raw as { on?: unknown }).on === true;
        setFrozen(dataDir, on);
        pluginWarn(dataDir, `freeze ${on ? "on" : "off"} (TUI)`);
        return { frozen: isFrozen(dataDir) };
      },
      rules: async () =>
        ruleset.current().map((r) => ({
          id: r.id,
          effect: r.effect,
          when: r.when,
          resource: r.resource,
          source: r.source,
        })),
      check: async (raw: unknown) => {
        const command = (raw as { command?: unknown }).command;
        return { text: explain(typeof command === "string" ? command : "", "") };
      },
      getSidebar: async () => ({ collapsed: (await sidebarPersist.load<boolean>()) === true }),
      setSidebar: async (raw: unknown) => {
        await sidebarPersist.save((raw as { collapsed?: unknown }).collapsed === true);
        return { ok: true };
      },
    });

    TAG(`active: ${ruleset.status().rules} rules`);

    return async () => {
      degenerationController.abort();
      await shell.dispose();
      await perm.dispose();
      await after.dispose();
      await tools.dispose();
      await rpc.dispose();
      db?.close();
      db = null;
      TAG("disposed");
    };
  },
});
