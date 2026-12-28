/** Exercise the CI browser opt-out with synthetic Git messages and parent headers. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const step = ci
  .split("id: browser_policy")[1]
  .split("run: |")[1]
  .split("\n      - name:")[0];
const sha = "a".repeat(40);
const marked = "Update staging workflow\n\n[skip-e2e]";

function skips({
  head = "",
  checkout = "",
  event = "pull_request",
  parents = 1,
  revision = sha,
}) {
  // Send job outputs to stdout without creating a runner workspace.
  const script = step.replace('>> "$GITHUB_OUTPUT"', "");
  const result = spawnSync(
    "/bin/bash",
    [
      "-eo",
      "pipefail",
      "-c",
      String.raw`
    git() {
      case "$1" in
        cat-file) printf '%s\n' "$PARENTS" ;;
        log)
          case "$4" in
            "$KNOWN_SHA") printf '%s\n' "$HEAD_MESSAGE" ;;
            HEAD) printf '%s\n' "$CHECKOUT_MESSAGE" ;;
            *) return 1 ;;
          esac ;;
        *) return 1 ;;
      esac
    }
    ${script}
  `,
    ],
    {
      encoding: "utf8",
      env: {
        GITHUB_EVENT_NAME: event,
        GITHUB_STEP_SUMMARY: "/dev/null",
        PR_HEAD_SHA: revision,
        KNOWN_SHA: sha,
        HEAD_MESSAGE: head,
        CHECKOUT_MESSAGE: checkout,
        PARENTS: `parent ${sha}\n`.repeat(parents),
      },
    }
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() === "skip_e2e=true";
}

test("only the current PR head can opt out of browser tests", () => {
  assert.ok(skips({ head: marked, checkout: "Merge PR" }));
  assert.ok(!skips({ head: "Next revision", checkout: marked }));
  assert.ok(!skips({ head: "Inline [skip-e2e]" }));
  assert.ok(!skips({ head: `${marked}\nMore text` }));
  assert.ok(!skips({ head: marked, revision: "b".repeat(40) }));
});

test("a marked direct push can skip but a merge cannot", () => {
  assert.ok(skips({ event: "push", checkout: marked }));
  assert.ok(!skips({ event: "push", checkout: marked, parents: 2 }));
  assert.ok(!skips({ event: "push", head: marked, checkout: "Unmarked" }));
});
