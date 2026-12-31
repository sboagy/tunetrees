/** Check that Add More keeps the day and zone from the click and the confirmed destination. */
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { runGoalQueueCommand } from "@/lib/goals/queue-commands";
import {
  createQueueWindow,
  dayLabel,
  deviceTimeZone,
} from "@/lib/utils/practice-day";
import { usePracticeSubmit } from "@/routes/practice/usePracticeSubmit";

vi.mock("@/lib/goals/queue-commands", async (original) => ({
  ...(await original<typeof import("@/lib/goals/queue-commands")>()),
  runGoalQueueCommand: vi.fn(),
}));
vi.mock("solid-sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn() },
}));

let dispose: () => void;
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

it("ranks for the day of the click when midnight passes before the command runs", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 19, 23, 59));
  const monday = createQueueWindow("2026-11-16", "UTC", new Date());
  vi.mocked(runGoalQueueCommand).mockResolvedValue({
    window: monday,
    rows: [],
    addedTuneIds: ["tune"],
    shortfalls: [],
    notices: [],
  });
  const db = {} as SqliteDatabase;
  const { handleAddTunes } = createRoot((cleanup) => {
    dispose = cleanup;
    return usePracticeSubmit({
      localDb: () => db,
      userId: () => "owner",
      getUserId: async () => {
        vi.setSystemTime(new Date(2026, 10, 20, 0, 1));
        return "owner";
      },
      currentRepertoireId: () => "rep",
      selectedWindow: () => monday,
      destination: () => monday,
      captureQueueSelection: () => () => true,
      evaluationsCount: () => 0,
      isStaging: () => false,
      hasEvaluationErrors: () => false,
      onSubmittingChange: vi.fn(),
      prepareClearEvaluations: () => vi.fn(),
      incrementPracticeListStagedChanged: vi.fn(),
      syncPracticeScope: vi.fn(),
    });
  });
  await handleAddTunes(2, monday);
  const [, request, action] = vi.mocked(runGoalQueueCommand).mock.calls[0];
  expect(dayLabel(request.practiceDate)).toBe("2026-11-19");
  expect(request).toMatchObject({ timeZone: deviceTimeZone(), window: monday });
  expect(action).toEqual({ kind: "add-more", count: 2 });
});
