import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { putLocalRefreshToken } from "@/lib/byos/local-secret-store";
import { createByosProviders } from "@/lib/byos/providers";

vi.mock("@/lib/byos/local-secret-store", () => ({
  getLocalRefreshToken: vi.fn(),
  putLocalRefreshToken: vi.fn(),
  deleteLocalRefreshToken: vi.fn(),
}));
vi.mock("@/lib/byos/pkce", () => ({
  consumePkceTransaction: () => ({ codeVerifier: "verifier" }),
  createPkceTransaction: vi.fn(),
}));

const options = { userId: "alice", getAppAccessToken: () => "app-session" };
const callback = new URL("https://app.example/byos/callback?code=code");
const redirect = "https://app.example/byos/callback?provider=google-drive";
const request = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", request);
});
afterEach(() => vi.unstubAllGlobals());

describe("authorization-only reconnect", () => {
  it("does not claim success or overwrite credentials without a refresh token", async () => {
    request.mockResolvedValueOnce(
      Response.json({ token: { accessToken: "access-only" } })
    );
    await expect(
      createByosProviders(options)["google-drive"].completeAuthorization(
        callback,
        redirect,
        true
      )
    ).rejects.toThrow("did not provide a refresh token");
    expect(putLocalRefreshToken).not.toHaveBeenCalled();
  });

  it("persists the returned refresh token before reporting success", async () => {
    request.mockResolvedValueOnce(
      Response.json({
        token: { accessToken: "access", refreshToken: "new-refresh" },
      })
    );
    await expect(
      createByosProviders(options)["google-drive"].completeAuthorization(
        callback,
        redirect,
        true
      )
    ).resolves.toBe("connected");
    expect(putLocalRefreshToken).toHaveBeenCalledWith(
      "alice",
      "google-drive",
      "new-refresh"
    );
  });
});
