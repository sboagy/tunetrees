/** Verify the TuneTrees pull-only guard delegates authentication to oosync. */
import { afterEach, expect, it, vi } from "vitest";
import worker from "../../worker/src/handler";
import generated from "../../worker/src/index";

vi.mock("../../worker/src/index", () => ({
  default: {
    fetch: vi.fn(
      async (request: Request) =>
        new Response(await request.text(), { status: 202 })
    ),
  },
}));

afterEach(() => vi.clearAllMocks());

const upload = {
  changes: [{ table: "note", deleted: false }],
  is_anonymous: false,
};
const pull = { changes: [], pullTables: ["genre", "user_profile"] };

function sync(claim: unknown, body: unknown) {
  // Unsigned fixture. Only the generated Worker may decide authentication.
  const payload = btoa(
    JSON.stringify({ sub: "fixture", is_anonymous: claim })
  ).replaceAll("=", "");
  const request = new Request("https://worker.example.org/api/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer e30.${payload}.AA`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  }) as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>;
  return worker.fetch!(
    request,
    {
      SUPABASE_URL: "https://example.invalid",
      GOOGLE_CLIENT_SECRET: "fixture",
    },
    {} as ExecutionContext
  );
}

it.each([true, undefined, "false"])(
  "denies uploads without an explicit registered claim (%s)",
  async (claim) => {
    expect((await sync(claim, upload)).status).toBe(403);
    expect(generated.fetch).not.toHaveBeenCalled();
  }
);

it("forwards the complete anonymous pull for authentication", async () => {
  const response = await sync(true, pull);
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual(pull);
  expect(generated.fetch).toHaveBeenCalledWith(
    expect.any(Request),
    expect.objectContaining({ OOSYNC_RLS_ROLE: "tunetrees_sync" })
  );
});

it("passes a registered upload through without overriding an authentication failure", async () => {
  vi.mocked(generated.fetch).mockResolvedValueOnce(
    new Response(null, { status: 401 })
  );
  expect((await sync(false, upload)).status).toBe(401);
  expect(generated.fetch).toHaveBeenCalledOnce();
  expect(generated.fetch).toHaveBeenCalledWith(
    expect.any(Request),
    expect.objectContaining({ OOSYNC_RLS_ROLE: "tunetrees_sync" })
  );
});

it("rejects a malformed anonymous change list", async () => {
  expect((await sync(true, { changes: {} })).status).toBe(400);
  expect(generated.fetch).not.toHaveBeenCalled();
});
