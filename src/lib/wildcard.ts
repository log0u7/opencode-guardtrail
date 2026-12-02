// Same semantics as OpenCode core/src/util/wildcard.ts (upstream: `*` any,
// `?` one char, a trailing " *" also matches the bare command, backslashes
// normalized to "/", case-sensitive). Credited to the OpenCode project.

/** Compiles a glob ONCE (rules are compiled at load, not per evaluation). */
export function compileGlob(pattern: string): RegExp {
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = `${escaped.slice(0, -3)}( .*)?`;
  return new RegExp(`^${escaped}$`, "s");
}

export function match(input: string, pattern: string): boolean {
  return compileGlob(pattern).test(input.replaceAll("\\", "/"));
}
