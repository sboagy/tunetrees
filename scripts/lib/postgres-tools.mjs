/** Invoke one libpq client with a scoped connection. Only forward operation metadata. */
import { spawn } from "node:child_process";
import { resolveExecutable } from "../resolve-executable.mjs";
import {
  failureCategory,
  sqlSummary,
  summarizeLines,
} from "./safe-diagnostics.mjs";

// Only these libpq options may be supplied via a connection URL.
const options = new Map([
  ["sslmode", "PGSSLMODE"],
  ["sslrootcert", "PGSSLROOTCERT"],
  ["sslcert", "PGSSLCERT"],
  ["sslkey", "PGSSLKEY"],
  ["channel_binding", "PGCHANNELBINDING"],
  ["connect_timeout", "PGCONNECT_TIMEOUT"],
  ["application_name", "PGAPPNAME"],
  ["options", "PGOPTIONS"],
  ["password", "PGPASSWORD"],
]);

export function databaseEnv(connection) {
  let url;
  let env;
  try {
    url = new URL(connection);
    env = {
      PATH: process.env.PATH,
      PGHOST: decodeURIComponent(url.hostname.replace(/^\[|\]$/g, "")),
      PGPORT: url.port || "5432",
      PGUSER: decodeURIComponent(url.username),
      PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
      PGPASSWORD: decodeURIComponent(url.password),
    };
  } catch {
    // Native URL and decoding errors may repeat the input.
    throw new Error("Invalid PostgreSQL URL or encoding");
  }
  if (!/^postgres(?:ql)?:\/\//i.test(connection) || url.hash) {
    throw new Error("Expected a PostgreSQL URL without a fragment");
  }

  // Never let a query parameter redirect an explicit host or user.
  const allowed = new Map(options);
  if (!env.PGHOST) allowed.set("host", "PGHOST");
  if (!env.PGUSER) allowed.set("user", "PGUSER");
  // libpq treats + as a literal character, unlike HTML form encoding.
  const params = new URLSearchParams(url.search.replaceAll("+", "%2B"));
  for (const [key, value] of params) {
    const name = allowed.get(key);
    if (!name) throw new Error("Unsupported PostgreSQL connection option");
    env[name] = value;
  }
  if (!env.PGHOST || Object.values(env).some((v) => v?.includes("\0"))) {
    throw new Error("Invalid PostgreSQL connection or missing host");
  }
  return env;
}

export async function runPostgres(
  command,
  connection,
  args,
  { label = command, verifiedRootCert, input } = {}
) {
  const env = databaseEnv(connection);
  // Apply the caller's TLS policy after parsing any URL-supplied options.
  if (verifiedRootCert) {
    env.PGSSLMODE = "verify-full";
    env.PGSSLROOTCERT = verifiedRootCert;
  }
  const executable = resolveExecutable(command);
  console.log(`Running ${label}...`);
  await new Promise((resolve, reject) => {
    const child = spawn(executable, ["--no-password", ...args], {
      env,
      stdio: [
        input === undefined ? "inherit" : "pipe",
        command === "psql" ? "pipe" : "ignore",
        "pipe",
      ],
    });
    if (child.stdout) summarizeLines(child.stdout, sqlSummary);
    summarizeLines(child.stderr, failureCategory, (reason) =>
      console.error(`[${label}] ${reason}`)
    );
    child.once("error", () => reject(new Error(`Could not start ${command}`)));
    if (child.stdin) {
      child.stdin.once("error", () =>
        reject(new Error(`Could not send input to ${command}`))
      );
      child.stdin.end(input);
    }
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(`${label} failed (${command}, exit ${code ?? signal})`)
        );
    });
  });
}

function connectionForTarget(target) {
  switch (target) {
    case "seed":
      return "postgres://postgres:postgres@127.0.0.1:54322/postgres";
    case "local":
      return (
        process.env.DB_URL ||
        `postgres://postgres:postgres@localhost:${process.env.DB_PORT || 54322}/postgres`
      );
    case "remote":
      if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
      return process.env.DATABASE_URL;
    default:
      throw new Error("Expected a seed, local or remote database target");
  }
}

if (import.meta.main) {
  const [target, ...args] = process.argv.slice(2);
  try {
    const connection = connectionForTarget(target);
    await runPostgres("psql", connection, [
      "--no-psqlrc",
      "-v",
      "ON_ERROR_STOP=1",
      ...args,
    ]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
