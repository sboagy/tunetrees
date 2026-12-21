/**
 * Wrangler selects .dev.vars instead of process.env when both exist. Merge
 * supported local settings here, then declare only the names actually supplied.
 * The temporary config stays beside wrangler.toml to preserve relative paths.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import {
  cloudflare,
  devNames,
  supabaseOrigin,
  toolEnv,
} from "../../scripts/lib/tool-env.mjs";

export function devBindings(root, source) {
  const origin = source.SUPABASE_URL || source.VITE_SUPABASE_URL;
  if (!origin)
    throw new Error("Missing SUPABASE_URL/VITE_SUPABASE_URL for worker dev");
  const bindings = { SUPABASE_URL: supabaseOrigin(origin) };
  const file = join(root, ".dev.vars");
  const local = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  // Empty public overrides explicitly clear the corresponding TOML defaults.
  const publicVars = new Set([
    "SUPABASE_URL",
    "SYNC_DIAGNOSTICS",
    "SYNC_DIAGNOSTICS_USER_ID",
  ]);
  for (const name of devNames) {
    const value = source[name] ?? local[name];
    if (value || (value === "" && publicVars.has(name))) bindings[name] = value;
  }
  const hyperdrive = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  const env = {
    ...toolEnv([...cloudflare, hyperdrive, "WRANGLER_LOG_PATH"], source),
    ...bindings,
    WRANGLER_LOG_SANITIZE: "true",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "true",
  };
  const base = readFileSync(join(root, "wrangler.toml"), "utf8").replace(
    /^localConnectionString\s*=\s*"([^"]+)"\s*$/m,
    (_, connection) => {
      env[hyperdrive] ||= connection;
      return "";
    }
  );
  // Wrangler already takes overrides for [vars] from the provided environment.
  // Declaring the same name as a secret too is a configuration error.
  const required = Object.keys(bindings).filter(
    (name) => !publicVars.has(name)
  );
  const config = join(root, `.dev-${randomUUID()}.toml`);
  writeFileSync(
    config,
    `${base}\n[secrets]\nrequired = ${JSON.stringify(required)}\n`,
    { flag: "wx", mode: 0o600 }
  );
  process.once("exit", () => unlinkSync(config));
  // Explicit empty input bypasses Wrangler's automatic .dev.vars selection.
  return {
    env,
    args: [
      "wrangler",
      "dev",
      "--config",
      config,
      "--env-file",
      fileURLToPath(new URL("./empty.env", import.meta.url)),
    ],
  };
}
