import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { projectOf } from "../project.mjs";
import { git, scratch } from "./support.mjs";

test("resolves git worktrees to the main checkout directory and keeps non-git paths as-is", () => {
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

test("resolves every directory of a submodule to the submodule's own checkout", () => {
  const [library, app] = [join(scratch(), "library"), join(scratch(), "app")];
  for (const repo of [library, app]) {
    mkdirSync(repo);
    git(repo, "init", "--quiet");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "start");
  }
  git(app, "-c", "protocol.file.allow=always", "submodule", "add", "--quiet", library, "vendor/library");
  mkdirSync(join(app, "vendor", "library", "src"));

  assert.equal(projectOf(join(app, "vendor", "library", "src")), projectOf(join(app, "vendor", "library")));
  assert.match(projectOf(join(app, "vendor", "library")), /\/app\/vendor\/library$/);
});
