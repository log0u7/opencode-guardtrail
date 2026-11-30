/** @jsxImportSource @opentui/solid */

import { Plugin } from "@opencode/plugin/tui";
import type { JSX } from "@opentui/solid";
import { For, createSignal } from "solid-js";

type Context = Plugin.Context;
type Theme = Context["theme"];

import {
  GuardtrailRpc,
  formatGuardtrailSidebarCollapsed,
  formatGuardtrailSidebarExpanded,
  type GuardtrailSnapshot,
  type SidebarSegment,
  type SidebarTone,
} from "./rpc.js";
import { createSidebarState, type SidebarRpc } from "./sidebar-state.js";

const REFRESH_MS = 15_000;

/** One tone-colored segment row per line (the dialog twin of the sidebar). */
function segmentDialog(theme: Theme, lines: SidebarSegment[][]): JSX.Element {
  return (
    <box gap={0} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <For each={lines}>
        {(line) => (
          <box flexDirection="row" gap={0}>
            <For each={line}>
              {(seg) => (
                <text fg={toneFg(theme, seg.tone)} wrapMode="none">
                  {seg.tone === "entity" ? <b>{seg.text}</b> : seg.text}
                </text>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  );
}

function toneFg(theme: Theme, tone: SidebarTone): string {
  const palette = theme as {
    warning?: { base?: string };
    error?: { base?: string };
    text: { base: string };
  };
  if (tone === "alert") return palette.warning?.base ?? palette.error?.base ?? palette.text.base;
  if (tone === "entity")
    return (palette as { entity?: { base?: string } }).entity?.base ?? palette.text.base;
  return palette.text.base;
}

/** A small focused dialog: one bold section title, then segment lines. */
function sectionDialog(theme: Theme, title: string, lines: SidebarSegment[][]): JSX.Element {
  return segmentDialog(theme, [[{ text: title, tone: "entity" }], ...lines]);
}

export default Plugin.define({
  id: "@log0u7/opencode-guardtrail.tui",
  setup(context: Context) {
    const theme = context.theme;
<<<<<<< HEAD
=======
    const icons = context.options?.icons !== false;

>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
    const guardtrailRpc = context.client.rpc(GuardtrailRpc) as unknown as SidebarRpc;
    const [store, mutate] = createSidebarState(context.storage, guardtrailRpc);
    const [snapshot, setSnapshot] = createSignal<GuardtrailSnapshot | null>(null);

    const guardtrail = context.client.rpc(GuardtrailRpc);
    const snapBySession = new Map<string, GuardtrailSnapshot>();
    let currentSession: string | null = null;
    const refresh = async (sid: string | null) => {
      if (sid === null) return;
      try {
        const snap = (await guardtrail.snapshot({})) as GuardtrailSnapshot;
        snapBySession.set(sid, snap);
        if (currentSession === sid) setSnapshot(snap);
      } catch {
        if (currentSession === sid) setSnapshot(null);
      }
    };
    const timer = setInterval(() => void refresh(currentSession), REFRESH_MS);

    const toggleCollapsed = () => {
      void mutate((draft) => {
        draft.collapsed = !draft.collapsed;
      });
    };

    const unregister = context.ui.slot({
      append: "sidebar.content",
      render: (input) => {
        if (input.sessionID !== currentSession) {
          currentSession = input.sessionID;
          void refresh(currentSession);
        }
        const snap = snapshot();
        if (!snap) {
          return (
            <box flexDirection="row">
              <text fg={theme.text.base} wrapMode="none" onMouseDown={() => toggleCollapsed()}>
                <b>{store.collapsed ? "▶ guardtrail" : "▼ guardtrail"}</b>
              </text>
            </box>
          );
        }
        if (store.collapsed) {
          return (
            <box flexDirection="row">
              {segmentRow(theme, formatGuardtrailSidebarCollapsed(snap), toggleCollapsed)}
            </box>
          );
        }
<<<<<<< HEAD
        return sidebarBody(theme, formatGuardtrailSidebarExpanded(snap), toggleCollapsed);
=======
        return sidebarBody(
          theme,
          formatGuardtrailSidebarExpanded(snap, { icons }),
          toggleCollapsed,
        );
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
      },
    });

    const toast = (
      message: string,
      variant?: Parameters<typeof context.ui.toast.show>[0]["variant"],
    ) => {
      context.ui.toast.show({
        title: "guardtrail",
        message,
        ...(variant !== undefined ? { variant } : {}),
      });
    };
    const show = (body: () => JSX.Element) => {
<<<<<<< HEAD
      context.ui.dialog.show(body);
=======
      context.ui.dialog.show(body());
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
    };

    const GT_USAGE =
      "usage: /guardtrail [status|promotions|rules|check <command>|freeze on|freeze off|toggle]";
    const handleCommand = async (args: string) => {
      const theme = context.theme;
      const sub = (args.trim().split(/\s+/)[0] ?? "").toLowerCase();
      const rest = args.trim().slice(sub.length).trim();
      if (sub === "" || sub === "status") {
        const snap = (await guardtrail.snapshot({})) as GuardtrailSnapshot;
<<<<<<< HEAD
        const lines = formatGuardtrailSidebarExpanded(snap);
=======
        const lines = formatGuardtrailSidebarExpanded(snap, { icons: false });
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
        show(() => sectionDialog(theme, "guardtrail", lines));
        return;
      }
      if (sub === "promotions") {
        const snap = (await guardtrail.snapshot({})) as GuardtrailSnapshot;
        const lines: SidebarSegment[][] = snap.open.map((p) => [
          { text: `${p.id}`, tone: "entity" as SidebarTone },
          { text: `  ${p.signature} x${p.count}`, tone: "value" as SidebarTone },
        ]);
        show(() => sectionDialog(theme, `guardtrail · ${snap.open.length} open promotions`, lines));
        return;
      }
      if (sub === "rules") {
        const rules = (await guardtrail.rules({})) as Array<{
          id: string;
          effect: string;
          when: string;
          resource: string;
          source: string;
        }>;
        const lines: SidebarSegment[][] = rules.map((r) => [
          { text: `${r.id}`, tone: "entity" as SidebarTone },
          {
            text: `  ${r.effect} ${r.when} ${r.resource} (${r.source})`,
            tone: "value" as SidebarTone,
          },
        ]);
        show(() => sectionDialog(theme, `guardtrail · ${rules.length} rules`, lines));
        return;
      }
      if (sub === "check") {
        if (rest.length === 0) {
          toast("usage: /guardtrail check <command>", "warning");
          return;
        }
        const result = (await guardtrail.check({ command: rest })) as { text: string };
        toast(result.text);
        return;
      }
      if (sub === "freeze") {
        const on = rest.toLowerCase() === "on";
        if (rest !== "on" && rest !== "off") {
          toast("usage: /guardtrail freeze on|off", "warning");
          return;
        }
        const result = (await guardtrail.setFreeze({ on })) as { frozen: boolean };
        toast(`freeze ${result.frozen ? "on" : "off"}`);
        void refresh(currentSession);
        return;
      }
      if (sub === "toggle") {
        toggleCollapsed();
        return;
      }
      toast(GT_USAGE, "warning");
    };

    context.keymap.layer(() => ({
      commands: [
        {
          id: "guardtrail.status",
          title: "Guardtrail",
          description:
            "guardtrail /guardtrail shows the status. Subcommands: promotions, rules, check <command>, freeze on|off, toggle",
          slash: { name: "guardtrail", arguments: true },
          palette: true,
<<<<<<< HEAD
          run: async (input?: string) => {
            await handleCommand(input ?? "");
          },
=======
          execute: (args: string) => void handleCommand(args ?? ""),
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
        },
        {
          id: "guardtrail.toggleSidebar",
          title: "Toggle guardtrail sidebar",
          description: "Collapse or expand the guardtrail sidebar",
<<<<<<< HEAD
          run: async () => {
            toggleCollapsed();
          },
=======
          execute: () => toggleCollapsed(),
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
        },
      ],
    }));

    return () => {
      unregister();
      clearInterval(timer);
    };
  },
});

// The pure row renderers live above; kept here for symmetry with the mesh TUI.
function segmentRow(theme: Theme, line: SidebarSegment[], onMouseDown?: () => void): JSX.Element {
  return (
    <box
      flexDirection="row"
      gap={0}
      {...(onMouseDown !== undefined ? { onMouseDown: () => onMouseDown() } : {})}
    >
      <For each={line}>
        {(seg) => (
          <text fg={toneFg(theme, seg.tone)} wrapMode="none">
            {seg.tone === "entity" ? <b>{seg.text}</b> : seg.text}
          </text>
        )}
      </For>
    </box>
  );
}

function sidebarBody(
  theme: Theme,
  lines: SidebarSegment[][],
  onMouseDown?: () => void,
): JSX.Element {
  return (
    <box gap={0} {...(onMouseDown !== undefined ? { onMouseDown: () => onMouseDown() } : {})}>
      <For each={lines}>{(line) => segmentRow(theme, line)}</For>
    </box>
  );
}
