/** Load the selected 1Password template once, then narrow credentials before starting scoped tools. */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { failureCategory, summarizeLines } from "./lib/safe-diagnostics.mjs";
import { scopedEnv } from "./lib/tool-env.mjs";

const [template, ...parameters] = process.argv.slice(2);
// The deployment workflow can select an older checkout. Probe its dispatcher
// before fetching secrets or applying migrations, using only synthetic input.
if (template === "--check-scopes") {
  if (!parameters.length) throw new Error("Expected deployment scopes");
  for (const name of parameters) scopedEnv(name, { DATABASE_URL: "probe" });
  process.exit(0);
}
const scope = parameters[0]?.startsWith("--scope=")
  ? parameters.shift().slice(8)
  : undefined;
const [separator, command, ...args] = parameters;
if (!template || separator !== "--" || !command) {
  throw new Error(
    "Usage: run-with-env.mjs <template> [--scope=name] -- <command> [args...]"
  );
}

// Use the full path so nested commands in worker/ share the same environment,
// while switching between local, staging, and production still reloads secrets.
const environment = resolve(template);
const loaded = process.env.TUNETREES_LOADED_ENV === environment;
if (process.env.CI && !loaded) {
  throw new Error(`CI environment was not bootstrapped for ${environment}`);
}
// Re-enter after op resolves the template so only the dispatcher sees all keys.
const target = scope
  ? [process.execPath, ...process.argv.slice(1)]
  : [command, ...args];
// These tools can echo credentials on failure. Allow only fixed categories.
const quiet = loaded && ["pages", "linked", "localDb"].includes(scope);
const child = spawn(
  loaded ? command : "op",
  loaded ? args : ["run", `--env-file=${environment}`, "--", ...target],
  {
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    env:
      loaded && scope
        ? scopedEnv(scope)
        : { ...process.env, TUNETREES_LOADED_ENV: environment },
  }
);

if (quiet) {
  for (const stream of [child.stdout, child.stderr]) {
    summarizeLines(stream, failureCategory, (reason) =>
      console.error(`[${scope}] ${reason}`)
    );
  }
}

// Preserve graceful shutdown for Playwright's long-running web servers.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (error) => {
  console.error(`Environment command failed: ${error.code ?? "unknown"}`);
  process.exitCode = 1;
});
child.on("close", (code, signal) => {
  if (quiet) console.log(`${scope} command exited (${code ?? signal})`);
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
});
