import { homedir } from "node:os";
import { join } from "node:path";

/** The default data dir: XDG_DATA_HOME|~/.local/share + /opencode-guardtrail
 * (same layout as the other log0u7 plugins). */
export function defaultDataDir(): string {
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(dataHome, "opencode-guardtrail");
}
