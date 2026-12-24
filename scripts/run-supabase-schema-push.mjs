/** Check the remote migration history and apply pending files on the same guarded connection. */
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    fail(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseArgs(argv) {
  const envFlagIndex = argv.indexOf("--env");
  if (
    envFlagIndex !== 0 ||
    !(
      argv.length === 2 ||
      (argv.length === 3 &&
        ["--preflight-only", "--require-known-history"].includes(argv[2]))
    )
  ) {
    fail(
      "Usage: node scripts/run-supabase-schema-push.mjs --env staging|production [--preflight-only|--require-known-history]"
    );
  }

  const targetEnv = argv[envFlagIndex + 1];
  if (!["staging", "production"].includes(targetEnv)) {
    fail("Unsupported schema push target");
  }
  return { targetEnv, mode: argv[2] };
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, `${markdown.trimEnd()}\n`);
  }
}

function parseProjectRefFromSupabaseUrl(value) {
  try {
    const url = new URL(value);
    const [projectRef] = url.hostname.split(".");
    if (!projectRef || projectRef === "localhost" || projectRef === "127") {
      throw new Error(`not a Supabase project host: ${url.hostname}`);
    }
    return projectRef;
  } catch {
    fail("Unable to parse SUPABASE_URL project ref.");
  }
}

function redactedDatabaseTarget(databaseUrl) {
  const url = new URL(databaseUrl);
  const dbName = url.pathname.replace(/^\//, "") || "(none)";
  return {
    host: url.hostname,
    dbName,
    redacted: `${url.hostname}/${dbName}`,
    hash: createHash("sha256")
      .update(`${url.hostname}/${dbName}`)
      .digest("hex")
      .slice(0, 12),
  };
}

function assertTargetEnvironment({ targetEnv, databaseUrl, supabaseUrl }) {
  const projectRef = parseProjectRefFromSupabaseUrl(supabaseUrl);
  const url = new URL(databaseUrl);
  const ref = projectRef.toLowerCase();

  // Direct connections embed the ref as a hostname segment (db.{ref}.supabase.co);
  // pooler connections embed it as a username segment (postgres.{ref}).
  // Split on "." so a ref that is a prefix/suffix of another segment can't match.
  const inHostname = url.hostname.toLowerCase().split(".").includes(ref);
  const inUsername = url.username.toLowerCase().split(".").includes(ref);

  if (!inHostname && !inUsername) {
    fail(
      `DATABASE_URL does not appear to target the ${targetEnv} Supabase project ref ${projectRef}.`
    );
  }

  const target = redactedDatabaseTarget(databaseUrl);
  appendSummary(`
### Supabase schema target (${targetEnv})

- Supabase project ref: \`${projectRef}\`
- Database target hash: \`${target.hash}\`
- Database target: \`${target.redacted}\`
`);
}

export async function getLocalMigrations(
  directory = join(process.cwd(), "supabase", "migrations")
) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const match = entry.name.match(/^(\d{14})_(.+)\.sql$/);
      if (!match) {
        return null;
      }
      const [, version, name] = match;
      return {
        version,
        name,
        path: join(directory, entry.name),
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.version.localeCompare(right.version));
}

async function ensureMigrationTable(sql) {
  await sql`CREATE SCHEMA IF NOT EXISTS supabase_migrations`;
  await sql`
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version text NOT NULL PRIMARY KEY
    )
  `;
  await sql`
    ALTER TABLE supabase_migrations.schema_migrations
    ADD COLUMN IF NOT EXISTS statements text[]
  `;
  await sql`
    ALTER TABLE supabase_migrations.schema_migrations
    ADD COLUMN IF NOT EXISTS name text
  `;
}

// Staging shares a ledger with CubeFSRS. These records are history only,
// never migrations to apply. Keep the deployment and restore checks in sync.
export const reviewedStagingHistory = [
  ["20260315000001", "cubefsrs_schema"],
  ["20260323000002", "enable_incremental_sync"],
  // Retired in 3e5b099d. Anonymous sign-in is a Supabase Auth setting.
  ["20260707120000", "enable_anonymous_sign_ins"],
];

async function getRemoteMigrationHistory(sql, targetEnv) {
  const [table] =
    await sql`SELECT to_regclass('supabase_migrations.schema_migrations') AS name`;
  if (!table.name) return [];
  if (targetEnv === "staging") {
    return sql`SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version`;
  }
  return sql`
    SELECT version
    FROM supabase_migrations.schema_migrations
    ORDER BY version
  `;
}

function classifyRemoteHistory(rows, localMigrations, targetEnv) {
  const local = new Set(localMigrations.map((row) => row.version));
  const reviewed = [];
  const remoteOnly = [];
  for (const { version, name } of rows) {
    if (local.has(version)) continue;
    if (
      targetEnv === "staging" &&
      reviewedStagingHistory.some(
        ([id, label]) => version === id && name === label
      )
    ) {
      reviewed.push(version);
    } else {
      remoteOnly.push(version);
    }
  }
  return { reviewed, remoteOnly };
}

export function requireKnownHistory(remoteOnly) {
  if (remoteOnly.length) {
    console.error(
      "Reconcile remote-only migration versions with main before deploying."
    );
    throw new Error("Unknown migration history");
  }
}

async function applyPendingMigrations(databaseUrl, targetEnv, mode) {
  const sql = postgres(databaseUrl, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    onnotice: () => {},
  });

  try {
    const localMigrations = await getLocalMigrations();
    const rows = await getRemoteMigrationHistory(sql, targetEnv);
    const remoteVersions = new Set(rows.map((row) => row.version));
    const pendingMigrations = localMigrations.filter(
      ({ version }) => !remoteVersions.has(version)
    );

    const { reviewed, remoteOnly } = classifyRemoteHistory(
      rows,
      localMigrations,
      targetEnv
    );
    const summary = [
      `Recorded: ${remoteVersions.size} migrations`,
      `Pending: ${pendingMigrations.map((row) => row.version).join(", ") || "none"}`,
      ...(reviewed.length
        ? [`Reviewed staging history: ${reviewed.join(", ")}`]
        : []),
      `Remote only: ${remoteOnly.map((v) => (/^\d+$/.test(v) ? v : "unrecognized version")).join(", ") || "none"}`,
    ].join("\n");
    console.log(summary);
    appendSummary(
      `### Supabase migration preflight (${targetEnv})\n\n${summary}`
    );
    if (mode === "--preflight-only")
      return { status: "preflight only", applied: [] };
    if (mode === "--require-known-history") requireKnownHistory(remoteOnly);
    await ensureMigrationTable(sql);
    if (pendingMigrations.length === 0) {
      return {
        status: "skipped: no pending migrations",
        applied: [],
      };
    }

    const applied = [];
    for (const migration of pendingMigrations) {
      console.log(
        `Applying migration ${migration.version}_${migration.name}...`
      );
      const contents = await readFile(migration.path, "utf8");
      await sql.unsafe(contents);
      await sql`
        INSERT INTO supabase_migrations.schema_migrations(version, name, statements)
        VALUES(${migration.version}, ${migration.name}, ${[contents]})
        ON CONFLICT (version) DO NOTHING
      `;
      applied.push(`${migration.version}_${migration.name}`);
    }

    return {
      status: "applied pending migrations",
      applied,
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main() {
  const { targetEnv, mode } = parseArgs(process.argv.slice(2));
  const databaseUrl = requireEnv("DATABASE_URL");
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  if (!supabaseUrl) {
    fail("Missing SUPABASE_URL or VITE_SUPABASE_URL.");
  }

  assertTargetEnvironment({ targetEnv, databaseUrl, supabaseUrl });

  try {
    const { status, applied } = await applyPendingMigrations(
      databaseUrl,
      targetEnv,
      mode
    );

    appendSummary(`
### Supabase schema push (${targetEnv})

- Result: \`${status}\`
- Applied migrations: \`${applied.length ? applied.join(", ") : "(none)"}\`
`);
  } catch (err) {
    appendSummary(`
### Supabase schema push (${targetEnv})

- Result: \`failed\`
- Action: inspect \`npm run db:${targetEnv}:schema:push\` output before retrying.
`);
    const code = /^[A-Z0-9_]{3,32}$/.test(err?.code) ? err.code : "unknown";
    fail(
      `${targetEnv} schema preflight or apply failed (${code}). Check migration history before retrying.`
    );
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    fail("Invalid schema target or configuration.");
  }
}
