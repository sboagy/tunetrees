/** Create or verify only the selected Worker login. Never grant roles or rotate passwords. */
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { databaseEnv, postgresFailure } from "../lib/postgres-tools.mjs";
import { summarizeLines } from "../lib/safe-diagnostics.mjs";
import { resolveExecutable } from "../resolve-executable.mjs";
import { CredentialError, targetCredentials } from "./credentials.mjs";
import { checkedProject, checkOrigin, parseCommand } from "./targets.mjs";

const checkLogin = `DO $check$
BEGIN
  IF current_database() <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'tunetrees_worker' AND rolcanlogin
      AND NOT (rolsuper OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_auth_members WHERE member = 'tunetrees_worker'::regrole
  ) THEN RAISE EXCEPTION 'Unexpected role state';
  END IF;
END $check$`;

// Only fixed messages are safe to report. URL parser errors can contain passwords.
class ValidationError extends Error {}

export function adminConnection(origin, connection, target) {
  const environment = target?.environment ?? "staging";
  let project;
  let env;
  try {
    project = checkedProject(origin, target);
  } catch {
    throw new ValidationError(
      `SUPABASE_URL failed the ${environment} project check.`
    );
  }
  try {
    env = databaseEnv(connection);
  } catch (error) {
    if (error.message === "Unsupported PostgreSQL connection option")
      throw new ValidationError(
        "DATABASE_URL has an unsupported or duplicate connection option."
      );
    throw new ValidationError(
      "DATABASE_URL has an invalid host, format or encoding."
    );
  }
  const suffix = env.PGHOST.endsWith(".pooler.supabase.com")
    ? `.${project}`
    : "";
  if (!checkOrigin(env.PGHOST, env.PGUSER, project))
    throw new ValidationError(
      `DATABASE_URL host or pooler username does not match the ${environment} project.`
    );
  if (env.PGUSER !== `postgres${suffix}`)
    throw new ValidationError(
      "DATABASE_URL must use the postgres administrator login."
    );
  if (env.PGDATABASE !== "postgres")
    throw new ValidationError(
      "DATABASE_URL must select the postgres database."
    );
  // Supavisor's shared pooler uses the same project-qualified login and
  // hostname for both modes. Change only this invocation's libpq settings.
  const useSessionPort = Boolean(suffix) && env.PGPORT === "6543";
  if (useSessionPort) env.PGPORT = "5432";
  if (env.PGPORT !== "5432")
    throw new ValidationError(
      env.PGPORT === "6543"
        ? "DATABASE_URL uses port 6543 on a dedicated pooler. Automatic port selection is limited to the shared pooler."
        : "DATABASE_URL must use port 5432 for login setup."
    );
  if (!env.PGPASSWORD)
    throw new ValidationError(
      "DATABASE_URL is missing the administrator password."
    );
  if (env.PGOPTIONS)
    throw new ValidationError(
      "DATABASE_URL includes disallowed PostgreSQL startup options."
    );
  env.PGSSLMODE = "verify-full";
  env.PGSSLROOTCERT = fileURLToPath(
    new URL("../../config/supabase-prod-ca-2021.crt", import.meta.url)
  );
  env.PGCONNECT_TIMEOUT = "12";
  return { admin: env, useSessionPort, suffix };
}

export function connections(origin, connection, password, target) {
  const {
    admin: env,
    useSessionPort,
    suffix,
  } = adminConnection(origin, connection, target);
  if (!/^[!-~]{32,100}$/.test(password))
    throw new ValidationError(
      "Worker login needs 32–100 printable ASCII characters without whitespace."
    );
  if (password === env.PGPASSWORD)
    throw new ValidationError(
      "Worker login needs a password distinct from the administrator password."
    );
  return {
    useSessionPort,
    admin: env,
    worker: {
      ...env,
      PGUSER: `tunetrees_worker${suffix}`,
      PGPASSWORD: password,
    },
  };
}

const loginErrors = [
  [/role .* already exists/i, "role already exists"],
  [/unexpected role state/i, "unexpected role attributes or memberships"],
  [
    /passwords do not match|passwords didn't match|password encryption failed/i,
    "password setup failed",
  ],
  [/must be superuser|insufficient privilege/i, "insufficient role privileges"],
  [
    /too many clients|max client connections|MaxClientsInSessionMode/i,
    "pooler connection limit",
  ],
];
export function loginFailure(line) {
  return (
    loginErrors.find(([pattern]) => pattern.test(line))?.[1] ??
    postgresFailure(line)
  );
}

export async function loginStatus(admin, execute) {
  const output = await execute(admin, [
    "SET TRANSACTION READ ONLY",
    `SELECT rolcreaterole, to_regrole('tunetrees_worker') IS NOT NULL,
      EXISTS (SELECT FROM pg_roles WHERE rolname='tunetrees_worker' AND rolcanlogin)
      FROM pg_roles WHERE rolname=current_user`,
  ]);
  if (!/^[tf]\|[tf]\|[tf]$/.test(output))
    throw new ValidationError("Unexpected role status result.");
  const [admin_can_create_roles, role_exists, can_login] = output
    .split("|")
    .map((value) => value === "t");
  return { admin_can_create_roles, role_exists, can_login };
}

function run(client, env, commands, password) {
  // A separate session makes psql's two password prompts read the private
  // stdin pipe. Only psql's client-generated verifier goes into the SQL.
  return new Promise((resolve, reject) => {
    const child = spawn(
      client,
      [
        "-X",
        "-w",
        "-1",
        "-qAt",
        "-v",
        "ON_ERROR_STOP=1",
        ...commands.flatMap((command) => ["-c", command]),
      ],
      {
        env,
        detached: true,
        timeout: 45000,
        stdio: ["pipe", "pipe", "pipe"],
      }
    );
    let category;
    let output = "";
    child.stdout.on("data", (chunk) => {
      if (output.length < 64) output += chunk;
    });
    summarizeLines(child.stderr, loginFailure, (reason) => {
      category ??= reason;
    });
    child.on("error", () => reject(new ValidationError("Could not run psql.")));
    child.stdin.on("error", () => {
      category ??= "psql input closed";
    });
    child.on("close", (code, signal) => {
      if (code === 0) return resolve(output.trim());
      const reason =
        category ??
        (signal
          ? "psql interrupted or timed out"
          : "unclassified psql failure");
      reject(
        new ValidationError(
          `Database client failed (${reason}, exit ${code ?? "interrupted"}).`
        )
      );
    });
    child.stdin.end(password ? `${password}\n${password}\n` : "");
  });
}

export async function provision(mode, { admin, worker }, execute) {
  if (mode === "--create") {
    await execute(
      admin,
      [
        "SET LOCAL password_encryption = 'scram-sha-256'",
        "SET LOCAL lock_timeout = '5s'",
        "CREATE ROLE tunetrees_worker LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS",
        String.raw`\password tunetrees_worker`,
        checkLogin,
      ],
      worker.PGPASSWORD
    );
  } else if (mode !== "--verify")
    throw new Error("Unsupported login setup mode");
  await execute(worker, [
    "SET TRANSACTION READ ONLY",
    "DO $$ BEGIN IF session_user <> 'tunetrees_worker' OR current_user <> session_user THEN RAISE EXCEPTION 'Unexpected login'; END IF; END $$",
    checkLogin,
  ]);
}

export async function main(args) {
  const command = parseCommand(
    args,
    ["--check", "--status", "--create", "--verify", "--verify-sync"],
    "--check",
    "create-login.mjs staging|production [--check|--status|--create|--verify|--verify-sync]"
  );
  if (!command) return;
  const { target, mode } = command;
  const { environment, vault } = target;
  let step = "locate psql";
  try {
    const client = resolveExecutable(
      "psql",
      "/opt/homebrew/opt/libpq/bin/psql"
    );
    if (mode === "--status") {
      console.log(
        `Reading ${vault} Supabase settings for a read-only login status check.`
      );
      step = `read ${environment} database settings`;
      const values = targetCredentials(target, "database");
      const { admin } = adminConnection(
        values.SUPABASE_URL,
        values.DATABASE_URL,
        target
      );
      step = `check ${environment} role over verified TLS on port 5432`;
      const status = await loginStatus(admin, (env, commands) =>
        run(client, env, commands)
      );
      console.log("[331] Login status", JSON.stringify(status));
      return;
    }
    console.log(
      `Reading Supabase project and connection from ${vault} and ${target.workerItem} from TuneTrees-Private for ${environment} login setup.`
    );
    step = `read ${environment} login credentials`;
    const values = targetCredentials(target, "login");
    step = `validate ${environment} session connection and password`;
    const pair = connections(
      values.SUPABASE_URL,
      values.DATABASE_URL,
      values.WORKER_PASSWORD,
      target
    );
    if (pair.useSessionPort)
      console.log(
        "[331] Using shared pooler session port 5432 for login setup only. Stored DATABASE_URL unchanged."
      );
    if (mode === "--check") {
      console.log(
        "[331] Login settings passed validation. No database connection attempted."
      );
      return;
    }
    if (mode === "--verify-sync") {
      step = `verify effective sync role on the ${environment} database connection`;
      const result = await run(client, pair.worker, [
        "SET TRANSACTION READ ONLY",
        "SET LOCAL ROLE tunetrees_sync",
        `SELECT session_user='tunetrees_worker', current_user='tunetrees_sync',
          row_security_active('public.practice_record'),
          NOT pg_has_role(session_user,current_user,'USAGE'),
          NOT has_table_privilege(current_user,'public.practice_record','DELETE')`,
      ]);
      if (result !== "t|t|t|t|t")
        throw new ValidationError(
          "Unexpected session identity, role membership or RLS state."
        );
      console.log(
        "[331] Database session verified tunetrees_worker assuming tunetrees_sync with practice RLS active."
      );
      return;
    }
    await provision(mode, pair, (env, commands, input) => {
      step = input
        ? `create ${environment} login`
        : `verify ${environment} login`;
      return run(client, env, commands, input);
    });
    console.log(
      `[331] ${environment} login verified as tunetrees_worker with no memberships.`
    );
  } catch (error) {
    if (error instanceof CredentialError || error instanceof ValidationError)
      console.error("[331]", error.message);
    console.error(`[331] Stopped at ${step}. No password reset attempted.`);
    if (step === `verify ${environment} login` && mode === "--create")
      console.error(
        "[331] Creation committed. Retry verification only with --verify."
      );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
