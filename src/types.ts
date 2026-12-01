import type { RuleInput } from "./lib/rules.js";

/** The plugin options (the config `options` object), all keys optional. */
export type GuardtrailOptions = {
  dataDir?: string;
  env?: Record<string, string | null>;
  packs?: string[];
  rulesFile?: string;
  rules?: RuleInput[];
  promoteAt?: number;
  /** A foreground task running longer than this gets a detach hint
   * (nohup/tmux/background: true) instead of a silent timeout move. */
  longTaskMs?: number;
  icons?: boolean;
};
