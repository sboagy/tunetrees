/** Check the pinned deployment target, then grant only the reviewed sync role. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import {
  databaseEnv,
  postgresFailure,
} from "../../scripts/lib/postgres-tools.mjs";
import {
  checkBinding,
  workerTargets,
} from "../../scripts/lib/worker-target.mjs";

export function connection(target, source) {
  const { project } = workerTargets[target];
  if (source.SUPABASE_URL !== `https://${project}.supabase.co`)
    throw new Error("Supabase project does not match deployment target");
  const env = databaseEnv(source.DATABASE_URL);
  const pooled = env.PGHOST.endsWith(".pooler.supabase.com");
  if (
    env.PGDATABASE !== "postgres" ||
    !env.PGPASSWORD ||
    env.PGOPTIONS ||
    !(pooled
      ? env.PGUSER === `postgres.${project}` &&
        ["5432", "6543"].includes(env.PGPORT)
      : env.PGHOST === `db.${project}.supabase.co` &&
        env.PGUSER === "postgres" &&
        env.PGPORT === "5432")
  )
    throw new Error("Invalid administrator connection for deployment target");
  return {
    host: env.PGHOST,
    port: 5432,
    database: "postgres",
    username: env.PGUSER,
    password: env.PGPASSWORD,
    ssl: {
      rejectUnauthorized: true,
      servername: env.PGHOST,
      ca: readFileSync(
        new URL("../../config/supabase-prod-ca-2021.crt", import.meta.url)
      ),
    },
    max: 1,
    prepare: false,
    connect_timeout: 12,
    onnotice: () => {},
  };
}

export function verifyTarget(target) {
  const { unstable_readConfig: readConfig } = createRequire(import.meta.url)(
    "wrangler"
  );
  const config = readConfig(
    {
      config: fileURLToPath(new URL("../wrangler.toml", import.meta.url)),
      ...(target === "staging" ? { env: "staging" } : {}),
    },
    { hideWarnings: true }
  );
  checkBinding(target, config);
  if (
    target === "production" &&
    config.vars.SUPABASE_URL !==
      `https://${workerTargets.production.project}.supabase.co`
  )
    throw new Error(
      "Production Worker points to an unexpected Supabase project"
    );
}

export const grantSql = readFileSync(
  new URL("../../scripts/lib/worker-grant.sql", import.meta.url),
  "utf8"
);

async function main() {
  const [target, mode, ...extra] = process.argv.slice(2);
  if (
    !Object.hasOwn(workerTargets, target) ||
    !["--target-only", "--apply"].includes(mode) ||
    extra.length
  )
    throw new Error(
      "Expected staging or production and --target-only or --apply"
    );
  let stage = "binding (dedicated Hyperdrive required)";
  try {
    verifyTarget(target);
    if (mode === "--target-only") return;
    stage = "Supabase project and login";
    const db = postgres(connection(target, process.env));
    try {
      stage = "restricted role and grants";
      await db.begin(async (tx) => {
        await tx`set local lock_timeout='5s'`;
        await tx`set local statement_timeout='30s'`;
        await tx.unsafe(grantSql);
      });
    } finally {
      await db.end();
    }
    console.log(`Verified ${target} Worker grant and database permissions.`);
  } catch (error) {
    // Only messages emitted by our own static grant checks can be shown.
    const reason =
      error.code === "P0001" &&
      /^worker [a-z ]+$/.test(error.message) &&
      grantSql.includes(`RAISE EXCEPTION '${error.message}'`)
        ? error.message
        : (postgresFailure(error.message ?? "") ?? "check failed");
    console.error(`Stopped ${target} deployment at ${stage} (${reason}).`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
