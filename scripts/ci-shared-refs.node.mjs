// Node test runner only. Exercise CI selection with the real lockfile and synthetic Git replies.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sharedCommits } from "./ci-shared-refs.mjs";

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const pins = {
  rhizome: lock.packages["node_modules/@rhizome/core"].resolved
    .split("#")
    .at(-1),
  oosync: lock.packages["node_modules/oosync"].resolved.split("/").at(-1),
};
const pr = {
  GITHUB_EVENT_NAME: "pull_request",
  GITHUB_HEAD_REF: "tt-search",
  SAME_REPO_PR: "true",
};
const exact = "a".repeat(40);
const sibling = "b".repeat(40);

for (const event of ["push", "workflow_dispatch"]) {
  test(`${event} always uses the lockfile even with a matching branch`, () => {
    const env = { ...pr, GITHUB_EVENT_NAME: event };
    assert.deepEqual(sharedCommits(lock, env, assert.fail), pins);
  });
}

test("fork PRs never look up sibling branches", () => {
  const env = { ...pr, SAME_REPO_PR: "false" };
  assert.deepEqual(sharedCommits(lock, env, assert.fail), pins);
});

test("same-repo PRs prefer an exact name over a matching prefix", () => {
  const lookup = (repo, refs) => {
    const prefix = { rhizome: "rz", oosync: "os" }[repo];
    assert.deepEqual(refs, [
      "refs/heads/tt-search",
      `refs/heads/${prefix}-search`,
    ]);
    return `${sibling}\t${refs[1]}\n${exact}\t${refs[0]}\n`;
  };
  assert.deepEqual(sharedCommits(lock, pr, lookup), {
    rhizome: exact,
    oosync: exact,
  });
});

test("each missing sibling falls back to its own pin, ignoring suffix matches", () => {
  const lookup = () =>
    `${sibling}\trefs/heads/rz-search\n${exact}\trefs/heads/nested/os-search\n`;
  assert.deepEqual(sharedCommits(lock, pr, lookup), {
    ...pins,
    rhizome: sibling,
  });
});

test("an invalid lookup cannot supply a branch name as a commit", () => {
  assert.throws(
    () => sharedCommits(lock, pr, () => "main\trefs/heads/tt-search\n"),
    /full commit/
  );
});

for (const source of [
  "https://example.org/oosync/",
  "https://codeload.github.com/sboagy/oosync/tar.gz/main",
]) {
  test(`reject unexpected or floating lockfile source ${source}`, () => {
    const invalid = structuredClone(lock);
    invalid.packages["node_modules/oosync"].resolved = source;
    assert.throws(() => sharedCommits(invalid, {}), /oosync/);
  });
}
