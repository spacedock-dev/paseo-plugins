// Types for run.mjs, for the unit tests.
export const DEMO_PUBLISHED: string;
export function evalEnv(
  source: Record<string, string | undefined>,
  paths: { home: string; xdg: string; stubDir: string },
): Record<string, string>;
