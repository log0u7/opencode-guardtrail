import { homedir } from "node:os";
import { join } from "node:path";
import type { GuardtrailOptions } from "./types.js";

/** The shipped packs loaded when options.packs is absent (all of them). */
export const DEFAULT_PACKS = [
  "opencode-ops",
  "release-freeze",
  "tty-hang",
  "agent-spawn",
  "destructive",
  "readonly-mode",
] as const;

/** The default data dir: XDG_DATA_HOME|~/.local/share + /opencode-guardtrail
 * (same layout as the other log0u7 plugins). */
export function defaultDataDir(): string {
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(dataHome, "opencode-guardtrail");
}

/** The default user rules file: XDG_CONFIG_HOME|~/.config + /opencode/guardtrail.rules.json. */
export function defaultRulesFile(): string {
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, "opencode", "guardtrail.rules.json");
}

/** Options = the plugin options object from the host config. Unknown keys are
 * ignored (the host passes its own extras), wrong types throw naming the
 * option - the load-time fail fast of the whole family. */
export function parseOptions(raw: unknown): GuardtrailOptions {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") {
    throw new Error("opencode-guardtrail: options must be an object");
  }
  const o = raw as Record<string, unknown>;
  const out: GuardtrailOptions = {};
  if (o.dataDir !== undefined) {
    if (typeof o.dataDir !== "string" || o.dataDir.length === 0) {
      throw new Error("opencode-guardtrail: options.dataDir must be a non-empty string");
    }
    out.dataDir = o.dataDir;
  }
  if (o.env !== undefined) {
    if (typeof o.env !== "object" || o.env === null) {
      throw new Error("opencode-guardtrail: options.env must be an object");
    }
    out.env = {};
    for (const [k, v] of Object.entries(o.env as Record<string, unknown>)) {
      if (v !== null && typeof v !== "string") {
        throw new Error(`opencode-guardtrail: options.env.${k} must be a string or null`);
      }
      out.env[k] = v as string | null;
    }
  }
  if (o.packs !== undefined) {
    if (!Array.isArray(o.packs) || !o.packs.every((x) => typeof x === "string")) {
      throw new Error("opencode-guardtrail: options.packs must be an array of strings");
    }
    out.packs = o.packs as string[];
  }
  if (o.rulesFile !== undefined) {
    if (typeof o.rulesFile !== "string" || o.rulesFile.length === 0) {
      throw new Error("opencode-guardtrail: options.rulesFile must be a non-empty string");
    }
    out.rulesFile = o.rulesFile;
  }
  if (o.rules !== undefined) {
    if (!Array.isArray(o.rules)) {
      throw new Error("opencode-guardtrail: options.rules must be an array");
    }
    out.rules = o.rules as NonNullable<GuardtrailOptions["rules"]>;
  }
  if (o.promoteAt !== undefined) {
    if (!Number.isInteger(o.promoteAt) || (o.promoteAt as number) < 2) {
      throw new Error("opencode-guardtrail: options.promoteAt must be an integer >= 2");
    }
    out.promoteAt = o.promoteAt as number;
  }
  if (o.icons !== undefined && typeof o.icons !== "boolean") {
    throw new Error("opencode-guardtrail: options.icons must be a boolean");
  }
  out.icons = (o.icons as boolean | undefined) ?? true;
  return out;
}
