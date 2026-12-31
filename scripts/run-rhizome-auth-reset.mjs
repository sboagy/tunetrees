/** Reject legacy Rhizome scripts before they can delete users or expose fixture passwords. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { toolEnv } from "./lib/tool-env.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const scripts = resolve(
  process.env.RHIZOME_REPO_PATH || "node_modules/@rhizome/core",
  "scripts"
);
if (!existsSync(resolve(scripts, "postgres-tools.mjs"))) {
  throw new Error(
    "Select an updated Rhizome checkout with RHIZOME_REPO_PATH before resetting users."
  );
}
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--all"))
  throw new Error("Expected only --all");
const result = spawnSync(
  resolveExecutable("bash"),
  [resolve(scripts, "reset-shared-auth-users-local.sh"), ...args],
  {
    env: toolEnv([
      "DB_URL",
      "DB_PORT",
      "TEST_USER_PASSWORD",
      "ALICE_TEST_PASSWORD",
    ]),
    stdio: "inherit",
  }
);
if (result.error) console.error("Could not start Rhizome auth reset.");
process.exitCode = result.status ?? 1;
