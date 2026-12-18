/** Check exact queue selection across sync, navigation, pagination and repertoire changes. */
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PracticeStartupSync } from "@/lib/auth/TTAuthProvider";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { createQueueWindow } from "@/lib/utils/practice-day";
import { recordQueueResult } from "@/lib/utils/queue-date-storage";
import { usePracticeQueueDate } from "@/routes/practice/usePracticeQueueDate";

const date = new Date("2026-01-12T18:00:00Z");
const make = (label: string, zone: string, created: Date = date) => ({
  ...createQueueWindow(label, zone, created),
  id: zone,
  generatedAt: created.toISOString(),
  active: 1,
  completedAt: null,
});
const tuesday = make("2026-01-13", "Australia/Sydney");
const monday = make(
  "2026-01-12",
  "America/Los_Angeles",
  new Date("2026-01-13T00:00:00Z")
);
let dispose: () => void;
beforeEach(() => localStorage.clear());
afterEach(() => dispose?.());
function setup(initial = [tuesday], syncVersion = 1) {
  let rows = initial;
  const read = vi.fn(() => rows);
  const db = { all: read } as unknown as SqliteDatabase;
  return createRoot((cleanup) => {
    dispose = cleanup;
    const [rep, setRep] = createSignal("rep");
    const [ready, setReady] = createSignal(true);
    const [sync, setSync] = createSignal(syncVersion);
    const [startup, setStartup] = createSignal<PracticeStartupSync>(
      syncVersion ? "ready" : "pending"
    );
    const state = usePracticeQueueDate({
      localDb: () => db,
      userId: () => "owner",
      currentRepertoireId: rep,
      initialSyncComplete: ready,
      practiceStartupSync: startup,
      remoteSyncDownCompletionVersion: sync,
    });
    return {
      state,
      read,
      setSync,
      setStartup,
      setRep,
      setReady,
      pull(next: typeof rows) {
        rows = next;
        setSync((v) => v + 1);
      },
    };
  });
}
it("opens an ahead-dated saved window, pins a deliberately started earlier day across reload, and resolves Latest separately", async () => {
  const { state, pull } = setup();
  await vi.waitFor(() =>
    expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate)
  );
  expect(state.destination()?.windowStartUtc).toBe(tuesday.windowStartUtc);
  pull([tuesday, monday]);
  state.selectStarted(monday);
  dispose();
  const reloaded = setup([tuesday, monday]).state;
  await vi.waitFor(() =>
    expect(reloaded.selectedWindow()?.queueDate).toBe(monday.queueDate)
  );
  await reloaded.selectLatestQueueDate();
  expect(reloaded.selectedWindow()?.queueDate).toBe(tuesday.queueDate);
});
it("includes both same-date siblings when a selected queue falls beyond the first page", async () => {
  const sibling = make(monday.queueDate, "Europe/Paris");
  const { state, pull } = setup([monday]);
  await vi.waitFor(() => expect(state.selectedWindow()).toBeTruthy());
  const newer = Array.from({ length: 12 }, (_, i) =>
    make(
      `2026-02-${String(i + 1).padStart(2, "0")}`,
      "UTC",
      new Date(Date.UTC(2026, 1, i + 1))
    )
  );
  pull([...newer, sibling, monday]);
  await vi.waitFor(() => expect(state.recentWindows()).toHaveLength(12));
  expect(
    state.recentWindows().filter((w) => w.queueDate === monday.queueDate)
  ).toHaveLength(2);
  expect(state.hasMoreRecentQueueDates()).toBe(true);
});

it("keeps the open duplicate through sync while additions target the newest creation", async () => {
  const { state, pull } = setup();
  await vi.waitFor(() => expect(state.selectedWindow()).toBeTruthy());
  const later = make(
    tuesday.queueDate,
    "Pacific/Auckland",
    new Date("2026-01-15T12:00:00Z")
  );
  const owns = state.captureQueueSelection();
  pull([later, tuesday]);
  await vi.waitFor(() => expect(state.recentWindows()).toHaveLength(2));
  expect(state.selectedWindow()?.queueTimeZone).toBe(tuesday.queueTimeZone);
  expect(state.destination()?.queueTimeZone).toBe(later.queueTimeZone);
  expect(owns()).toBe(true);
  await state.setManualDate(
    new Date("2026-01-13T12:00:00"),
    later.windowStartUtc
  );
  expect(owns()).toBe(false);
  expect(state.selectedWindow()?.windowStartUtc).toBe(later.windowStartUtc);
});
it("promotes a matching preview on sync and leaves other absent dates read-only", async () => {
  const { state, pull } = setup([]);
  await vi.waitFor(() => expect(state.queueReady()).toBe(true));
  expect(state.selection().kind).toBe("none");
  await state.setManualDate(new Date("2026-01-13T12:00:00"));
  expect(state.destination()).toBeUndefined();
  pull([monday]);
  await vi.waitFor(() => expect(state.recentWindows()).toHaveLength(1));
  expect(state.selection().kind).toBe("preview");
  pull([monday, tuesday]);
  await vi.waitFor(() => expect(state.selection().kind).toBe("saved"));
  await state.setManualDate(new Date("2020-01-01T12:00:00"));
  expect(state.destination()).toBeUndefined();
});
it("keeps empty-window bounds across travel and isolates storage by repertoire", async () => {
  localStorage.setItem("TT_PRACTICE_QUEUE_DATE", monday.createdAt);
  recordQueueResult("owner", "rep", tuesday, true);
  const { state, setRep } = setup([]);
  await vi.waitFor(() => expect(state.selection().kind).toBe("empty"));
  expect(state.selectedWindow()).toMatchObject({
    queueDate: tuesday.queueDate,
    queueTimeZone: tuesday.queueTimeZone,
    windowEndUtc: tuesday.windowEndUtc,
  });
  const owns = state.captureQueueSelection();
  setRep("other");
  expect(owns()).toBe(false);
  await vi.waitFor(() => expect(state.selection().kind).toBe("none"));
});

it("invalidates pending actions when Latest is explicitly selected", async () => {
  const { state } = setup();
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  const owns = state.captureQueueSelection();
  await state.selectLatestQueueDate();
  expect(owns()).toBe(false);
});
it("keeps ownership through a metadata refresh", async () => {
  const { state } = setup();
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  const owns = state.captureQueueSelection();
  state.refreshQueueWindowState();
  expect(owns()).toBe(true);
});
it.each([
  [[], undefined],
  [[monday], monday.queueDate],
] as const)(
  "invalidates ownership and selects the remaining Latest after removal (%#)",
  async (remaining, label) => {
    const { state, pull } = setup([monday, tuesday]);
    await vi.waitFor(() =>
      expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate)
    );
    const owns = state.captureQueueSelection();
    pull([...remaining]);
    await vi.waitFor(() =>
      expect(state.selectedWindow()?.queueDate).toBe(label)
    );
    expect(owns()).toBe(false);
  }
);
it("invalidates ownership on disposal", async () => {
  const { state } = setup();
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  const owns = state.captureQueueSelection();
  dispose();
  expect(owns()).toBe(false);
});
it("retains the open selection when an exact picker entry disappeared", async () => {
  const { state } = setup();
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  await expect(
    state.setManualDate(date, monday.windowStartUtc)
  ).rejects.toThrow("no longer available");
  expect(state.selectedWindow()?.windowStartUtc).toBe(tuesday.windowStartUtc);
});
it("reports a summary-read failure through the resource and completes Latest after its retry promotes a preview", async () => {
  const { state, read } = setup([]);
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  await state.setManualDate(new Date("2026-01-12T12:00:00"));
  read.mockImplementationOnce(() => {
    throw new Error("read failed");
  });
  expect(() => state.refetchQueueWindows()).not.toThrow();
  await vi.waitFor(() =>
    expect(state.queueReady.error?.message).toBe("read failed")
  );
  expect(state.canStart()).toBe(false);
  read.mockReturnValue([monday, tuesday]);
  await state.selectLatestQueueDate();
  expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate);
});
it("browses exact cached windows until a complete sync and reconciles a retired selection", async () => {
  const sibling = make("2026-01-12", "Europe/London");
  const { state, pull, setStartup } = setup([tuesday, monday, sibling], 0);
  await vi.waitFor(() => expect(state.recentWindows()).toHaveLength(3));
  await state.setManualDate(date, sibling.windowStartUtc);
  expect(state.selectedWindow()?.windowStartUtc).toBe(sibling.windowStartUtc);
  expect(state.canStart()).toBe(false);
  expect(state.destination()).toBeUndefined();
  setStartup("failed");
  pull([monday, sibling]);
  expect(state.selectedWindow()?.windowStartUtc).toBe(sibling.windowStartUtc);
  expect(state.canStart()).toBe(false);
  const owns = state.captureQueueSelection();
  pull([monday]);
  setStartup("ready");
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  expect(owns()).toBe(false);
  expect(state.selectedWindow()?.windowStartUtc).toBe(monday.windowStartUtc);
  expect(state.destination()?.windowStartUtc).toBe(monday.windowStartUtc);
  pull([]);
  expect(state.selection().kind).toBe("none");
});

it("does not authorize a fresh profile on a partial or failed download", async () => {
  const { state, setReady, setStartup, pull } = setup([], 0);
  setReady(false);
  pull([monday]);
  expect(state.recentWindows()).toEqual([]);
  setReady(true);
  setStartup("failed");
  await vi.waitFor(() => expect(state.queueReady.state).toBe("ready"));
  expect(state.waitingForSync()).toBe(true);
  expect(state.canStart()).toBe(false);
  pull([]);
  setStartup("ready");
  await vi.waitFor(() => expect(state.canStart()).toBe(true));
  expect(state.recentWindows()).toEqual([]);
});

it("opens cached queues online and allows local Start while offline", async () => {
  vi.stubEnv("VITE_DISABLE_SYNC", "false");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  try {
    const { state, read, setRep, setReady } = setup([tuesday], 0);
    await vi.waitFor(() => expect(state.queueReady.state).toBe("ready"));
    expect(read).toHaveBeenCalledOnce();
    expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate);
    expect(state.canStart()).toBe(false);
    online.mockReturnValue(false);
    globalThis.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(state.canStart()).toBe(true));
    expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate);
    online.mockReturnValue(true);
    globalThis.dispatchEvent(new Event("online"));
    expect(state.canStart()).toBe(false);
    expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate);
    setReady(false);
    setRep("other");
    expect(state.canStart()).toBe(false);
  } finally {
    online.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("hides the previous repertoire and cancels old commands even if a scope changes back before hydration", async () => {
  const { state, setRep, setReady } = setup();
  await vi.waitFor(() => expect(state.selectedWindow()).toBeTruthy());
  const owns = state.captureQueueSelection();
  setReady(false);
  setRep("other");
  expect(state.destination()).toBeUndefined();
  expect(state.recentWindows()).toEqual([]);
  setRep("rep");
  expect(owns()).toBe(false);
});

it("opens the exact row chosen as Most Recent when a newer window arrives", async () => {
  const { state, pull } = setup([monday]);
  await vi.waitFor(() =>
    expect(state.selectedWindow()?.queueDate).toBe(monday.queueDate)
  );
  pull([tuesday, monday]);
  await vi.waitFor(() =>
    expect(state.recentWindows()[0]?.windowStartUtc).toBe(
      tuesday.windowStartUtc
    )
  );
  await state.selectLatestQueueDate(monday.windowStartUtc);
  expect(state.selectedWindow()?.windowStartUtc).toBe(monday.windowStartUtc);
});

it("reconciles a removed selection to the surviving queue and remembers it after reload", async () => {
  const { state, pull } = setup([tuesday, monday]);
  await vi.waitFor(() =>
    expect(state.selectedWindow()?.windowStartUtc).toBe(tuesday.windowStartUtc)
  );
  pull([monday]);
  await vi.waitFor(() =>
    expect(state.selectedWindow()?.windowStartUtc).toBe(monday.windowStartUtc)
  );
  await state.refetchQueueWindows();
  dispose();
  const reloaded = setup([tuesday, monday]).state;
  await vi.waitFor(() =>
    expect(reloaded.selectedWindow()?.windowStartUtc).toBe(
      monday.windowStartUtc
    )
  );
});
