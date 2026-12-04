import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";

/** A submodule keeps its Git directory inside its parent's, so its own checkout is its project. */
export function projectOf(cwd) {
  const [gitDir, checkout] = gitDirAndCheckout(cwd);
  if (!gitDir) return cwd;
  return basename(gitDir) === ".git" ? dirname(gitDir) : checkout;
}

function gitDirAndCheckout(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim().split("\n");
  } catch {
    return [];
  }
}
