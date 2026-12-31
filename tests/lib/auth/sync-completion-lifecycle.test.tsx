/**
 * Exercise provider startup, sync completion and teardown. Check when
 * a download is complete enough to mark the local database ready.
 */

import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { BrowserSqliteMigrationBlockedError } from "oosync/runtime/browser-sqlite";
import { createSignal, type ParentProps, useContext } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnsavedAudioPosition } from "@/lib/media/audio-save-lifetime";
import {
  type AuthState,
  TTAuthContext,
  TTAuthProvider,
} from "../../../src/lib/auth/TTAuthProvider";
import { diagnostics, expectConsole } from "../../helpers/expected-console";

type TestUser = {
  id: string;
  email?: string;
  is_anonymous: boolean;
  app_metadata?: Record<string, unknown>;
  user_metadata: Record<string, string>;
};
type Completion = {
  scoped?: boolean;
  rowSync?: {
    held: string[];
    legacyComplete: boolean;
    incompleteBaseline: boolean;
  };
  success: boolean;
  errors: string[];
  affectedTables: string[];
};
type WorkerConfig = {
  notifyError: (message: string) => void;
  onSyncComplete: (result: Completion) => Promise<void>;
  requestOverridesProvider: () => Promise<unknown>;
};
const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  signInWithPassword: vi.fn(),
  auth: {
    user: (): TestUser | null => null,
    session: () => null,
    loading: () => false,
    isAnonymous: () => false,
    signOut: vi.fn(),
  },
  initialize: vi.fn(),
  close: vi.fn(),
  persist: vi.fn(),
  clear: vi.fn(),
  discardBlocked: vi.fn(),
  autoCleanup: vi.fn(),
  selectRows: vi.fn(),
  insert: vi.fn(),
  repair: vi.fn(),
  genreOverrides: vi.fn(),
  start: vi.fn(),
  snapshot: vi.fn(),
  selected: vi.fn(),
  required: vi.fn(),
  upsert: vi.fn(),
  purge: vi.fn(),
  stop: vi.fn(),
  destroy: vi.fn(),
  down: vi.fn(),
  up: vi.fn(),
}));
vi.mock("solid-sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("../../../src/lib/db/discard-blocked-database", () => ({
  discardBlockedDatabase: mocks.discardBlocked,
}));
vi.mock("@rhizome/core", () => ({
  AuthProvider: (props: ParentProps) => props.children,
  useAuth: () => mocks.auth,
}));
vi.mock("../../../src/lib/db/client-sqlite", () => ({
  initializeDb: mocks.initialize,
  closeDb: mocks.close,
  persistDb: mocks.persist,
  clearDb: mocks.clear,
  getSqliteInstance: async () => null,
  setupAutoPersist: () => mocks.autoCleanup,
}));
vi.mock("../../../src/lib/supabase/client", () => ({
  supabase: { auth: { signInWithPassword: mocks.signInWithPassword } },
}));
vi.mock("../../../src/lib/sync", () => ({
  clearOldOutboxItems: async () => {},
  ensureSyncRuntimeConfigured: () => {},
  SyncInProgressError: class extends Error {},
}));
vi.mock("@oosync/sync", () => ({ startSyncWorker: mocks.start }));
vi.mock("../../../src/lib/diagnostics/sync-baseline", () => ({
  captureSyncBaselineSnapshot: mocks.snapshot,
  markSyncBaselineEvent: () => {},
  installSyncBaselineFetchDiagnostics: () => {},
}));
vi.mock("../../../src/lib/sync/genre-filter", () => ({
  repairPendingMediaAssetSyncState: mocks.repair,
  repairPendingSetlistSyncState: async () => ({}),
  buildGenreFilterOverrides: mocks.genreOverrides,
}));
vi.mock("../../../src/lib/db/queries/user-genre-selection", () => ({
  getUserGenreSelection: mocks.selected,
  getRequiredGenreIdsForUser: mocks.required,
  getUserRepertoireStats: async () => ({
    repertoireCount: 1,
    repertoireTuneCount: 1,
  }),
  getRepertoireGenreDefaultsForUser: async () => [],
  getRepertoireTuneGenreIdsForUser: async () => [],
  upsertUserGenreSelection: mocks.upsert,
  purgeLocalCatalogForGenres: mocks.purge,
}));
vi.mock("../../../src/lib/db/queries/genres", () => ({
  getAllGenres: async () => [],
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const user: TestUser = {
  id: "owner-a",
  is_anonymous: false,
  user_metadata: {},
};
const result: Completion = { success: true, errors: [], affectedTables: [] };
let setUser: (value: TestUser | null) => void;
let state: AuthState;
let workerConfig: WorkerConfig;
let service: {
  getLastSyncDownTimestamp: () => string | null;
  getLastSyncMode: () => string;
  destroy: typeof mocks.destroy;
  startAutoSync: () => void;
  syncDown: typeof mocks.down;
  forceFullSyncDown: typeof mocks.down;
  syncUp: typeof mocks.up;
  syncing: boolean;
};
let db: object;
function mount() {
  function Probe() {
    const context = useContext(TTAuthContext);
    if (!context) throw new Error("Missing auth context");
    state = context;
    return null;
  }
  return render(() => (
    <TTAuthProvider>
      <Probe />
    </TTAuthProvider>
  ));
}
async function started() {
  await waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  const [getUser, updateUser] = createSignal<TestUser | null>(user);
  mocks.auth.user = getUser;
  setUser = updateUser;
  db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: mocks.selectRows }) }),
    }),
    insert: () => ({ values: mocks.insert }),
    all: () => [],
  };
  mocks.initialize.mockResolvedValue(db);
  mocks.selectRows.mockResolvedValue([]); // New profile keeps initial sync pending.
  mocks.insert.mockResolvedValue(undefined);
  mocks.down.mockResolvedValue(result);
  mocks.up.mockResolvedValue(result);
  mocks.repair.mockResolvedValue({});
  mocks.genreOverrides.mockReset().mockResolvedValue({});
  mocks.snapshot.mockResolvedValue(undefined);
  mocks.close.mockResolvedValue(undefined);
  mocks.clear.mockResolvedValue(undefined);
  mocks.persist.mockResolvedValue(undefined);
  mocks.destroy.mockResolvedValue(undefined);
  mocks.selected.mockResolvedValue([]);
  mocks.required.mockResolvedValue([]);
  mocks.upsert.mockResolvedValue(undefined);
  mocks.purge.mockResolvedValue({ tuneIds: [] });
  service = {
    getLastSyncDownTimestamp: () => null,
    getLastSyncMode: () => "full",
    destroy: mocks.destroy,
    startAutoSync: vi.fn(),
    syncDown: mocks.down,
    forceFullSyncDown: mocks.down,
    syncUp: mocks.up,
    syncing: false,
  };
  mocks.start.mockImplementation((_db: unknown, config: WorkerConfig) => {
    workerConfig = config;
    return { service, stop: mocks.stop };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("provider sync completion lifetime", () => {
  it("drains a player already unmounted when the session changes and refuses stale writes", async () => {
    mount();
    await started();
    const oldDb = state.localDb()!;
    const disk = deferred<void>();
    const freeze = vi.fn(() => () => disk.promise);
    const registration = state.registerAudioSave(
      oldDb,
      user.id,
      "track",
      freeze
    )!;
    const retiringWorker = workerConfig;
    const saved = registration.finish(); // MainLayout disposes before the auth effect.
    setUser(null);
    setUser({ ...user, id: "second" });
    expect(state.localDb()).toBeNull();
    expect(
      state.registerAudioSave(oldDb, "second", "track", freeze)
    ).toBeNull();
    expect(registration.canWrite()).toBe(true);
    expect(mocks.stop).toHaveBeenCalledOnce();
    retiringWorker.notifyError("Outgoing sync failed");
    expect(mocks.toastError).not.toHaveBeenCalled();
    await expect(retiringWorker.requestOverridesProvider()).rejects.toThrow(
      "Sync owner changed"
    );
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(mocks.initialize).toHaveBeenCalledOnce();
    disk.resolve();
    await saved;
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    expect(freeze).toHaveBeenCalledOnce();
    expect(registration.canWrite()).toBe(false);
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("captures once before overlapping explicit and reactive logout and shares the save", async () => {
    mount();
    await started();
    const disk = deferred<void>();
    const freeze = vi.fn(() => () => disk.promise);
    const registration = state.registerAudioSave(
      state.localDb()!,
      user.id,
      "track",
      freeze
    )!;
    const logout = state.signOut();
    expect(freeze).toHaveBeenCalledOnce();
    setUser(null);
    const unmount = registration.finish();
    expect(mocks.stop).toHaveBeenCalledOnce();
    disk.resolve();
    await Promise.all([logout, unmount]);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(freeze).toHaveBeenCalledOnce();
  });

  it("reports a rolled-back position once and permits a direct account switch", async () => {
    mount();
    await started();
    const oldDb = state.localDb()!;
    const checkpoint = vi.fn(async () => {
      throw new UnsavedAudioPosition("position lost");
    });
    state.registerAudioSave(oldDb, user.id, "track", () => checkpoint);
    setUser({ ...user, id: "second" });
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn’t save your audio position."
    );
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.persist).toHaveBeenCalled();
    expect(checkpoint).toHaveBeenCalledOnce();
    expect(
      state.registerAudioSave(oldDb, user.id, "track", () => checkpoint)
    ).toBeNull();
  });

  it("keeps a failed durability check for retry before opening the next account", async () => {
    mount();
    await started();
    const checkpoint = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("snapshot unavailable"))
      .mockResolvedValue(undefined);
    const freeze = vi.fn(() => checkpoint);
    state.registerAudioSave(state.localDb()!, user.id, "track", freeze);
    await expect(state.signOut()).rejects.toThrow("snapshot unavailable");
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(mocks.toastError).not.toHaveBeenCalled();
    setUser({ ...user, id: "second" });
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    expect(checkpoint).toHaveBeenCalledTimes(2);
    expect(freeze).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("retries a failed direct handoff on a renewed sign-in for the same account", async () => {
    mount();
    await started();
    const save = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk unavailable"))
      .mockResolvedValue(undefined);
    state.registerAudioSave(state.localDb()!, user.id, "track", () => save);
    expectConsole(
      "error",
      "[TTAuthProvider] Previous database shutdown failed:",
      expect.objectContaining({ message: "disk unavailable" })
    );
    const second = { ...user, id: "second" };
    const replacementDb = { ...db };
    mocks.initialize.mockResolvedValueOnce(replacementDb);
    setUser(second);
    await waitFor(() =>
      expect(diagnostics.actual).toContainEqual(
        expect.objectContaining({
          args: [
            "[TTAuthProvider] Previous database shutdown failed:",
            expect.objectContaining({ message: "disk unavailable" }),
          ],
        })
      )
    );
    expect(state.localDb()).toBeNull();
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: second },
      error: null,
    });
    expect(await state.signIn("second@example.test", "password")).toEqual({
      error: null,
    });
    await waitFor(() => expect(state.localDb()).toBe(replacementDb));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("uses one password retry after a pending handoff fails, then offers manual recovery", async () => {
    mount();
    await started();
    const first = deferred<void>();
    const failure = new Error("disk unavailable");
    const save = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(undefined);
    state.registerAudioSave(state.localDb()!, user.id, "track", () => save);
    expectConsole(
      "error",
      "[TTAuthProvider] Previous database shutdown failed:",
      failure
    );
    expectConsole(
      "error",
      "[TTAuthProvider] Previous database shutdown failed:",
      failure
    );
    const second = { ...user, id: "second" };
    const replacement = { ...db };
    mocks.initialize.mockResolvedValueOnce(replacement);
    setUser(second);
    mocks.signInWithPassword.mockResolvedValueOnce({
      data: { user: second },
      error: null,
    });
    await state.signIn("second@example.test", "password");
    first.reject(failure);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    const retry = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Retry",
    });
    await waitFor(() => expect(retry.disabled).toBe(false));
    expect(state.localDb()).toBeNull();
    retry.click();
    await waitFor(() => expect(state.localDb()).toBe(replacement));
    expect(save).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("retries the detached recording before a fresh read of the same reference", async () => {
    mount();
    await started();
    const db = state.localDb()!;
    const save = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk unavailable"))
      .mockResolvedValue(undefined);
    const freeze = vi.fn(() => save);
    const registration = state.registerAudioSave(db, user.id, "track", freeze)!;
    await expect(registration.finish()).rejects.toThrow("disk unavailable");
    await state.retryDetachedAudioSave(db, "other");
    expect(save).toHaveBeenCalledOnce();
    await state.retryDetachedAudioSave(db, "track");
    expect(save).toHaveBeenCalledTimes(2);
    expect(freeze).toHaveBeenCalledOnce();
    expect(registration.canWrite()).toBe(false);
  });

  it("keeps SQLite open for retry if the remaining database cannot be persisted after a position loss", async () => {
    mount();
    await started();
    state.registerAudioSave(
      state.localDb()!,
      user.id,
      "track",
      () => async () => {
        throw new UnsavedAudioPosition("position lost");
      }
    );
    mocks.persist.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(state.signOut()).rejects.toThrow("disk unavailable");
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.auth.signOut).toHaveBeenCalledOnce();
    await state.signOut();
    expect(mocks.toastError).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("restores the same database and retains a failed player save when reset aborts", async () => {
    mount();
    await started();
    const originalDb = state.localDb()!;
    const failure = new Error("disk unavailable");
    const save = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(undefined);
    state.registerAudioSave(originalDb, user.id, "track", () => save);
    expectConsole(
      "error",
      "❌ [ForceCleanLocalReset] Local reset failed:",
      failure
    );
    await expect(state.forceCleanLocalReset()).rejects.toBe(failure);
    expect(state.localDb()).toBe(originalDb);
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledTimes(2);
    expect(
      state.registerAudioSave(
        originalDb,
        user.id,
        "other",
        () => async () => {}
      )
    ).toBeTruthy();
    await state.retryDetachedAudioSave(originalDb, "track");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "restores the intact database after sync teardown fails (player failure %s)",
    async (playerFails) => {
      mount();
      await started();
      const original = state.localDb()!;
      const failure = new Error("subscription cleanup failed");
      const save = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      if (playerFails) save.mockRejectedValueOnce(new Error("save failed"));
      state.registerAudioSave(original, user.id, "track", () => save);
      mocks.destroy.mockRejectedValueOnce(failure);
      expectConsole(
        "error",
        "❌ [ForceCleanLocalReset] Local reset failed:",
        failure
      );
      await expect(state.forceCleanLocalReset()).rejects.toBe(failure);
      expect(state.localDb()).toBe(original);
      expect(
        state.registerAudioSave(
          original,
          user.id,
          "other",
          () => async () => {}
        )
      ).toBeTruthy();
      expect(mocks.clear).not.toHaveBeenCalled();
      expect(mocks.start).toHaveBeenCalledOnce();
      await state.forceCleanLocalReset();
      expect(mocks.destroy).toHaveBeenCalledTimes(2);
      expect(mocks.clear).toHaveBeenCalledOnce();
    }
  );

  it("allows a clean position loss during account switch while reset is waiting for the same save", async () => {
    mount();
    await started();
    const disk = deferred<void>();
    const save = vi.fn(() => disk.promise);
    state.registerAudioSave(state.localDb()!, user.id, "track", () => save);
    const failure = new UnsavedAudioPosition("position lost");
    expectConsole(
      "error",
      "❌ [ForceCleanLocalReset] Local reset failed:",
      failure
    );
    const reset = expect(state.forceCleanLocalReset()).rejects.toBe(failure);
    setUser({ ...user, id: "second" });
    disk.reject(failure);
    await reset;
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenCalledOnce();
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(
      "Couldn’t save your audio position."
    );
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("shares the frozen snapshot between reset and a superseding logout", async () => {
    mount();
    await started();
    const disk = deferred<void>();
    const save = vi.fn(() => disk.promise);
    state.registerAudioSave(state.localDb()!, user.id, "track", () => save);
    expectConsole(
      "error",
      "❌ [ForceCleanLocalReset] Local reset failed:",
      expect.objectContaining({
        message: "Local reset did not run because the active session changed",
      })
    );
    const reset = expect(state.forceCleanLocalReset()).rejects.toThrow(
      "active session changed"
    );
    const logout = state.signOut();
    expect(save).toHaveBeenCalledOnce();
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(mocks.clear).not.toHaveBeenCalled();
    disk.resolve();
    await Promise.all([reset, logout]);
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("drains sync before closing SQLite and revoking credentials", async () => {
    mount();
    await started();
    const gate = deferred<void>();
    mocks.destroy.mockReturnValueOnce(gate.promise);
    const pending = state.signOut();
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.auth.signOut).not.toHaveBeenCalled();
    expect(state.localDb()).toBeNull();
    gate.resolve();
    await pending;
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.auth.signOut).toHaveBeenCalledOnce();
  });

  it("finishes an admitted request for the same account while sign-out drains its service", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    const filters = deferred<Record<string, never>>();
    const retiringWorker = workerConfig;
    mocks.genreOverrides.mockReturnValueOnce(filters.promise);
    const request = retiringWorker.requestOverridesProvider();
    await waitFor(() => expect(mocks.genreOverrides).toHaveBeenCalledOnce());
    mocks.destroy.mockImplementationOnce(async () => {
      await request;
    });
    const logout = state.signOut();
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    expect(state.localDb()).toBeNull();
    expect(mocks.auth.signOut).not.toHaveBeenCalled();
    filters.resolve({});
    await expect(request).resolves.toEqual({});
    await logout;
    await expect(retiringWorker.requestOverridesProvider()).rejects.toThrow(
      "Sync owner changed"
    );
  });

  it("waits for sign-out cleanup before initializing a replacement account", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    const filters = deferred<Record<string, never>>();
    mocks.genreOverrides.mockReturnValueOnce(filters.promise);
    const request = workerConfig.requestOverridesProvider();
    await waitFor(() => expect(mocks.genreOverrides).toHaveBeenCalledOnce());
    const gate = deferred<void>();
    mocks.destroy.mockReturnValueOnce(gate.promise);
    setUser(null);
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    setUser({ ...user, id: "replacement" });
    filters.resolve({});
    await expect(request).rejects.toThrow("Sync owner changed");
    expect(mocks.initialize).toHaveBeenCalledOnce();
    expect(mocks.close).not.toHaveBeenCalled();
    gate.resolve();
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(2));
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.initialize).toHaveBeenLastCalledWith("replacement");
  });

  it("does not close SQLite when sync teardown fails", async () => {
    mount();
    await started();
    mocks.destroy.mockRejectedValueOnce(new Error("teardown failed"));
    await expect(state.signOut()).rejects.toThrow("teardown failed");
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.auth.signOut).toHaveBeenCalledOnce();
    await state.signOut();
    expect(mocks.destroy).toHaveBeenCalledTimes(2);
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("restores the authenticated database when credential revocation fails", async () => {
    mount();
    await started();
    mocks.auth.signOut.mockRejectedValueOnce(new Error("revocation failed"));
    await expect(state.signOut()).rejects.toThrow("revocation failed");
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    expect(state.localDb()).toBe(db);
  });

  it("retries a failed database close without losing the shutdown guarantee", async () => {
    mount();
    await started();
    mocks.close.mockRejectedValueOnce(new Error("close failed"));
    await expect(state.signOut()).rejects.toThrow("close failed");
    await state.signOut();
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledTimes(2);
  });

  it("propagates a genre lookup failure and retries the initial filter on the next operation", async () => {
    expectConsole(
      "error",
      "[TTAuthProvider] Failed to build sync overrides:",
      expect.objectContaining({ message: "Genre lookup: HTTP 502" })
    );
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    const failure = new Error("Genre lookup: HTTP 502");
    mocks.genreOverrides.mockRejectedValueOnce(failure);
    await expect(workerConfig.requestOverridesProvider()).rejects.toBe(failure);
    const overrides = { collectionsOverride: { selectedGenres: ["ITRAD"] } };
    mocks.genreOverrides.mockResolvedValueOnce(overrides);
    await expect(workerConfig.requestOverridesProvider()).resolves.toEqual(
      overrides
    );
    expect(mocks.genreOverrides).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isInitialSync: true,
        userId: user.id,
      })
    );
  });

  it("reports a failed startup attempt but waits for recovery to reconcile the catalog", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mount();
    await started();
    const version = state.remoteSyncDownCompletionVersion();
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["Genre lookup: HTTP 502"],
    });
    expect(state.practiceStartupSync()).toBe("failed");
    expect(state.initialSyncComplete()).toBe(false);
    expect(state.remoteSyncDownCompletionVersion()).toBe(version);
    expect(mocks.selected).not.toHaveBeenCalled();

    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    await workerConfig.onSyncComplete(result);
    expect(state.initialSyncComplete()).toBe(true);
    expect(state.remoteSyncDownCompletionVersion()).toBe(version + 1);
    expect(mocks.selected).toHaveBeenCalledOnce();
    expect(state.practiceStartupSync()).toBe("ready");
  });

  it("releases cached anonymous data when startup retries defer until online", async () => {
    setUser({ ...user, app_metadata: { is_anonymous: true } });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    // The service waits for connectivity without notifying retry exhaustion.
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["Failed to fetch"],
    });
    expect(state.localDb()).toBe(db);
    expect(state.initialSyncComplete()).toBe(true);
    expect(state.practiceStartupSync()).toBe("failed");
  });

  it("ends loading after startup retries run out without reconciling an empty catalog", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mount();
    await started();
    const version = state.remoteSyncDownCompletionVersion();
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["Profile lookup timed out."],
    });
    workerConfig.notifyError("Failed to sync data from server on startup.");
    expect(state.initialSyncComplete()).toBe(true);
    expect(state.remoteSyncDownCompletionVersion()).toBe(version + 1);
    expect(state.practiceStartupSync()).toBe("failed");
    expect(mocks.selected).not.toHaveBeenCalled();
  });

  it("keeps practice edits locked until this database has a complete sync", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    expect(state.practiceStartupSync()).toBe("pending");
    await workerConfig.onSyncComplete({ ...result, scoped: true });
    expect(state.practiceStartupSync()).toBe("pending");
    const failed = {
      ...result,
      success: false,
      errors: ["network unavailable"],
    };
    await workerConfig.onSyncComplete(failed);
    expect(state.practiceStartupSync()).toBe("failed");
    await workerConfig.onSyncComplete({
      ...result,
      rowSync: {
        held: ["daily_practice_queue"],
        legacyComplete: true,
        incompleteBaseline: true,
      },
    });
    expect(state.practiceStartupSync()).toBe("failed");
    await workerConfig.onSyncComplete({
      ...result,
      rowSync: { held: [], legacyComplete: false, incompleteBaseline: false },
    });
    expect(state.practiceStartupSync()).toBe("failed");
    await workerConfig.onSyncComplete(result);
    expect(state.practiceStartupSync()).toBe("ready");
    await workerConfig.onSyncComplete(failed);
    expect(state.practiceStartupSync()).toBe("ready");
  });

  it("restores automatic sync on a successful startup retry for this database", async () => {
    mount();
    await started();
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["network unavailable"],
    });
    await state.forceSyncDown({ full: true, tables: ["genre"] });
    expect(service.startAutoSync).not.toHaveBeenCalled();
    mocks.down.mockImplementationOnce(async () => {
      await workerConfig.onSyncComplete(result);
      return result;
    });
    await state.forceSyncDown();
    expect(state.practiceStartupSync()).toBe("ready");
    expect(service.startAutoSync).toHaveBeenCalledOnce();
    await state.forceSyncDown();
    expect(service.startAutoSync).toHaveBeenCalledOnce();
  });

  it("does not restart automatic sync after the retry owner signs out", async () => {
    mount();
    await started();
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["network unavailable"],
    });
    const gate = deferred<Completion>();
    mocks.down.mockReturnValueOnce(gate.promise);
    const pending = state.forceSyncDown();
    setUser(null);
    await waitFor(() => expect(state.localDb()).toBeNull());
    gate.resolve(result);
    await pending;
    expect(service.startAutoSync).not.toHaveBeenCalled();
  });

  it("requires a new practice sync after changing database owners", async () => {
    mount();
    await started();
    const previous = workerConfig;
    await previous.onSyncComplete(result);
    expect(state.practiceStartupSync()).toBe("ready");
    setUser(null);
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
    mocks.initialize.mockResolvedValue({ ...db });
    setUser({ ...user, id: "owner-b" });
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(2));
    await previous.onSyncComplete(result);
    expect(state.practiceStartupSync()).toBe("pending");
    await workerConfig.onSyncComplete(result);
    expect(state.practiceStartupSync()).toBe("ready");
  });

  it("clears recovery after full upload/download followed by incremental download", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    localStorage.setItem("TT_UPGRADE_FULL_PULL_owner-a", "generation-a");
    await workerConfig.requestOverridesProvider();
    service.getLastSyncDownTimestamp = () => "2026-11-16T12:00:00Z";
    await workerConfig.requestOverridesProvider();
    await workerConfig.onSyncComplete(result);
    expect(localStorage.getItem("TT_UPGRADE_FULL_PULL_owner-a")).toBeNull();
  });

  it("waits for a first baseline and finishes the same generation on incremental retry with an established hold", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    const marker = "TT_UPGRADE_FULL_PULL_owner-a";
    localStorage.setItem(marker, "generation-a");
    await workerConfig.requestOverridesProvider();
    service.getLastSyncDownTimestamp = () => "2026-11-16T12:00:00Z";
    const held = { held: ["table_transient_data"], legacyComplete: true };
    await workerConfig.onSyncComplete({
      ...result,
      rowSync: { ...held, incompleteBaseline: true },
    });
    expect(localStorage.getItem(marker)).toBe("generation-a");
    await workerConfig.requestOverridesProvider();
    await workerConfig.onSyncComplete({
      ...result,
      rowSync: { ...held, incompleteBaseline: false },
    });
    expect(localStorage.getItem(marker)).toBeNull();
  });

  it("does not clear a newer recovery generation after the first full pull", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    localStorage.setItem("TT_UPGRADE_FULL_PULL_owner-a", "generation-a");
    await workerConfig.requestOverridesProvider();
    service.getLastSyncDownTimestamp = () => "2026-11-16T12:00:00Z";
    localStorage.setItem("TT_UPGRADE_FULL_PULL_owner-a", "generation-b");
    await workerConfig.requestOverridesProvider();
    await workerConfig.onSyncComplete(result);
    expect(localStorage.getItem("TT_UPGRADE_FULL_PULL_owner-a")).toBe(
      "generation-b"
    );
  });

  it("does not reuse a failed operation's full-pull metadata on later completion", async () => {
    setUser({ ...user, email: "owner-a@example.test" });
    mocks.selectRows.mockResolvedValue([{ id: user.id }]);
    mount();
    await started();
    localStorage.setItem("TT_UPGRADE_FULL_PULL_owner-a", "generation-a");
    await workerConfig.requestOverridesProvider();
    service.getLastSyncDownTimestamp = () => "2026-11-16T12:00:00Z";
    await workerConfig.onSyncComplete({
      ...result,
      success: false,
      errors: ["failed"],
    });
    await workerConfig.requestOverridesProvider();
    await workerConfig.onSyncComplete(result);
    expect(localStorage.getItem("TT_UPGRADE_FULL_PULL_owner-a")).toBe(
      "generation-a"
    );
  });

  it("initializes an injected local test user without an auth session or worker", async () => {
    setUser(null);
    mount();
    await state.signInAnonymously("injected-test-user");
    expect(state.localDb()).toBe(db);
    expect(state.userIdInt()).toBe("injected-test-user");
    expect(state.initialSyncComplete()).toBe(true);
    expect(state.practiceStartupSync()).toBe("ready");
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("does not publish an injected database after unmount", async () => {
    setUser(null);
    const gate = deferred<object>();
    mocks.initialize.mockReturnValueOnce(gate.promise);
    const view = mount();
    const pending = state.signInAnonymously("injected-test-user");
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledOnce());
    view.unmount();
    gate.resolve(db);
    await pending;
    expect(state.localDb()).toBeNull();
  });

  it("allows real sign-in to supersede a shared pending injected initialization", async () => {
    setUser(null);
    const gate = deferred<object>();
    // Match the runtime: all calls while initialization is pending share one DB.
    let runtimePending = true;
    mocks.initialize.mockImplementation(() =>
      runtimePending ? gate.promise : Promise.resolve(db)
    );
    mount();
    const pending = state.signInAnonymously("injected-test-user");
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledOnce());
    setUser(user);
    await Promise.resolve();
    expect(mocks.initialize).toHaveBeenCalledOnce();
    runtimePending = false;
    gate.resolve({ stale: true });
    await pending;
    await started();
    expect(mocks.initialize).toHaveBeenLastCalledWith(user.id);
    expect(state.localDb()).toBe(db);
  });

  it("abandons a waiting sign-in after sign-out during injected initialization", async () => {
    setUser(null);
    const gate = deferred<object>();
    mocks.initialize.mockReturnValueOnce(gate.promise);
    mount();
    const pending = state.signInAnonymously("injected-test-user");
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledOnce());
    setUser(user);
    setUser(null);
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
    gate.resolve({ stale: true });
    await pending;
    await Promise.resolve();
    expect(mocks.initialize).toHaveBeenCalledOnce();
    expect(state.localDb()).toBeNull();
  });

  it("does not clear a replacement user's database after reset teardown", async () => {
    expectConsole(
      "error",
      "❌ [ForceCleanLocalReset] Local reset failed:",
      expect.objectContaining({
        message: "Local reset did not run because the active session changed",
      })
    );
    mount();
    await started();
    const gate = deferred<void>();
    mocks.destroy.mockReturnValueOnce(gate.promise);
    const reset = state.forceCleanLocalReset();
    const rejected = expect(reset).rejects.toThrow("Local reset did not run");
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    setUser(null);
    expect(mocks.close).not.toHaveBeenCalled();
    const replacementDb = { ...db };
    mocks.initialize.mockResolvedValue(replacementDb);
    setUser({ ...user, id: "owner-b" });
    expect(mocks.initialize).toHaveBeenCalledOnce();
    gate.resolve();
    await waitFor(() => expect(state.localDb()).toBe(replacementDb));
    await rejected;
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(state.localDb()).toBe(replacementDb);
  });

  it("does not start a service after unmount during startup repairs", async () => {
    const gate = deferred<object>();
    mocks.repair.mockReturnValueOnce(gate.promise);
    const view = mount();
    await waitFor(() => expect(mocks.repair).toHaveBeenCalledOnce());
    view.unmount();
    gate.resolve({});
    await gate.promise;
    await Promise.resolve();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("does not start a service after sign-out during startup repairs", async () => {
    const gate = deferred<object>();
    mocks.repair.mockReturnValueOnce(gate.promise);
    mount();
    await waitFor(() => expect(mocks.repair).toHaveBeenCalledOnce());
    setUser(null);
    await waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
    gate.resolve({});
    await gate.promise;
    await Promise.resolve();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("does not publish a database after unmount during initialization", async () => {
    const gate = deferred<object>();
    mocks.initialize.mockReturnValueOnce(gate.promise);
    const view = mount();
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledOnce());
    view.unmount();
    gate.resolve(db);
    await gate.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(state.localDb()).toBeNull();
  });

  it("does not publish the old startup after a reset starts a replacement", async () => {
    const gate = deferred<object>();
    mocks.repair.mockReturnValueOnce(gate.promise);
    mount();
    await waitFor(() => expect(mocks.repair).toHaveBeenCalledOnce());
    await state.forceCleanLocalReset();
    gate.resolve({});
    await gate.promise;
    await Promise.resolve();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it("accepts the first completion queued while the service is created", async () => {
    const completed = deferred<void>();
    mocks.start.mockImplementation((_db: unknown, config: WorkerConfig) => {
      queueMicrotask(() => {
        void config.onSyncComplete(result).then(() => completed.resolve());
      });
      return { service, stop: mocks.stop };
    });
    mount();
    await completed.promise;
    expect(state.initialSyncComplete()).toBe(true);
  });

  it("does not restore a signed-out user's identity after profile lookup resumes", async () => {
    mount();
    await started();
    const gate = deferred<{ id: string }[]>();
    mocks.selectRows.mockReturnValueOnce(gate.promise);
    const completion = workerConfig.onSyncComplete(result);
    await waitFor(() => expect(mocks.selectRows).toHaveBeenCalledTimes(2));
    setUser(null);
    await waitFor(() => expect(state.localDb()).toBeNull());
    gate.resolve([{ id: user.id }]);
    await completion;
    expect(state.userIdInt()).toBeNull();
  });

  it("does not mark initial sync complete after sign-out during reconciliation", async () => {
    mount();
    await started();
    const gate = deferred<string[]>();
    mocks.selected.mockReturnValueOnce(gate.promise);
    const completion = workerConfig.onSyncComplete(result);
    await waitFor(() => expect(mocks.selected).toHaveBeenCalledOnce());
    setUser(null);
    await waitFor(() => expect(state.localDb()).toBeNull());
    gate.resolve([]);
    await completion;
    expect(state.initialSyncComplete()).toBe(false);
  });

  it("does not write catalog selection after ownership expires during reconciliation", async () => {
    mount();
    await started();
    const gate = deferred<string[]>();
    mocks.required.mockReturnValueOnce(gate.promise);
    const completion = workerConfig.onSyncComplete(result);
    await waitFor(() => expect(mocks.required).toHaveBeenCalledOnce());
    setUser(null);
    await waitFor(() => expect(state.localDb()).toBeNull());
    gate.resolve(["irish"]);
    await completion;
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("does not reconcile a deferred completion after unmount", async () => {
    const view = mount();
    await started();
    await workerConfig.onSyncComplete(result);
    mocks.selected.mockClear();
    vi.useFakeTimers();
    await workerConfig.onSyncComplete(result);
    view.unmount();
    await vi.runAllTimersAsync();
    expect(mocks.selected).not.toHaveBeenCalled();
  });

  it("does not persist after unmount during the post-sync snapshot", async () => {
    const view = mount();
    await started();
    const gate = deferred<void>();
    mocks.snapshot.mockImplementation((label: string) =>
      label === "after-initial-sync-complete" ? gate.promise : Promise.resolve()
    );
    const completion = workerConfig.onSyncComplete(result);
    await waitFor(() =>
      expect(mocks.snapshot).toHaveBeenCalledWith(
        "after-initial-sync-complete",
        db,
        user.id
      )
    );
    view.unmount();
    gate.resolve();
    await completion;
    expect(mocks.persist).not.toHaveBeenCalled();
  });
});

describe("anonymous goal downloads", () => {
  it("includes goal definitions and personal settings in the initial restricted pull", async () => {
    setUser({ ...user, is_anonymous: true });
    mount();
    await started();
    expect(await workerConfig.requestOverridesProvider()).toMatchObject({
      pullTables: expect.arrayContaining(["goal", "goal_user_settings"]),
    });
  });

  it("includes goal definitions and personal settings in the onboarding catalog pull", async () => {
    setUser({ ...user, is_anonymous: true });
    mount();
    await started();
    let catalogRequest: unknown;
    mocks.down.mockImplementationOnce(async () => {
      catalogRequest = await workerConfig.requestOverridesProvider();
      return result;
    });
    await state.triggerCatalogSync();
    expect(catalogRequest).toMatchObject({
      pullTables: expect.arrayContaining([
        "tune",
        "user_profile",
        "note",
        "reference",
        "goal",
        "goal_user_settings",
      ]),
    });
  });
});

describe("manual sync uploads", () => {
  beforeEach(() => setUser({ ...user, email: "owner-a@example.test" }));
  it("keeps anonymous actions local without publishing a sync completion", async () => {
    setUser({ ...user, is_anonymous: true });
    mount();
    await started();
    const version = state.remoteSyncDownCompletionVersion();
    await state.forceSyncUp();
    expect(mocks.up).not.toHaveBeenCalled();
    expect(state.remoteSyncDownCompletionVersion()).toBe(version);
    expect(state.localDb()).toBe(db);
  });

  it("uploads registered users' changes and publishes successful completion", async () => {
    mocks.up.mockResolvedValueOnce(result);
    mount();
    await started();
    const version = state.remoteSyncDownCompletionVersion();
    await state.forceSyncUp({ allowDeletes: true });
    expect(mocks.up).toHaveBeenCalledWith({ allowDeletes: true });
    expect(state.remoteSyncDownCompletionVersion()).toBe(version + 1);
  });

  it("rejects returned upload failures without publishing successful completion", async () => {
    expectConsole(
      "error",
      "❌ [ForceSyncUp] Sync up failed:",
      expect.objectContaining({ message: "Upload rejected" })
    );
    mocks.up.mockResolvedValueOnce({
      ...result,
      success: false,
      errors: ["Upload rejected"],
    });
    mount();
    await started();
    const version = state.remoteSyncDownCompletionVersion();
    await expect(state.forceSyncUp()).rejects.toThrow("Upload rejected");
    expect(state.remoteSyncDownCompletionVersion()).toBe(version);
  });

  it("rejects a failed result after retrying an in-progress upload", async () => {
    expectConsole(
      "error",
      "❌ [ForceSyncUp] Sync up failed:",
      expect.objectContaining({ message: "Retry rejected" })
    );
    mocks.up.mockRejectedValueOnce(
      Object.assign(new Error("Busy"), { name: "SyncInProgressError" })
    );
    mocks.up.mockResolvedValueOnce({
      ...result,
      success: false,
      errors: ["Retry rejected"],
    });
    mount();
    await started();
    await expect(state.forceSyncUp()).rejects.toThrow("Retry rejected");
    expect(mocks.up).toHaveBeenCalledTimes(2);
  });
});

it("skips uploads for restored anonymous metadata", async () => {
  setUser({
    ...user,
    email: "restored@example.test",
    app_metadata: { is_anonymous: true },
  });
  mount();
  await started();
  await state.forceSyncUp();
  expect(mocks.up).not.toHaveBeenCalled();
});

it("retries catalog download after a failed upload even when selection is already saved", async () => {
  // No profile at startup; sync makes it available to subsequent lookups.
  mocks.selectRows
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ id: user.id }]);
  expectConsole(
    "error",
    "❌ [ForceSyncUp] Sync up failed:",
    expect.objectContaining({ message: "Upload rejected" })
  );
  expectConsole(
    "warn",
    "[TTAuthProvider] Failed to reconcile catalog genre selection:",
    expect.objectContaining({ message: "Upload rejected" })
  );
  setUser({ ...user, email: "owner-a@example.test" });
  mocks.selected.mockResolvedValue(["irish"]);
  mocks.required.mockResolvedValue(["irish"]);
  mount();
  await started();
  await workerConfig.onSyncComplete(result);
  mocks.required.mockResolvedValue(["irish", "scottish"]);
  mocks.up.mockResolvedValueOnce({
    ...result,
    success: false,
    errors: ["Upload rejected"],
  });
  await workerConfig.onSyncComplete(result);
  await waitFor(() => expect(mocks.up).toHaveBeenCalledOnce());
  expect(mocks.down).not.toHaveBeenCalled();
  mocks.selected.mockResolvedValue(["irish", "scottish"]);
  await workerConfig.onSyncComplete(result);
  await waitFor(() => expect(mocks.down).toHaveBeenCalledOnce());
  expect(mocks.up).toHaveBeenCalledTimes(2);
});

it("publishes transport results before asynchronous completion work resumes", async () => {
  mount();
  await started();
  const gate = deferred<{ id: string }[]>();
  mocks.selectRows.mockReturnValueOnce(gate.promise);
  const oldCompletion = workerConfig.onSyncComplete(result);
  await waitFor(() => expect(mocks.selectRows).toHaveBeenCalledTimes(2));
  await workerConfig.onSyncComplete({
    ...result,
    success: false,
    errors: ["New failure"],
  });
  gate.resolve([{ id: user.id }]);
  await oldCompletion;
  const marker = document.querySelector("[data-sync-result-version]");
  expect(marker?.getAttribute("data-sync-result-version")).toBe("2");
  expect(marker?.getAttribute("data-sync-success")).toBe("false");
});

it("rejects a returned download failure without publishing a UI refresh", async () => {
  expectConsole(
    "error",
    "❌ [ForceSyncDown] Sync down failed:",
    expect.objectContaining({ message: "Download rejected" })
  );
  mocks.down.mockResolvedValueOnce({
    ...result,
    success: false,
    errors: ["Download rejected"],
  });
  mount();
  await started();
  const version = state.remoteSyncDownCompletionVersion();
  await expect(state.forceSyncDown({ full: true })).rejects.toThrow(
    "Download rejected"
  );
  expect(state.remoteSyncDownCompletionVersion()).toBe(version);
});

it("does not turn startup skipSync reconciliation into a delayed full pull", async () => {
  // No profile at startup; sync makes it available to subsequent lookups.
  mocks.selectRows
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ id: user.id }]);
  setUser({ ...user, email: "owner-a@example.test" });
  mocks.selected.mockResolvedValue(["irish"]);
  mocks.required.mockResolvedValue(["irish", "scottish"]);
  mount();
  await started();
  await workerConfig.onSyncComplete(result);
  expect(mocks.upsert).toHaveBeenCalledOnce();
  mocks.selected.mockResolvedValue(["irish", "scottish"]);
  const version = state.catalogListChanged();
  await workerConfig.onSyncComplete(result);
  await waitFor(() =>
    expect(state.catalogListChanged()).toBeGreaterThan(version)
  );
  expect(mocks.up).not.toHaveBeenCalled();
  expect(mocks.down).not.toHaveBeenCalled();
});

it("discards the blocked account snapshot before reloading without starting sync", async () => {
  setUser({ ...user, email: "recovery@example.com" });
  const blocked = new BrowserSqliteMigrationBlockedError("outbox");
  mocks.initialize.mockRejectedValueOnce(blocked);
  mocks.discardBlocked.mockResolvedValue(undefined);
  expectConsole(
    "error",
    "Failed to initialize local database:",
    expect.objectContaining({ message: blocked.message, reason: "outbox" })
  );
  const reload = vi.fn();
  vi.stubGlobal("location", { reload, host: "staging.tunetrees.com" });
  mount();
  await screen.findByTestId("database-upgrade-blocked");
  expect(mocks.start).not.toHaveBeenCalled();
  await state.forceCleanLocalReset();
  expect(mocks.discardBlocked).toHaveBeenCalledExactlyOnceWith(user.id);
  // Runtime ownership can still belong to a previously initialized account.
  expect(mocks.clear).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
  expect(mocks.initialize).toHaveBeenCalledOnce();
  expect(mocks.auth.signOut).not.toHaveBeenCalled();
});
