/** Verify deployment targets and pipe one value at a time to Wrangler. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { failureCategory } from "../../scripts/lib/safe-diagnostics.mjs";
import {
  cloudflare,
  supabaseOrigin,
  toolEnv,
  workerSecrets,
} from "../../scripts/lib/tool-env.mjs";

function run(label, command, args, env, input) {
  const result = spawnSync(command, args, {
    env,
    input,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const reason = failureCategory(`${result.stderr}\n${result.stdout}`);
    if (reason) console.error(`[${label}] ${reason}`);
    throw new Error(
      `${label} failed (exit ${result.status ?? result.error?.code ?? result.signal})`
    );
  }
  console.log(`${label} succeeded`);
}

function uploadSecrets(target, args, env) {
  const names =
    target === "staging"
      ? workerSecrets
      : ["SUPABASE_JWT_SECRET", ...workerSecrets];
  // Validate every required value before making the first remote change.
  for (const key of names)
    if (!process.env[key]?.trim()) throw new Error(`Missing ${key}`);
  for (const key of names)
    run(
      `${target} secret ${key}`,
      "npx",
      ["wrangler", "secret", "put", key, ...args],
      env,
      process.env[key]
    );
}

function deploy() {
  const [target, option, ...extra] = process.argv.slice(2);
  const staging = target === "staging";
  const dry = option === "--dry-run";
  if ((!staging && target !== "production") || (option && !dry) || extra.length)
    throw new Error("Invalid deployment options");
  const args = staging ? ["--env", "staging"] : [];
  const deployArgs = ["deploy", ...args];
  if (staging) {
    const origin = supabaseOrigin(process.env.SUPABASE_URL);
    run(
      "Staging binding verification",
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../../scripts/verify-worker-staging-bindings.mjs",
            import.meta.url
          )
        ),
      ],
      { ...toolEnv(), SUPABASE_URL: origin }
    );
    deployArgs.push("--var", `SUPABASE_URL:${origin}`);
  }
  const env = { ...toolEnv(cloudflare), WRANGLER_LOG_SANITIZE: "true" };
  if (dry) deployArgs.push("--dry-run");
  else uploadSecrets(target, args, env);
  run(
    `${target} Worker ${dry ? "dry run" : "deployment"}`,
    "npx",
    ["wrangler", ...deployArgs],
    env
  );
}
try {
  deploy();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
