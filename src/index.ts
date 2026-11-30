/**
 * @log0u7/opencode-guardtrail - guardrails for OpenCode agents.
 *
 * The v2 plugin only (the 2.x hosts): L1 hardens the shell environment so
 * interactive hangs are impossible; L2 evaluates user-editable rules through
 * OpenCode's own permission engine (deny with a readable reason, or ask the
 * operator); recurrence detection promotes repeated failures into candidates
 * for real repo-level controls (lint rules, types, tests, CI checks).
 *
 * opencode-memory and opencode-mesh will extend guardtrail through a
 * filesystem contract only - no cross-plugin import.
 */
export { GuardtrailV2 as default } from "./plugin-v2.js";
