import { antigravity } from "./antigravity.mjs";
import { claude } from "./claude.mjs";
import { pi } from "./pi.mjs";

export const harnesses = { claude, pi, antigravity };

/** The session a command was run from, when its harness says which one that is. */
export function currentSession(env) {
  for (const harness of Object.values(harnesses)) {
    const session = harness.current(env);
    if (session) return { harness, ...session };
  }
  return null;
}
