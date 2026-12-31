/** Apply or preview genre and rhythm seed SQL without exposing the database URL. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { databaseEnv } from "./lib/postgres-tools.mjs";
import { seedSummary } from "./lib/safe-diagnostics.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const DEFAULT_LOCAL_DB_URL =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const UPDATE_PATH = path.join(
  process.cwd(),
  "sql_scripts/update_genre_tune_tempo_and_rhythms.sql"
);

function main(): void {
  const databaseUrl =
    process.env.SUPABASE_LOCAL_DB_URL ??
    process.env.DATABASE_URL ??
    DEFAULT_LOCAL_DB_URL;
  const shouldRollback = process.argv.includes("--rollback");
  const txEnd = shouldRollback ? "ROLLBACK;" : "COMMIT;";

  const sql = [
    String.raw`\set ON_ERROR_STOP on`,
    "BEGIN;",
    "",
    String.raw`\i '${UPDATE_PATH.replaceAll("'", "''")}'`,
    "",
    txEnd,
    "",
  ].join("\n");

  console.log(
    `[seed] ${shouldRollback ? "Previewing" : "Applying"} genre/rhythm updates to Supabase`
  );
  console.log(
    `[seed] ${shouldRollback ? "Transaction will be rolled back after execution." : "Updates will be committed."}`
  );

  const psql = resolveExecutable("psql", process.env.PSQL_EXECUTABLE);
  const result = spawnSync(psql, ["--no-password", "--no-psqlrc"], {
    env: databaseEnv(databaseUrl),
    stdio: ["pipe", "pipe", "ignore"],
    encoding: "utf8",
    input: sql,
  });

  if (result.error) {
    throw new Error("Could not start psql");
  }

  if (result.status !== 0) {
    throw new Error(`psql exited with code ${result.status}`);
  }
  for (const line of result.stdout.split(/\r?\n/)) {
    const message = seedSummary(line);
    if (message) console.log(message);
  }

  console.log(
    `[seed] ${shouldRollback ? "Preview completed; no changes were committed." : "Local genre/rhythm seed applied successfully."}`
  );
}

try {
  main();
} catch (error) {
  console.error("[seed] Failed to apply genre/rhythm seed:");
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
