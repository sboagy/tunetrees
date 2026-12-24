/** Staging access requires a current Auth session before any downstream request. */
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../worker/src/handler";
import generated from "../../worker/src/index";

vi.mock("../../worker/src/index", () => ({
  default: { fetch: vi.fn(() => new Response("ok")) },
}));

const owner = "00000000-0000-4000-8000-000000000001";
const session = "00000000-0000-4000-8000-000000000002";

function request(
  method: string,
  route: string,
  sub = owner,
  sessionId = session
) {
  const token =
    "e30." +
    btoa(JSON.stringify({ sub, session_id: sessionId })).replaceAll("=", "") +
    ".AA";
  const url = new URL(route, "https://worker.example.org");
  const headers = new Headers();
  if (method === "POST") headers.set("Authorization", `Bearer ${token}`);
  else {
    url.searchParams.set("token", token);
    url.searchParams.set("key", `users/${sub}/file`);
  }
  return new Request(url.toString(), { method, headers }) as unknown as Request<
    unknown,
    IncomingRequestCfProperties<unknown>
  >;
}

function staging() {
  const bucket = { get: vi.fn(), head: vi.fn() };
  const fallback = { get: vi.fn(), head: vi.fn() };
  const env = {
    REQUIRE_LIVE_SESSION: "true",
    SUPABASE_URL: "https://stage.example.org",
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
    GOOGLE_CLIENT_SECRET: "fixture",
    TUNETREES_VAULT: bucket as unknown as R2Bucket,
    TUNETREES_PRODUCTION_VAULT: fallback as unknown as R2Bucket,
  };
  return { bucket, fallback, env };
}

describe("staging session checks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it.each([
    ["GET", "/api/media/view"],
    ["HEAD", "/api/media/view"],
    ["POST", "/api/media/upload"],
    ["POST", "/api/sync"],
    ["POST", "/api/byos/google/token"],
  ] as const)("rejects removed sessions for %s %s", async (method, path) => {
    const { bucket, fallback, env } = staging();
    const auth = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", auth);
    const response = await worker.fetch!(
      request(method, path),
      env,
      {} as ExecutionContext
    );
    expect(response.status).toBe(401);
    expect(auth).toHaveBeenCalledExactlyOnceWith(
      "https://stage.example.org/auth/v1/user",
      expect.anything()
    );
    for (const store of [bucket, fallback]) {
      expect(store.get).not.toHaveBeenCalled();
      expect(store.head).not.toHaveBeenCalled();
    }
    expect(generated.fetch).not.toHaveBeenCalled();
  });
  it.each([owner, "00000000-0000-4000-8000-000000000003"])(
    "allows a fresh login for retained or newly registered account %s",
    async (id) => {
      const { env } = staging();
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id })));
      const response = await worker.fetch!(
        request("POST", "/api/sync", id),
        env,
        {} as ExecutionContext
      );
      expect(response.status).toBe(200);
      expect(generated.fetch).toHaveBeenCalledOnce();
    }
  );
  it("rejects Auth redirects without forwarding credentials", async () => {
    const { env } = staging();
    const auth = vi
      .fn()
      .mockResolvedValue(
        Response.json(
          { id: owner },
          { status: 302, headers: { Location: "https://other.example.org/" } }
        )
      );
    vi.stubGlobal("fetch", auth);
    const response = await worker.fetch!(
      request("POST", "/api/sync"),
      env,
      {} as ExecutionContext
    );
    expect(auth).toHaveBeenCalledExactlyOnceWith(
      "https://stage.example.org/auth/v1/user",
      expect.objectContaining({ redirect: "manual" })
    );
    expect(response.status).toBe(401);
    expect(generated.fetch).not.toHaveBeenCalled();
  });
  it("rejects a ban even when Auth still returns the account", async () => {
    const { env } = staging();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ id: owner, banned_until: "9999-01-01T00:00:00Z" })
        )
    );
    const response = await worker.fetch!(
      request("POST", "/api/sync"),
      env,
      {} as ExecutionContext
    );
    expect(response.status).toBe(401);
  });
  it("rejects the nil UUID that Supabase treats as no session", async () => {
    const { env } = staging();
    const auth = vi.fn().mockResolvedValue(Response.json({ id: owner }));
    vi.stubGlobal("fetch", auth);
    const response = await worker.fetch!(
      request(
        "POST",
        "/api/sync",
        owner,
        "00000000-0000-0000-0000-000000000000"
      ),
      env,
      {} as ExecutionContext
    );
    expect(response.status).toBe(401);
    expect(auth).not.toHaveBeenCalled();
  });
  it("rejects a token without a valid session ID", async () => {
    const { env } = staging();
    const auth = vi.fn();
    vi.stubGlobal("fetch", auth);
    const response = await worker.fetch!(
      request("POST", "/api/sync", owner, ""),
      env,
      {} as ExecutionContext
    );
    expect(response.status).toBe(401);
    expect(auth).not.toHaveBeenCalled();
  });
});
