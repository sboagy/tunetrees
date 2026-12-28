/** Read staging metadata using separate, allowlisted 1Password scopes. No writes. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { toolEnv } from "../lib/tool-env.mjs";
import { CredentialError, stagingCredentials } from "./credentials.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const selected = process.argv.slice(2);
if (
  selected.length > 1 ||
  (selected.length &&
    !["database", "cloudflare", "deployment"].includes(selected[0]))
) {
  console.error(
    "Usage: node scripts/331/check-staging.mjs [database|cloudflare|deployment]"
  );
  process.exitCode = 1;
} else {
  for (const check of selected.length ? selected : ["database", "cloudflare"]) {
    console.log(
      `Checking staging ${check} using 1Password vault TuneTrees-Staging.`
    );
    if (check === "cloudflare") {
      console.log(
        "Also reading TuneTrees Hyperdrive Provisioning from TuneTrees-Private to inspect Hyperdrive."
      );
    }
    let values;
    try {
      values = stagingCredentials(check);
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
    const result = spawnSync(
      process.execPath,
      ["scripts/331/inspect.mjs", check],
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
    if (result.status !== 0 || !report.length) {
      if (!report.length) console.error("No report from staging inspector.");
      process.exitCode = 1;
      break;
    }
  }
}
