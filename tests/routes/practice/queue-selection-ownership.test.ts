import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
function setup(initial = [tuesday]) {
  let rows = initial;
  const db = { all: () => rows } as unknown as SqliteDatabase;
  return createRoot((cleanup) => {
    dispose = cleanup;
    const [rep, setRep] = createSignal("rep");
    const [ready, setReady] = createSignal(true);
    const [sync, setSync] = createSignal(1);
    const state = usePracticeQueueDate({
      localDb: () => db,
      userId: () => "owner",
      currentRepertoireId: rep,
      initialSyncComplete: ready,
      remoteSyncDownCompletionVersion: sync,
    });
    return {
      state,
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

it("invalidates pending actions on navigation, disposal and scope changes, including a sync that removes the open window", async () => {
  const { state, pull } = setup([tuesday, monday]);
  await vi.waitFor(() =>
    expect(state.selectedWindow()?.queueDate).toBe(tuesday.queueDate)
  );
  const original = state.captureQueueSelection();
  await state.selectLatestQueueDate();
  expect(original()).toBe(false);
  const same = state.captureQueueSelection();
  state.refreshQueueWindowState();
  expect(same()).toBe(true);
  pull([]);
  await vi.waitFor(() => expect(state.selection().kind).toBe("none"));
  expect(same()).toBe(false);
  const rest = state.captureQueueSelection();
  dispose();
  expect(rest()).toBe(false);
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
