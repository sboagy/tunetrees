/** Read-only staging checks for app availability, sync and private media access. */
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const normalizePublicUrl = (value: string, name: string): string => {
  const trimmed = value.trim();
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  try {
    return new URL(withScheme).origin;
  } catch (err) {
    throw new Error(
      `Invalid ${name}: ${value}. ${err instanceof Error ? err.message : String(err)}`
    );
  }
};
const STAGING_BASE_URL = normalizePublicUrl(
  process.env.STAGING_BASE_URL ?? "https://staging.tunetrees-pwa.pages.dev",
  "STAGING_BASE_URL"
);
const WORKER_URL = normalizePublicUrl(
  process.env.VITE_WORKER_URL ?? "https://staging-api.tunetrees.com",
  "VITE_WORKER_URL"
);
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY;
const ALICE_PASSWORD = process.env.ALICE_TEST_PASSWORD;
const ALICE_EMAIL = "alice.test@tunetrees.test";

async function signInAsAlice() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !ALICE_PASSWORD) {
    throw new Error(
      "Missing staging Supabase URL, anon key, or ALICE_TEST_PASSWORD."
    );
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  });
  const { data, error } = await supabase.auth.signInWithPassword({
    email: ALICE_EMAIL,
    password: ALICE_PASSWORD,
  });

  if (error || !data.session?.access_token) {
    throw new Error(`Staging email/password sign-in failed: ${error?.message}`);
  }

  return data.session;
}

test.describe("STAGING-001: deployed staging smoke", () => {
  test("anonymous app shell and worker health are reachable", async ({
    request,
  }) => {
    const appShell = await request.get(STAGING_BASE_URL);
    expect(appShell.status()).toBe(200);
    const appHtml = await appShell.text();
    expect(appHtml).toContain('<main id="root"></main>');
    expect(appHtml).toContain('type="module"');

    const health = await request.get(`${WORKER_URL}/health`);
    expect(health.status()).toBe(200);
    expect(await health.text()).toBe("OK");
  });

  test("email/password token authenticates against sync worker via JWKS", async ({
    request,
  }) => {
    const { access_token: accessToken } = await signInAsAlice();

    const syncResponse = await request.post(`${WORKER_URL}/api/sync`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      data: {
        changes: [],
        lastSyncAt: new Date().toISOString(),
        pullTables: ["user_profile"],
        pageSize: 1,
      },
    });

    expect(syncResponse.status()).toBe(200);
    const body = (await syncResponse.json()) as { changes?: unknown[] };
    expect(Array.isArray(body.changes)).toBe(true);
  });

  test("staging media misses stay local and other owners are denied", async ({
    request,
  }) => {
    const { access_token, user } = await signInAsAlice();
    const headers = { Authorization: `Bearer ${access_token}` };
    const url = `${WORKER_URL}/api/media/view`;
    const params = { key: `users/${user.id}/notes/${crypto.randomUUID()}.txt` };
    const head = await request.head(url, { headers, params });
    expect(head.status()).toBe(404);
    expect(head.headers()["x-tunetrees-media"]).toBe("staging");
    expect(await head.text()).toBe("");
    const missing = await request.get(url, { headers, params });
    expect(missing.status()).toBe(404);
    const forbidden = await request.get(url, {
      headers,
      params: { key: `users/${crypto.randomUUID()}/notes/missing.txt` },
    });
    expect(forbidden.status()).toBe(403);
  });
});
