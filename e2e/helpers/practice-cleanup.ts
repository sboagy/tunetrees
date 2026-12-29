/** Node-only E2E cleanup. Only named local fixture owners may bypass the history trigger. */
import postgres, { type TransactionSql } from "postgres";
import { TEST_USERS, type TestUser } from "./test-users";

const fixtures = Object.values(TEST_USERS).map((user) => ({ ...user }));
const localDatabase = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

export function localFixtureSql(env: NodeJS.ProcessEnv = process.env) {
  // Never pass a caller-supplied connection string or options to the driver.
  if (
    (env.DATABASE_URL !== undefined &&
      !/^postgres(?:ql)?:\/\/postgres:postgres@(?:127\.0\.0\.1|localhost):54322\/postgres$/.test(
        env.DATABASE_URL
      )) ||
    [env.SUPABASE_URL, env.VITE_SUPABASE_URL].some(
      (url) =>
        url !== undefined &&
        !/^http:\/\/(?:127\.0\.0\.1|localhost):54321\/?$/.test(url)
    )
  )
    throw new Error("Expected the local TuneTrees fixture database and API");
  return postgres(localDatabase, {
    max: 1,
    idle_timeout: 5,
    onnotice: () => {},
  });
}

const transientFailure = "Transient fixture setup failure";
const transientCodes = new Set([
  "40001", // serialization failure
  "40P01", // deadlock
  "08001",
  "08006",
  "57P03",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECT_TIMEOUT",
]);

export function isTransientSetupError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    transientCodes.has(error.code)
  )
    return true;

  const message =
    typeof error === "object" && error !== null && "message" in error
      ? error.message
      : error;
  return (
    typeof message === "string" &&
    (message === transientFailure ||
      /upstream server|fetch failed|network|timeout|timed out|connection/i.test(
        message
      ))
  );
}

// Keep the retry signal without copying driver details or attaching a cause.
export function fixtureSetupError(error: unknown, context: string) {
  return new Error(isTransientSetupError(error) ? transientFailure : context);
}

export async function withFixtureTransaction(
  work: (tx: TransactionSql) => Promise<void>
) {
  const sql = localFixtureSql();
  try {
    try {
      await sql.begin(work);
    } finally {
      await sql.end();
    }
  } catch (error) {
    throw fixtureSetupError(
      error,
      "Local fixture transaction failed. Check the test database and fixture ownership."
    );
  }
}

// Rhizome seeds these fixed ID/email pairs before TuneTrees in local and CI.
// Never infer a fixture owner from an email suffix or from a browser session.
async function fixtureOwners(tx: TransactionSql) {
  const rows = await tx`SELECT id, email FROM auth.users
    WHERE id = ANY(${fixtures.map((u) => u.userId)}::uuid[])
    AND current_database() = 'postgres'
    AND current_setting('data_directory') = '/var/lib/postgresql/data'
    FOR SHARE`;
  return fixtures.filter((u) =>
    rows.some((r) => r.id === u.userId && r.email === u.email)
  );
}

// RESET_DB is the separate, explicitly destructive reset of ALL local profiles,
// including baseline seed data owned by users outside the Playwright pool.
// Recheck the local stack both before API mutations and before TRUNCATE.
export async function guardProfileReset(tx: TransactionSql) {
  if (process.env.RESET_DB !== "true")
    throw new Error("Explicit fixture reset required");
  const owners = await fixtureOwners(tx);
  if (owners.length === fixtures.length) return;
  // A brand new local stack can bootstrap missing named accounts. Never
  // treat a populated database with missing fixture identities as empty.
  const [state] = await tx`SELECT
    NOT EXISTS(SELECT FROM auth.users) AND NOT EXISTS(SELECT FROM public.user_profile)
      AND current_setting('data_directory') = '/var/lib/postgresql/data' AS fresh`;
  if (!state.fresh) throw new Error("Missing local fixture identities");
}

type Scope =
  | { kind: "tunes"; user: TestUser; tuneIds: string[] }
  | { kind: "repertoire"; user: TestUser; repertoireId: string }
  | { kind: "user"; user: TestUser }
  | { kind: "setup"; repertoireIds: string[] };

function requestedRepertoires(scope: Scope): string[] | null {
  switch (scope.kind) {
    case "user":
      return null;
    case "repertoire":
      return [scope.repertoireId];
    case "tunes":
      return [scope.user.repertoireId];
    case "setup":
      if (!Array.isArray(scope.repertoireIds))
        throw new Error("Invalid setup batch");
      return scope.repertoireIds;
    default:
      throw new Error("Unknown practice cleanup scope");
  }
}

export async function deleteFixtureHistory(tx: TransactionSql, scope: Scope) {
  const owners = await fixtureOwners(tx);
  if (scope.kind === "tunes") {
    if (
      !Array.isArray(scope.tuneIds) ||
      scope.tuneIds.some((id) => typeof id !== "string" || !id)
    )
      throw new Error("Invalid tune selection");
    if (!scope.tuneIds.length) return;
  }
  if (
    scope.kind !== "setup" &&
    !owners.some(
      (u) =>
        u.userId === scope.user.userId &&
        u.email === scope.user.email &&
        u.repertoireId === scope.user.repertoireId
    )
  )
    throw new Error("Unknown fixture owner");

  const ownerIds =
    scope.kind === "setup" ? owners.map((u) => u.userId) : [scope.user.userId];
  const requested = requestedRepertoires(scope);
  const repertoireFilter =
    requested === null
      ? tx``
      : tx`AND repertoire_id = ANY(${requested}::uuid[])`;
  const rows = await tx`SELECT repertoire_id FROM public.repertoire
    WHERE user_ref = ANY(${ownerIds}::uuid[])
    ${repertoireFilter}
    ORDER BY repertoire_id FOR UPDATE`;
  if (requested !== null && requested.length !== rows.length)
    throw new Error("Unexpected fixture repertoire");
  if (!rows.length) return;
  const ids = rows.map((r) => r.repertoire_id);
  await tx`SELECT set_config('app.allow_practice_record_delete', 'on', true)`;
  const tuneFilter =
    scope.kind === "tunes"
      ? tx`AND tune_ref = ANY(${scope.tuneIds}::uuid[])`
      : tx``;
  await tx`DELETE FROM public.practice_record WHERE repertoire_ref = ANY(${ids}::uuid[])
    ${tuneFilter}`;
}

export function clearFixtureHistory(scope: Scope) {
  return withFixtureTransaction((tx) => deleteFixtureHistory(tx, scope));
}
