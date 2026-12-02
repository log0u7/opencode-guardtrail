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
        // New code carries its own tests: the bar never moves down.
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 85,
      },
    },
  },
});
