/** Local Supabase only. Reapply after a fresh stack or role recreation. */
import postgres from "postgres";

const db = postgres("postgresql://postgres:postgres@127.0.0.1:54322/postgres", {
  max: 1,
  prepare: false,
  connect_timeout: 5,
});
try {
  await db`grant tunetrees_sync to postgres with inherit false, set true`;
} finally {
  await db.end();
}
