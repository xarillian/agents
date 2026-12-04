import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { projectOf } from "../project.mjs";
import { git, scratch } from "./support.mjs";

test("every worktree of a repository belongs to the project of its main checkout", () => {
  const repo = join(scratch(), "repo");
  mkdirSync(repo);
  git(repo, "init", "--quiet");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "start");
  const worktree = join(scratch(), "feature");
  git(repo, "worktree", "add", "--quiet", worktree);
  mkdirSync(join(worktree, "nested"));
  const outside = scratch();

  assert.equal(projectOf(join(worktree, "nested")), projectOf(repo));
  assert.match(projectOf(repo), /\/repo$/);
  assert.equal(projectOf(outside), outside);
});
