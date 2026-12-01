import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Promotion } from "./store.js";

/** The freeze marker: read on EVERY evaluation (one existsSync). */
export const isFrozen = (d: string) => existsSync(join(d, "freeze"));

/** TUI/RPC only. */
export function setFrozen(d: string, on: boolean): void {
  const file = join(d, "freeze");
  if (on) {
    writeFileSync(file, "", { flag: "w", mode: 0o600 });
    return;
  }
  if (existsSync(file)) renameSync(file, `${file}.off.${Date.now()}`);
}

/** One JSONL line per promotion (atomic append at the caller). */
export function appendPromotion(d: string, p: Promotion): void {
  writeFileSync(join(d, "promotions.jsonl"), `${JSON.stringify({ v: 1, ...p })}\n`, {
    flag: "a",
    mode: 0o600,
  });
}

/** The promotion ids already turned into real controls in the repos. */
export function readEnforced(d: string): Set<string> {
  const file = join(d, "enforced.jsonl");
  if (!existsSync(file)) return new Set();
  const out = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const row = JSON.parse(line) as { id?: string };
      if (typeof row.id === "string") out.add(row.id);
    } catch {
      // A torn line (a crash mid-write) is skipped, the rest of the file stays.
    }
  }
  return out;
}
