/** The relance-doublon guard: the same (recipient, subject) sent twice within
 * the window is the duplicate follow-up the "state before relay" rule exists
 * for (5 incidents before this guard). The state is in memory, per session -
 * a restart clears it and the window is short, so no persistence. */

/** The dedupe window: a deliberate relance (deadline passed, new info) waits
 * it out or changes the subject. */
export const RELANCE_WINDOW_MS = 15 * 60_000;

/** One entry per distinct key: the FIRST send's timestamp - a blocked retry
 * never extends the window. */
export type RelanceState = Map<string, number>;

/** The dedupe key: the recipient and the subject (or the ask body), trimmed,
 * whitespace-collapsed, case-folded. */
export const relanceKey = (to: string, subject: string): string =>
  `${to.trim().toLowerCase()}|${subject.trim().replace(/\s+/g, " ").toLowerCase()}`;

/** Records a send and prunes the entries older than the window. */
export function recordRelance(state: RelanceState, key: string, now: number): void {
  state.set(key, now);
  for (const [k, ts] of state) if (now - ts > RELANCE_WINDOW_MS) state.delete(k);
}

/** The first send's timestamp when the same key fired within the window, else
 * null. */
export function relanceHit(state: RelanceState, key: string, now: number): number | null {
  const ts = state.get(key);
  return ts !== undefined && now - ts <= RELANCE_WINDOW_MS ? ts : null;
}
