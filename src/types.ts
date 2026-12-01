import type { RuleInput } from "./lib/rules.js";

/** The plugin options (the config `options` object), all keys optional. */
export type GuardtrailOptions = {
  dataDir?: string;
  env?: Record<string, string | null>;
  packs?: string[];
  rulesFile?: string;
  rules?: RuleInput[];
  promoteAt?: number;
  icons?: boolean;
};
