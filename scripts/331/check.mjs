/** Read selected Worker metadata using separate, allowlisted 1Password scopes. No writes. */
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { toolEnv } from "../lib/tool-env.mjs";
import { CredentialError, targetCredentials } from "./credentials.mjs";
import { parseCommand } from "./targets.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

function runInspector(check, environment, values) {
  const result = spawnSync(
    process.execPath,
    ["scripts/331/inspect.mjs", check, environment],
    {
      cwd: root,
      env: { ...toolEnv([]), ...values },
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
    }
  );
  // Only forward the inspector's fixed report fields.
  const report =
    result.stdout?.split("\n").filter((line) => line.startsWith("[331] ")) ??
    [];
  for (const line of report) console.log(line);
  if (!report.length) console.error("No report from inspector.");
  return result.status === 0 && report.length > 0;
}

export async function main(args) {
  const command = parseCommand(
    args,
    ["all", "database", "cloudflare", "deployment"],
    "all",
    "check.mjs staging|production [all|database|cloudflare|deployment]"
  );
  if (!command) return;
  const { target, mode } = command;
  const { environment, vault } = target;
  for (const check of mode === "all" ? ["database", "cloudflare"] : [mode]) {
    console.log(
      `Checking ${environment} ${check} using 1Password vault ${vault}.`
    );
    if (check === "cloudflare") {
      console.log(
        "Also reading TuneTrees Hyperdrive Provisioning from TuneTrees-Private to inspect Hyperdrive."
      );
    }
    let values;
    try {
      values = targetCredentials(target, check);
    } catch (error) {
      console.error(
        "[331]",
        error instanceof CredentialError
          ? error.message
          : "Credential lookup failed."
      );
      process.exitCode = 1;
      break;
    }
    if (!runInspector(check, environment, values)) {
      process.exitCode = 1;
      break;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
