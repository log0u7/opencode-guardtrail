/** argv0 + first non-flag argument of the first command, leading VAR=value
 * tokens skipped: "git tag", "npm publish". Coarse on purpose: only used to
 * group recurrences. NOT a security control. */
export function head(command: string): string {
  const t = (command.split(/&&|\|\||;|\||\n/)[0] ?? "")
    .trim()
    .split(/\s+/)
    .filter((x) => x.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x));
  const sub = t.slice(1).find((a) => !a.startsWith("-"));
  return sub === undefined ? (t[0] ?? "") : `${t[0]} ${sub}`;
}
