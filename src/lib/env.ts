export const DEFAULT_ENV: Readonly<Record<string, string>> = {
  GIT_EDITOR: "true",
  GIT_SEQUENCE_EDITOR: "true",
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
  PAGER: "cat",
  GH_PROMPT_DISABLED: "1",
  CI: "1",
  DEBIAN_FRONTEND: "noninteractive",
};

/** guardtrail wins over the inherited env; user options win over defaults;
 * a null option removes the default (the inherited value stays). */
export function hardenEnv(
  env: Record<string, string | undefined>,
  overrides: Record<string, string | null>,
): void {
  for (const [k, v] of Object.entries({ ...DEFAULT_ENV, ...overrides })) {
    if (v !== null) env[k] = v;
  }
}
