/** The delegation nudge: the subagent tool description carries the
 * investigate/surgical-edit guidance (the model reads the description on every
 * call - the plugin.log hint died of exactly this: nobody reads a log). The
 * recurrence side: an inline scan (rg/grep/find run by the agent itself) is
 * recorded, the second same-head occurrence = a promotion candidate for the
 * review. The pattern = the workflow-guard description enrichment (the marker
 * = the idempotence key) + the family promotion flow. */

export const DELEGATION_MARKER = "guardtrail delegation guidance";

export const DELEGATION_SUFFIX =
  "\n\nguardtrail delegation guidance: prefer delegating over doing it inline. " +
  "Code location questions (where is X defined, what calls Y, the uses of Z) " +
  "go to a read-only investigator subagent instead of an inline grep or read. " +
  "A surgical edit with a known scope (one or two files) goes to a builder " +
  "subagent. Verify a subagent finding before acting on it: open the cited " +
  "path and confirm the issue is real.";

/** Append the delegation suffix unless the description already carries the
 * marker. Returns undefined when the suffix is already present, so the caller
 * can tell "nothing to do" from "wrote an empty string". */
export function appendDelegationSuffix(description: string | undefined): string | undefined {
  if (typeof description !== "string") return undefined;
  if (description.includes(DELEGATION_MARKER)) return undefined;
  return description + DELEGATION_SUFFIX;
}

/** The inline scan heads: the search tools an agent runs itself instead of
 * delegating the location question. */
export const INLINE_SCAN_HEADS = ["rg", "grep", "find", "ag", "ack"] as const;

export function isInlineScan(command: string): boolean {
  const head = command.trim().split(/\s+/)[0] ?? "";
  return (INLINE_SCAN_HEADS as readonly string[]).includes(head);
}
