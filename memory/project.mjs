import { execFileSync } from "node:child_process";
import { basename, dirname } from "node:path";

/**
 * The main checkout that `cwd` belongs to, so every worktree of a repository is one project.
 * Outside a repository a directory is its own project.
 */
export function projectOf(cwd) {
  const gitDir = commonGitDir(cwd);
  return gitDir && basename(gitDir) === ".git" ? dirname(gitDir) : cwd;
}

function commonGitDir(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}
