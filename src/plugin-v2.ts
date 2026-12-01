import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { createDurableStore } from "./lib/persist.js";
import { appendPromotion, isFrozen, readEnforced, setFrozen } from "./lib/contract.js";
import { head } from "./lib/command.js";
import { createRuleset, type Ruleset } from "./lib/ruleset.js";
import { record, listPromotions, openStore, type StoreDb } from "./lib/store.js";
import {
  agentModeMessage,
  agentShellWriteMessage,
  decide,
  isReadonlyShellWrite,
  MUTATING_TOOL_ACTIONS,
  READONLY_AGENT_MODES,
  ruleMessage,
  RULE_MESSAGE_RE,
  STRENGTH,
  type Rule,
} from "./lib/rules.js";
import { hardenEnv } from "./lib/env.js";
import { defaultDataDir, parseOptions } from "./options.js";
import { pluginWarn, storeLogDir } from "./lib/plugin-log.js";
import { GuardtrailRpc } from "./rpc.js";

const TAG = (m: string) => console.log(`[opencode-guardtrail] ${m}`);

/** The plan-mode contract, pushed as a system part on every model request in
 * a readonly mode: the plan is a dialogue to shape the specs and plan the
 * tasks, the mutations are denied, the communication (the mesh) stays open. */
const PLAN_MODE_CONTRACT =
  "guardtrail (plan-mode contract): you are in a READ-ONLY mode - the plan is a dialogue " +
  "to shape the specs and plan the tasks. Do not execute mutations: file edits, git, " +
  "releases, installs and service control are all denied here. When something must run, " +
  "write the exact command into the plan as a build step and let the build agent (or the " +
  "operator) execute it. Gathering information stays open: ask through the mesh " +
  "(mesh_ask, direct messages) whenever a spec detail is missing.";

export const GuardtrailV2 = Plugin.define({
  id: "@log0u7/opencode-guardtrail",
  async setup(ctx: Plugin.Context) {
    const o = parseOptions(ctx.options);
    const dataDir = o.dataDir ?? defaultDataDir();
    const opts = {
      dataDir,
      env: o.env ?? {},
      promoteAt: o.promoteAt ?? 2,
    };
    mkdirSync(dataDir, { recursive: true });
    let db: StoreDb | null = null;
    const getDb = (): StoreDb => {
      db ??= openStore(join(dataDir, "guardtrail.db"));
      return db;
    };
    const packs = o.packs ?? [
      "opencode-ops",
      "release-freeze",
      "tty-hang",
      "agent-spawn",
      "destructive",
    ];
    const rulesFile =
      o.rulesFile ??
      join(
        process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? "", ".config"),
        "opencode",
        "guardtrail.rules.json",
      );
    const ruleset: Ruleset = createRuleset({
      packs,
      rulesFile,
      inline: o.rules ?? [],
      packDir: join(dirname(fileURLToPath(import.meta.url)), "..", "rules"),
      onInvalid: (m) => pluginWarn(dataDir, `rules file invalid: ${m}`),
    });
    const promote = (p: ReturnType<typeof record>) => {
      if (!p) return;
      appendPromotion(dataDir, p);
      pluginWarn(dataDir, `promotion ${p.id}: ${p.signature} x${p.count}`);
    };

    // ---- L1: environment hardening -----------------------------------------
    const shell = await ctx.shell.hook("create.before", (input) => {
      hardenEnv(input.env, opts.env);
    });

    // ---- L2: user rules via the permission engine ---------------------------
    // Only ever TIGHTENS: a configured deny stays deny, an ask never drops to
    // allow, a guardtrail deny beats an ask. Weaker decisions return untouched.
    const perm = await ctx.permission.hook("evaluate", (event) => {
      // The agent-mode enforcement (0.2.0): a plan/review agent is READ-ONLY.
      // Mutating tool actions are denied with the switch instruction - only
      // ever tightens (an already-deny/ask event keeps its decision).
      const agent = String(event.agent ?? "");
      if (READONLY_AGENT_MODES.has(agent) && STRENGTH[event.effect] < STRENGTH.deny) {
        if (MUTATING_TOOL_ACTIONS.has(event.action)) {
          event.effect = "deny";
          event.message = agentModeMessage(agent);
          return;
        }
        // The shell keeps its reads and the mesh keeps its questions; only the
        // mutating commands are denied, with the reformulation instruction.
        if (event.action === "shell" && isReadonlyShellWrite(event.resources[0] ?? "")) {
          event.effect = "deny";
          event.message = agentShellWriteMessage(agent);
          return;
        }
      }
      const rule = decide(event.action, event.resources, ruleset.current(), isFrozen(dataDir));
      if (rule === null || STRENGTH[rule.effect] <= STRENGTH[event.effect]) return;
      event.effect = rule.effect;
      event.message = ruleMessage(rule);
      if (rule.effect === "deny") {
        const first = event.resources[0] ?? "";
        promote(
          record(
            getDb(),
            {
              signature: `${event.action}|${head(first)}|denied:${rule.id}`,
              sessionID: event.sessionID,
              agent: String(event.agent ?? ""),
              ts: Date.now(),
              sample: event.resources.join(" && "),
            },
            opts.promoteAt ?? 2,
          ),
        );
      }
    });

    // ---- The plan-mode contract (the preamble) ------------------------------
    // The plan is a dialogue to shape the specs and plan the tasks: the
    // contract rides every model request in a readonly mode (compaction-proof,
    // costs tokens by design) so the deny after the fact never arrives on an
    // unannounced rule.
    await ctx.session.hook("context", (input) => {
      if (!READONLY_AGENT_MODES.has(String(input.agent ?? ""))) return;
      input.system.push({ type: "text", text: PLAN_MODE_CONTRACT });
    });

    // ---- Detection: non-rule failures worth promoting ----------------------
    // The detach hint (0.1.x): the FIRST time a foreground task overruns
    // longTaskMs (OpenCode moved it to background), guide the agent to
    // nohup/tmux/background: true BEFORE the recurrence turns into a
    // promotion. Zero tokens: plugin.log only. The 2nd occurrence of the
    // same signature = the promotion (the single-flight record below).
    const longTaskMs = o.longTaskMs ?? 300_000;
    const detachHinted = new Set<string>();
    const after = await ctx.tool.hook("execute.after", (i) => {
      if (i.tool !== "shell") return;
      const input = i.input as { command?: unknown; background?: unknown };
      const command = typeof input.command === "string" ? input.command : "";
      let cls: string | null = null;
      if (i.status === "error") {
        cls = RULE_MESSAGE_RE.test(i.error.message) ? null : "error";
      } else if (input.background !== true && i.result.metadata?.status === "running") {
        cls = "backgrounded";
        const sig = `shell|${head(command)}`;
        if (!detachHinted.has(sig)) {
          detachHinted.add(sig);
          pluginWarn(
            dataDir,
            `long foreground task (>${Math.round(longTaskMs / 60_000)} min): detach it - nohup <cmd> &, tmux new-session -d, or background: true - a recurrence here gets promoted`,
          );
        }
      }
      if (cls === null) return;
      promote(
        record(
          getDb(),
          {
            signature: `shell|${head(command)}|${cls}`,
            sessionID: i.sessionID,
            agent: String(i.agent ?? ""),
            ts: Date.now(),
            sample: command,
          },
          opts.promoteAt,
        ),
      );
    });

    // ---- Tools --------------------------------------------------------------
    const added: Array<{ name: string }> = [];
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "guardtrail_status",
        description:
          "guardtrail state: freeze flag, active rules and sources, open/closed promotions",
        input: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const status = ruleset.status();
          const frozen = isFrozen(dataDir);
          const enforced = readEnforced(opts.dataDir);
          const open = listPromotions(getDb()).filter((p) => !enforced.has(p.id));
          const lines = [
            `frozen: ${frozen ? "yes" : "no"}`,
            `rules: ${status.rules} from ${status.sources.join(", ")}${
              status.error ? ` [rules file invalid: ${status.error}]` : ""
            }`,
            `open promotions (${open.length}): ${
              open
                .map((p) => `${p.id} ${p.signature} x${p.live} - ${p.sample.slice(0, 80)}`)
                .join("; ") || "none"
            }`,
            `closed: ${enforced.size}`,
          ];
          return { content: lines.join("\n") };
        },
      });
      added.push({ name: "guardtrail_status" });
      editor.add({
        name: "guardtrail_check",
        description:
          "Dry run: which guardtrail rule would fire for this command. OpenCode's real parser may split the command differently - this is an explain, not a security control.",
        input: {
          type: "object",
          properties: { command: { type: "string", description: "The command to check" } },
          required: ["command"],
          additionalProperties: false,
        },
        async execute(args) {
          const a = args as { command?: unknown };
          const command = typeof a.command === "string" ? a.command : "";
          const rule: Rule | null = decide(
            "shell",
            [command],
            ruleset.current(),
            isFrozen(opts.dataDir),
          );
          const display = head(command);
          return {
            content: rule
              ? `${display} -> ${rule.effect} by ${rule.id} (${rule.source}): ${rule.reason}`
              : `${display} -> no rule fires`,
          };
        },
      });
      added.push({ name: "guardtrail_check" });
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
        const enforced = readEnforced(opts.dataDir);
        const open = listPromotions(getDb()).filter((p) => !enforced.has(p.id));
        return {
          frozen: isFrozen(opts.dataDir),
          rules: status.rules,
          rulesError: status.error,
          open: open.map((p) => ({ id: p.id, signature: p.signature, count: p.live })),
          closed: enforced.size,
        };
      },
      setFreeze: async (raw: unknown) => {
        const input = raw as { on: boolean };
        setFrozen(opts.dataDir, input.on);
        return { frozen: isFrozen(opts.dataDir) };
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
        const input = raw as { command: string };
        const rule: Rule | null = decide(
          "shell",
          [input.command],
          ruleset.current(),
          isFrozen(opts.dataDir),
        );
        const display = head(input.command);
        return {
          text: rule
            ? `${display} -> ${rule.effect} by ${rule.id} (${rule.source}): ${rule.reason}`
            : `${display} -> no rule fires`,
        };
      },
      getSidebar: async () => ({ collapsed: (await sidebarPersist.load<boolean>()) === true }),
      setSidebar: async (raw: unknown) => {
        const input = raw as { collapsed: boolean };
        await sidebarPersist.save(input.collapsed);
        return { ok: true };
      },
    });

    TAG(`active: ${ruleset.status().rules} rules`);

    return async () => {
      await shell.dispose();
      await perm.dispose();
      await after.dispose();
      await rpc.dispose();
      db?.close();
      db = null;
      TAG("disposed");
    };
  },
});
