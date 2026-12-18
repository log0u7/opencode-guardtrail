/** The degeneration guard: the repetition-loop check on the assistant text and
 * the bounded remediation (interrupt -> compact -> prompt). The detection
 * rides the durable `session.text.ended` event (the host assembles the text,
 * no stream parsing); the remediation borrows the workflow-guard continuation
 * guards (the inFlight lock, the per-session cap). */

export const REPETITION_MIN_WORD = 2;
/** The threshold: >= this many consecutive repeats of one word = a loop. */
export const REPETITION_MAX_RUN = 6;
/** The punctuation-run threshold: >= this many identical non-word chars in a
 * row = a loop. A markdown hr (3-10 dashes) stays under it. */
export const PUNCTUATION_RUN_MAX = 15;
/** The identical-line threshold: >= this many identical non-blank lines in a
 * row = a loop (the separator-line class). */
export const LINE_REPEAT_MAX = 3;
export const MAX_REMEDIATIONS = 2;

export const REMEDIATION_PROMPT =
  "guardtrail remediation: your context was compacted after a degeneration " +
  "loop (the model repeated one word). Re-orient and continue the task.";

const FENCE = /```[\s\S]*?(?:```|$)/g;

/** True when the text repeats one word to the threshold outside code fences. */
export function isDegeneration(text: string): boolean {
  const prose = text.replace(FENCE, " ");
  const wordRun = new RegExp(
    `(^|[^\\p{L}\\p{N}])(\\p{L}{${REPETITION_MIN_WORD},})` +
      `(?:[^\\p{L}\\p{N}]+\\2){${REPETITION_MAX_RUN - 1},}(?![\\p{L}\\p{N}])`,
    "diu",
  );
  if (wordRun.test(prose)) return true;
  // The punctuation run: one non-word char (dash, equals, asterisk...) >= the
  // threshold in a row - the "--------" / "============" class the word check
  // cannot see.
  const punctRun = new RegExp(`(^|\\s)([^\\p{L}\\p{N}\\s])\\2{${PUNCTUATION_RUN_MAX - 1},}`, "du");
  if (punctRun.test(prose)) return true;
  // The identical-line loop: the same non-blank line >= the threshold in a
  // row - the separator-line class ("--------\\n--------\\n...").
  const lines = prose.split("\n").map((l) => l.trim());
  let run = 1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] !== "" && lines[i] === lines[i - 1]) {
      run++;
      if (run >= LINE_REPEAT_MAX) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

export interface DegenerationSessionApi {
  interrupt(input: { sessionID: string; resume: boolean }): Promise<unknown>;
  compact(input: { sessionID: string }): Promise<unknown>;
  prompt(input: { sessionID: string; text: string }): Promise<unknown>;
}

export interface DegenerationGuard {
  /** Checks the text and remediates the session when it loops. Returns true
   * when a remediation ran. */
  handle(text: string, sessionID: string): Promise<boolean>;
}

export function createDegenerationGuard(
  session: DegenerationSessionApi,
  onDetected?: (sample: string) => void,
): DegenerationGuard {
  const inFlight = new Set<string>();
  const counts = new Map<string, number>();
  return {
    async handle(text: string, sessionID: string): Promise<boolean> {
      if (!isDegeneration(text)) return false;
      if (inFlight.has(sessionID)) return false;
      if ((counts.get(sessionID) ?? 0) >= MAX_REMEDIATIONS) return false;
      const sample = text.slice(0, 120);
      onDetected?.(sample);
      inFlight.add(sessionID);
      try {
        await session.interrupt({ sessionID, resume: false });
        await session.compact({ sessionID });
        await session.prompt({ sessionID, text: REMEDIATION_PROMPT });
        counts.set(sessionID, (counts.get(sessionID) ?? 0) + 1);
        return true;
      } catch {
        // The remediation must never break the host: a failed sequence is
        // logged by the caller, the count does not move (a retry stays
        // possible), the detection stays reported.
        return false;
      } finally {
        inFlight.delete(sessionID);
      }
    },
  };
}
