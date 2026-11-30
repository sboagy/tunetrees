import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reconnectByosProvider } from "@/lib/byos/provider-manager";

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  begin: vi.fn(),
}));
vi.mock("@/lib/byos/draft-store", () => ({
  captureReferenceDraft: mocks.capture,
  safeReturnPath: () => "/?tab=catalog",
}));
vi.mock("@/lib/byos/providers", () => ({
  createByosProviders: () => ({
    "google-drive": {
      isConfigured: () => true,
      beginAuthorization: mocks.begin,
    },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  mocks.capture.mockResolvedValue(undefined);
  mocks.begin.mockResolvedValue(undefined);
});
afterEach(() => sessionStorage.clear());

it("preserves the draft before starting an authorization-only reconnect", async () => {
  await reconnectByosProvider(
    { userId: "alice", getAppAccessToken: () => "app-session" },
    "google-drive"
  );
  expect(mocks.capture).toHaveBeenCalledOnce();
  expect(mocks.capture.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.begin.mock.invocationCallOrder[0]
  );
  expect(
    JSON.parse(sessionStorage.getItem("byos-oauth-return")!)
  ).toMatchObject({
    userId: "alice",
    providerId: "google-drive",
    reconnectOnly: true,
    returnPath: "/?tab=catalog",
  });
  expect(mocks.begin).toHaveBeenCalledWith(
    `${location.origin}/byos/callback?provider=google-drive`
  );
});

it("does not redirect when preserving the draft fails", async () => {
  mocks.capture.mockRejectedValueOnce(new Error("storage full"));
  await expect(
    reconnectByosProvider(
      { userId: "alice", getAppAccessToken: () => "app-session" },
      "google-drive"
    )
  ).rejects.toThrow("storage full");
  expect(mocks.begin).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("byos-oauth-return")).toBeNull();
});
