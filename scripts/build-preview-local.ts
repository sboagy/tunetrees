/** Build a local preview with public Vite settings from the selected template. */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { scopedEnv } from "./lib/tool-env.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const scriptsDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const repoRoot = resolve(scriptsDir, "..");

dotenv.config({ path: resolve(repoRoot, ".env.local") });

const requiredVars = ["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY"] as const;

for (const key of requiredVars) {
  const value = process.env[key];
  if (!value || value.trim().length === 0) {
    throw new Error(
      `Missing ${key}. Expected it in ${resolve(repoRoot, ".env.local")} or in the shell environment.`
    );
  }
}

// Run the local CLI with this Node binary so neither command needs a PATH lookup.
const viteCli = resolveExecutable(
  "vite",
  resolve(repoRoot, "node_modules/vite/bin/vite.js")
);
execFileSync(process.execPath, [viteCli, "build"], {
  cwd: repoRoot,
  stdio: "inherit",
  env: scopedEnv("vite"),
});
