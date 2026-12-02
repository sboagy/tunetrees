import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptJsonForSession } from "@/lib/byos/session-crypto";
import ByosCallback from "@/routes/byos/callback";

const mocks = vi.hoisted(() => ({
  complete: vi.fn(),
  ensureFolder: vi.fn(),
  save: vi.fn(),
  navigate: vi.fn(),
  openSettings: vi.fn(),
}));
vi.mock("@solidjs/router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("solid-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ openUserSettings: mocks.openSettings }),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "alice" }),
    localDb: () => ({}),
    session: () => ({ access_token: "app-session" }),
    loading: () => false,
  }),
}));
vi.mock("@/lib/byos/provider-manager", () => ({
  createByosProviderManager: () => ({
    completeAuthorization: mocks.complete,
    providers: { "google-drive": { ensureFolder: mocks.ensureFolder } },
  }),
}));
vi.mock("@/lib/byos/provider-selection", () => ({
  saveStorageConfig: mocks.save,
}));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  history.replaceState(
    {},
    "",
    "/byos/callback?provider=google-drive&code=code"
  );
  mocks.complete.mockResolvedValue("connected");
  mocks.ensureFolder.mockResolvedValue({ id: "folder", name: "Music" });
  mocks.save.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  history.replaceState({}, "", "/");
});

function setReturn(reconnectOnly: boolean) {
  sessionStorage.setItem(
    "byos-oauth-return",
    JSON.stringify({
      userId: "alice",
      providerId: "google-drive",
      folderName: "Music",
      returnPath: "/?tab=catalog",
      reconnectOnly,
      createdAt: Date.now(),
    })
  );
}

describe("storage OAuth callback", () => {
  it("reconnects an old provider without changing the saved destination", async () => {
    setReturn(true);
    const changed = vi.fn();
    window.addEventListener("byos-settings-changed", changed);
    render(() => <ByosCallback />);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    window.removeEventListener("byos-settings-changed", changed);
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(mocks.complete).toHaveBeenCalledWith(
      "google-drive",
      expect.any(URL),
      true
    );
    expect(mocks.ensureFolder).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.openSettings).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledOnce();
    expect(mocks.navigate).toHaveBeenCalledWith("/?tab=catalog", {
      replace: true,
    });
  });

  it("retains reconnect guidance when consent is cancelled", async () => {
    setReturn(true);
    mocks.complete.mockRejectedValueOnce(new Error("cancelled"));
    render(() => <ByosCallback />);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    expect(
      await decryptJsonForSession(
        sessionStorage.getItem("byos-reconnect-error")!
      )
    ).toEqual({
      userId: "alice",
      providerId: "google-drive",
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("still saves the selected destination during normal setup", async () => {
    setReturn(false);
    render(() => <ByosCallback />);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledOnce());
    expect(mocks.ensureFolder).toHaveBeenCalledWith("Music", undefined);
    expect(mocks.save).toHaveBeenCalledWith({}, "alice", {
      version: 1,
      providerId: "google-drive",
      folderId: "folder",
      folderName: "Music",
    });
    expect(mocks.openSettings).toHaveBeenCalledWith("storage-provider");
  });
});
