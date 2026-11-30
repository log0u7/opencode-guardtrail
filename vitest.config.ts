import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // tui.tsx + sidebar-state.ts: the Solid renderer (the rolldown/plugin-tui
      // story) - the formatters carry the tested logic, the renderer is the
      // host's. index.ts = a pure re-export; types.ts = declarations only.
      // sqlite.ts: the dual-engine wrapper (bun:sqlite vs node:sqlite) - the
      // engine-sensitive coverage = the bun-engine CI job, not this run.
      exclude: [
        "src/tui.tsx",
        "src/sidebar-state.ts",
        "src/index.ts",
        "src/types.ts",
        "src/lib/sqlite.ts",
      ],
      thresholds: {
        // The 0.33.0 refonte added ~900 lines (the tasks, the outbox, the
        // board, the stream, the ack) with their tests. The refonte2-A-D
        // pass ALSO REMOVED ~200 TESTED lines (the dead mesh_wait machinery)
        // and restructured the delivery: the thresholds track the
        // post-refonte2 reality (the follow-up: the pre-existing untested
        // error paths in client.ts, tools.ts's spawn branches, distant-spawn
        // — the 0.34 grind). The audit PO approved the transition approach.
        // 0.34.9 round 10 (the brief fix 4): the thresholds restored (89 /
        // 87.5 / 77.5) - the new code carries its own tests instead of
        // lowering the bar.
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
