import { createHash } from "node:crypto";
import { openSqlite } from "./sqlite.js";
import type { SqliteConn } from "./sqlite.js";

export type Promotion = {
  id: string;
  signature: string;
  created_at: number;
  count: number;
  sample: string;
};

export type StoreDb = SqliteConn & { close(): void };

export function openStore(path: string): StoreDb {
  const db = openSqlite(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS occurrences (
      signature TEXT NOT NULL, session_id TEXT, agent TEXT,
      ts INTEGER NOT NULL, sample TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS occ_sig_ts ON occurrences(signature, ts);
    CREATE TABLE IF NOT EXISTS promotions (
      id TEXT PRIMARY KEY, signature TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL, count INTEGER NOT NULL, sample TEXT NOT NULL);
  `);
  // Retention: an occurrence older than RETENTION_MS no longer counts toward a
  // recurrence (a failure a month apart is not a loop); promoted signatures
  // keep their rows (their live count stays meaningful).
  db.run(
    "DELETE FROM occurrences WHERE ts < ? AND signature NOT IN (SELECT signature FROM promotions)",
    [Date.now() - RETENTION_MS],
  );
  return db as StoreDb;
}

export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const promotionId = (sig: string) =>
  `gt-${createHash("sha256").update(sig).digest("hex").slice(0, 12)}`;

export function record(
  db: StoreDb,
  o: { signature: string; sessionID: string; agent: string; ts: number; sample: string },
  promoteAt: number,
): Promotion | null {
  const sample = o.sample.slice(0, 500);
  db.run("INSERT INTO occurrences VALUES (?,?,?,?,?)", [
    o.signature,
    o.sessionID,
    o.agent,
    o.ts,
    sample,
  ]);
  const { n } = db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM occurrences WHERE signature = ? AND ts >= ?",
    [o.signature, o.ts - RETENTION_MS],
  ) ?? { n: 0 };
  if (n < promoteAt) return null;
  const id = promotionId(o.signature);
  const r = db.run("INSERT OR IGNORE INTO promotions VALUES (?,?,?,?,?)", [
    id,
    o.signature,
    o.ts,
    n,
    sample,
  ]);
  return r.changes > 0 ? { id, signature: o.signature, created_at: o.ts, count: n, sample } : null;
}

export function listPromotions(db: StoreDb): Array<Promotion & { live: number }> {
  // One statement (the TUI polls it): the live count rides a correlated
  // subquery on the occ_sig_ts index instead of N+1 queries.
  return db.all<Promotion & { live: number }>(
    `SELECT p.id, p.signature, p.created_at, p.count, p.sample,
            (SELECT COUNT(*) FROM occurrences o WHERE o.signature = p.signature) AS live
       FROM promotions p ORDER BY p.created_at DESC`,
  );
}
