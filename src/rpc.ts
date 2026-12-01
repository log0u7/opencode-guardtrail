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

export function formatGuardtrailSidebarExpanded(
  s: GuardtrailSnapshot,
  opts?: { icons?: boolean },
): SidebarSegment[][] {
  const icons = opts?.icons !== false;
  const freezeMark: SidebarSegment = icons
    ? { text: "  ⊘  ", tone: s.frozen ? "alert" : "qualifier" }
    : { text: "  freeze ", tone: "value" };
  const rulesMark: SidebarSegment = icons
    ? { text: "  ⛨  ", tone: "qualifier" }
    : { text: "  rules ", tone: "value" };
  const promoMark: SidebarSegment = icons
    ? { text: "  ⟳  ", tone: s.open.length > 0 ? "alert" : "qualifier" }
    : { text: "  promos ", tone: "value" };
  const lines: SidebarSegment[][] = [[{ text: "▼ Guardtrail", tone: "entity" }]];
  lines.push([
    { ...freezeMark },
    {
      text: s.frozen ? (icons ? "freeze on" : "on") : icons ? "freeze off" : "off",
      tone: s.frozen ? "alert" : "value",
    },
  ]);
  lines.push([
    { ...rulesMark },
    { text: icons ? `${s.rules} rules` : `${s.rules}`, tone: "value" },
  ]);
  if (s.rulesError !== null) {
    lines.push([
      { text: icons ? "  ⚠  " : "  !  ", tone: "alert" },
      { text: "rules file invalid", tone: "alert" },
    ]);
  }
  lines.push([
    { ...promoMark },
    {
      text: icons ? `${s.open.length} open` : `${s.open.length}`,
      tone: s.open.length > 0 ? "alert" : "qualifier",
    },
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
      { text: icons ? "  ✔  " : "  closed ", tone: "qualifier" },
      { text: icons ? `${s.closed} closed` : `${s.closed}`, tone: "qualifier" },
    ]);
  }
  return lines;
}

export function formatGuardtrailSidebarCollapsed(
  s: GuardtrailSnapshot,
  opts?: { icons?: boolean },
): SidebarSegment[] {
  // The unified panel grammar (2026-11-25, shared with mesh/memory):
  // `▶ <Entity> ·<n> <Label>[s]` — the space rides before the dot, the count
  // glued to it, capitalized plural labels. The freeze rides bare (the glyph,
  // no dot, the same one the expanded panel shows; the word is the no-icons
  // fallback) and the signals appear only when they signal.
  const icons = opts?.icons !== false;
  const line: SidebarSegment[] = [{ text: "▶ Guardtrail", tone: "entity" }];
  if (s.frozen) {
    line.push({ text: icons ? " ⊘" : " Frozen", tone: "alert" });
  }
  line.push(
    { text: " ·", tone: "value" },
    { text: `${s.rules}`, tone: "qualifier" },
    { text: ` ${s.rules === 1 ? "Rule" : "Rules"}`, tone: "value" },
  );
  if (s.open.length > 0) {
    line.push(
      { text: " ·", tone: "value" },
      { text: `${s.open.length}`, tone: "qualifier" },
      { text: ` ${s.open.length === 1 ? "Open" : "Opens"}`, tone: "value" },
    );
  }
  return line;
}
