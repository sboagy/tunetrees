import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { runGoalQueueCommand } from "@/lib/goals/queue-commands";
import { offerGoalQueueSaveRecovery } from "@/lib/goals/queue-feedback";
import { getLatestActiveQueueWindow } from "@/lib/services/practice-queue";
import { usePracticeQueueDate } from "@/routes/practice/usePracticeQueueDate";

vi.mock("@/lib/services/practice-queue", () => ({
  getLatestActiveQueueWindow: vi.fn(),
  getRecentActiveQueueWindows: vi.fn(async () => []),
}));

vi.mock("@/lib/goals/queue-commands", () => ({
  runGoalQueueCommand: vi.fn(async () => ({
    rows: [],
    addedTuneIds: [],
    shortfalls: [],
    notices: [],
  })),
}));

vi.mock("@/lib/goals/queue-feedback", () => ({
  offerGoalQueueSaveRecovery: vi.fn(),
  reportGoalQueueNotices: vi.fn(),
}));

let dispose: () => void;
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => dispose());

function setup(initialSync = false, existingRows = [{ one: 1 }]) {
  return createRoot((cleanup) => {
    dispose = cleanup;
    const [localDb, setDb] = createSignal({
      all: () => existingRows,
    } as unknown as SqliteDatabase);
    const [userId, setUser] = createSignal("user");
    const [currentRepertoireId, setRepertoire] = createSignal("rep");
    const [syncVersion, setSyncVersion] = createSignal(1);
    const dates = usePracticeQueueDate({
      localDb,
      userId,
      currentRepertoireId,
      // Exercise navigation independently of the initial-sync resource.
      initialSyncComplete: () => initialSync,
      remoteSyncDownCompletionVersion: syncVersion,
    });
    return { dates, setDb, setUser, setRepertoire, setSyncVersion };
  });
}

it("preserves a historical selection made while refresh is awaiting persistence", async () => {
  const { dates } = setup();
  const isCurrent = dates.captureQueueSelection();
  await dates.setManualDate(new Date("2020-01-02T12:00:00"));
  expect(isCurrent()).toBe(false);
  expect(dates.queueDate()).toEqual(new Date("2020-01-02T12:00:00"));
  expect(dates.isManual()).toBe(true);
  expect(localStorage.getItem("TT_PRACTICE_QUEUE_DATE_MANUAL")).toBe("true");
});

it("invalidates refresh even when the user navigates away and back to the same date", async () => {
  const { dates } = setup();
  const original = new Date("2020-01-02T12:00:00");
  await dates.setManualDate(original);
  const isCurrent = dates.captureQueueSelection();
  await dates.setManualDate(new Date("2020-01-03T12:00:00"));
  await dates.setManualDate(original);
  expect(dates.queueDate()).toEqual(original);
  expect(isCurrent()).toBe(false);
});

it("invalidates refresh when Latest is selected", async () => {
  const { dates } = setup();
  const isCurrent = dates.captureQueueSelection();
  await dates.selectLatestQueueDate();
  expect(isCurrent()).toBe(false);
});

it("invalidates refresh when today is explicitly selected", async () => {
  const { dates } = setup();
  const isCurrent = dates.captureQueueSelection();
  await dates.setManualDate(new Date());
  expect(isCurrent()).toBe(false);
});

it("retains refresh ownership when only queue metadata is refreshed", async () => {
  const { dates } = setup();
  const isCurrent = dates.captureQueueSelection();
  await dates.refreshQueueWindowState();
  expect(isCurrent()).toBe(true);
});

it("invalidates refresh after changing repertoire", () => {
  const { dates, setRepertoire } = setup();
  const isCurrent = dates.captureQueueSelection();
  setRepertoire("other");
  expect(isCurrent()).toBe(false);
});

it("invalidates refresh after changing database", () => {
  const { dates, setDb } = setup();
  const isCurrent = dates.captureQueueSelection();
  setDb({} as SqliteDatabase);
  expect(isCurrent()).toBe(false);
});

it("invalidates refresh after changing user", () => {
  const { dates, setUser } = setup();
  const isCurrent = dates.captureQueueSelection();
  setUser("other");
  expect(isCurrent()).toBe(false);
});

it("invalidates refresh after leaving the page", () => {
  const { dates } = setup();
  const isCurrent = dates.captureQueueSelection();
  dispose();
  expect(isCurrent()).toBe(false);
});

it("retains an explicitly refreshed empty day on reload instead of reopening yesterday", async () => {
  localStorage.setItem(
    "TT_EMPTY_QUEUE_WINDOW:user:rep",
    "2020-01-03T12:00:00.000Z"
  );
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-02T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  const { dates } = setup(true);
  await vi.waitFor(() => expect(dates.queueReady()).toBe(true));
  expect(dates.queueDate()).toEqual(new Date("2020-01-03T12:00:00.000Z"));
  expect(runGoalQueueCommand).not.toHaveBeenCalled();
});

it("publishes the generated refresh date rather than reading a later clock", () => {
  const { dates } = setup();
  const generatedDate = new Date("2020-01-02T12:00:00");
  dates.clearManualAndSetToday(generatedDate, true);
  expect(dates.queueDate()).toEqual(generatedDate);
  expect(localStorage.getItem("TT_EMPTY_QUEUE_WINDOW:user:rep")).toBe(
    generatedDate.toISOString()
  );
});

it("does not publish an automatic lookup over a newer historical selection", async () => {
  let resolve!: (
    value: Awaited<ReturnType<typeof getLatestActiveQueueWindow>>
  ) => void;
  vi.mocked(getLatestActiveQueueWindow).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const { dates } = setup(true);
  await vi.waitFor(() =>
    expect(getLatestActiveQueueWindow).toHaveBeenCalledTimes(1)
  );
  await dates.setManualDate(new Date("2020-01-02T12:00:00"));
  resolve({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  await vi.waitFor(() => expect(dates.queueReady()).toBe(true));
  expect(dates.queueDate()).toEqual(new Date("2020-01-02T12:00:00"));
  expect(dates.isManual()).toBe(true);
});

it("does not turn a superseded automatic load into a readiness error", async () => {
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  let finish!: (value: Awaited<ReturnType<typeof runGoalQueueCommand>>) => void;
  vi.mocked(runGoalQueueCommand).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const { dates } = setup(true);
  await vi.waitFor(() => expect(runGoalQueueCommand).toHaveBeenCalledTimes(1));
  await dates.setManualDate(new Date("2020-01-02T12:00:00"));
  finish({ rows: [], addedTuneIds: [], shortfalls: [], notices: [] });
  await vi.waitFor(() => expect(dates.queueReady()).toBe(true));
  expect(dates.queueReady.error).toBeUndefined();
  expect(dates.queueDate()).toEqual(new Date("2020-01-02T12:00:00"));
});

it.each(["historical", "latest"] as const)(
  "recovers readiness after a failed %s navigation and a successful sync refetch",
  async (selection) => {
    vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
      windowStartUtc: "2020-01-03T00:00:00",
      hasIncompleteRows: true,
      rowCount: 1,
    });
    const { dates, setSyncVersion } = setup(true);
    await vi.waitFor(() => expect(dates.queueReady()).toBe(true));
    vi.mocked(runGoalQueueCommand).mockRejectedValueOnce(
      new Error("Save failed")
    );
    const navigation =
      selection === "historical"
        ? dates.setManualDate(new Date("2020-01-02T12:00:00"))
        : dates.selectLatestQueueDate();
    await expect(navigation).rejects.toThrow("Save failed");

    setSyncVersion(2);
    await vi.waitFor(() => expect(dates.queueReady.state).toBe("ready"));
    expect(dates.queueReady.error).toBeUndefined();
    expect(dates.queueReady()).toBe(true);
  }
);

it("recovers readiness through the save-only recovery callback", async () => {
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  const { dates } = setup(true);
  await vi.waitFor(() => expect(dates.queueReady()).toBe(true));
  vi.mocked(runGoalQueueCommand).mockRejectedValueOnce(
    new Error("Save failed")
  );
  await expect(
    dates.setManualDate(new Date("2020-01-02T12:00:00"))
  ).rejects.toThrow("Save failed");
  const onRecovered = vi.mocked(offerGoalQueueSaveRecovery).mock.calls[0][3];
  await onRecovered(undefined);
  expect(dates.queueReady.error).toBeUndefined();
  expect(dates.queueReady()).toBe(true);
});

it("still exposes a failure from the current readiness load", async () => {
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  vi.mocked(runGoalQueueCommand).mockRejectedValueOnce(
    new Error("Current load failed")
  );
  const { dates } = setup(true);
  await vi.waitFor(() =>
    expect(dates.queueReady.error?.message).toBe("Current load failed")
  );
});

it("recovers the most recent stored queue after initialization of a manual date fails", async () => {
  localStorage.setItem("TT_PRACTICE_QUEUE_DATE", "2020-01-02");
  localStorage.setItem("TT_PRACTICE_QUEUE_DATE_MANUAL", "true");
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  vi.mocked(runGoalQueueCommand).mockRejectedValueOnce(
    new Error("Manual queue unavailable")
  );
  const { dates } = setup(true);
  await vi.waitFor(() => expect(dates.queueReady.state).toBe("errored"));
  await dates.selectLatestQueueDate();
  expect(dates.queueReady()).toBe(true);
  expect(dates.queueDate()).toEqual(new Date("2020-01-03T12:00:00"));
  expect(dates.isManual()).toBe(false);
});

it("keeps an explicitly selected empty date when retrying a failed initialization", async () => {
  const chosen = new Date("2020-01-04T12:00:00");
  vi.mocked(getLatestActiveQueueWindow).mockResolvedValue({
    windowStartUtc: "2020-01-03T00:00:00",
    hasIncompleteRows: true,
    rowCount: 1,
  });
  vi.mocked(runGoalQueueCommand).mockRejectedValueOnce(
    new Error("Queue unavailable")
  );
  const { dates } = setup(true, []);
  await vi.waitFor(() => expect(dates.queueReady.state).toBe("errored"));
  await dates.setManualDate(chosen);
  expect(dates.queueReady()).toBe(true);
  expect(dates.queueDate()).toEqual(chosen);
  expect(
    vi.mocked(runGoalQueueCommand).mock.lastCall?.[1].practiceDate
  ).toEqual(chosen);
});
