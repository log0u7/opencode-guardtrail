import { Rpc } from "@opencode/plugin/rpc";

// The TUI sidebar reads one compact snapshot per tick over RPC. The definition
// carries the wire schema; the pure formatters live tui-side.

export type GuardtrailSnapshot = {
  frozen: boolean;
  rules: number;
  rulesError: string | null;
  open: Array<{ id: string; signature: string; count: number }>;
  closed: number;
};

export const GuardtrailRpc = Rpc.define({
  id: "guardtrail",
  methods: {
    snapshot: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: {
          frozen: { type: "boolean" },
          rules: { type: "number" },
          rulesError: { type: ["string", "null"] },
          open: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                signature: { type: "string" },
                count: { type: "number" },
              },
              required: ["id", "signature", "count"],
            },
          },
          closed: { type: "number" },
        },
        required: ["frozen", "rules", "rulesError", "open", "closed"],
      },
    },
    setFreeze: {
      input: {
        type: "object",
        properties: { on: { type: "boolean" } },
        required: ["on"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { frozen: { type: "boolean" } },
        required: ["frozen"],
      },
    },
    rules: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            effect: { type: "string" },
            when: { type: "string" },
            resource: { type: "string" },
            source: { type: "string" },
          },
          required: ["id", "effect", "when", "resource", "source"],
        },
      },
    },
    check: {
      input: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
    // Sidebar collapse persistence (same names as the other log0u7 plugins).
    getSidebar: {
      input: { type: "object", additionalProperties: false },
      output: {
        type: "object",
        properties: { collapsed: { type: "boolean" } },
        required: ["collapsed"],
      },
    },
    setSidebar: {
      input: {
        type: "object",
        properties: { collapsed: { type: "boolean" } },
        required: ["collapsed"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
    },
  },
  events: {},
});

// ---- TUI sidebar formatters (pure, unit-tested) ---------------------------

export type SidebarTone = "entity" | "qualifier" | "value" | "alert";

export type SidebarSegment = { text: string; tone: SidebarTone };

<<<<<<< HEAD
export function formatGuardtrailSidebarExpanded(s: GuardtrailSnapshot): SidebarSegment[][] {
=======
export function formatGuardtrailSidebarExpanded(
  s: GuardtrailSnapshot,
  opts?: { icons?: boolean },
): SidebarSegment[][] {
>>>>>>> 57a38d2 (feat: guardtrail v0.1.0 - L1 env hardening, L2 rules (packs + user file + inline, hot reload, fail-safe), recurrence detection, TUI sidebar)
  const lines: SidebarSegment[][] = [[{ text: "▼ guardtrail", tone: "entity" }]];
  lines.push([
    { text: "  ", tone: "qualifier" },
    { text: s.frozen ? "freeze: on" : "freeze: off", tone: s.frozen ? "alert" : "value" },
  ]);
  lines.push([
    { text: "  ", tone: "qualifier" },
    { text: `rules: ${s.rules}`, tone: "value" },
  ]);
  if (s.rulesError !== null) {
    lines.push([
      { text: "  ⚠  ", tone: "alert" },
      { text: "rules file invalid", tone: "alert" },
    ]);
  }
  lines.push([
    { text: "  ", tone: "qualifier" },
    { text: `promotions: ${s.open.length} open`, tone: "value" },
  ]);
  for (const p of s.open.slice(0, 3)) {
    const headText = p.signature.split("|")[1] ?? p.signature;
    lines.push([
      { text: "    ", tone: "qualifier" },
      { text: `${p.id.slice(0, 14)} ${headText} x${p.count}`, tone: "qualifier" },
    ]);
  }
  if (s.closed > 0) {
    lines.push([
      { text: "  ", tone: "qualifier" },
      { text: `closed: ${s.closed}`, tone: "qualifier" },
    ]);
  }
  return lines;
}

export function formatGuardtrailSidebarCollapsed(s: GuardtrailSnapshot): SidebarSegment[] {
  return [
    { text: "▶ guardtrail", tone: "entity" },
    { text: ` · freeze ${s.frozen ? "on" : "off"}`, tone: "value" },
    { text: ` · ${s.open.length} open`, tone: "qualifier" },
  ];
}
