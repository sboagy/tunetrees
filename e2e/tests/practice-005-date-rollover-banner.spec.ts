/** PRACTICE-005 (high priority) checks queue navigation, rollover, drafts, removal, pins and combined practice. */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import {
  getPrivateTuneIds,
  TEST_REPERTOIRE_IRISH_FIDDLE_NAME,
  TEST_TUNE_MORRISON_ID,
} from "../../tests/fixtures/test-data";
import {
  advanceDays,
  STANDARD_TEST_DATE,
  setStableDate,
} from "../helpers/clock-control";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  setupForPracticeTestsParallel,
} from "../helpers/practice-scenarios";
import { triggerManualSync, waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

/**
 * PRACTICE-005: Date Rollover Banner
 * Priority: High
 *
 * Validates the current queue, deliberate Start across day rollovers,
 * and top-nav accessibility during multi-day practice.
 */

const ROLLOVER_INTERVAL_MS = 1000;
const ROLLOVER_WAIT_MS = 1500;

const REPERTOIRE_B_NAME = `${TEST_REPERTOIRE_IRISH_FIDDLE_NAME} (E2E)`;

let ttPage: TuneTreesPage;
let currentDate: Date;
let primaryTuneIds: string[];

async function setRolloverInterval(page: Page) {
  await page.addInitScript((intervalMs) => {
    (
      globalThis as unknown as {
        __TUNETREES_TEST_DATE_ROLLOVER_INTERVAL_MS__?: number;
      }
    ).__TUNETREES_TEST_DATE_ROLLOVER_INTERVAL_MS__ = intervalMs;
  }, ROLLOVER_INTERVAL_MS);
}

async function setInjectedTestUserId(page: Page, userId: string) {
  await page.addInitScript((id) => {
    globalThis.__ttTestUserId = id;
  }, userId);
  await page.evaluate((id) => {
    globalThis.__ttTestUserId = id;
  }, userId);
}

async function waitForTestApi(page: Page) {
  await page.waitForFunction(() => !!(globalThis as any).__ttTestApi, {
    timeout: 20000,
  });
}

async function resetLocalDbAndReopenPractice(page: Page, userId: string) {
  // A local completion and networkidle do not guarantee an upload: automatic
  // sync runs on a timer. Drain pending writes before deleting the local DB so
  // these tests restore the saved queue instead of discarding unsynced reviews.
  await triggerManualSync(page);
  await waitForSync(page);
  await resetLocalDbAndResync(page);
  ttPage = new TuneTreesPage(page);
  await setInjectedTestUserId(page, userId);

  // Some reset flows can leave the browser parked on e2e-origin.html after the
  // storage clear finishes. Re-open the app explicitly so subsequent Practice
  // assertions are scoped to the real UI instead of the origin helper page.
  // The app may also redirect *after* __ttTestApi initialises (e.g. auth drift
  // during sync), so retry if the grid doesn't appear.
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto("/?tab=practice", { waitUntil: "domcontentloaded" });
    await waitForTestApi(page);

    // If the app redirected us away (service worker fallback, auth redirect),
    // loop and try again instead of failing on the grid assertion.
    const url = page.url();
    if (url.includes("e2e-origin.html") || url === "about:blank") {
      await page.waitForTimeout(1000);
      continue;
    }

    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 20000 });
    return;
  }

  throw new Error(
    "Practice grid did not appear after 3 attempts – app keeps redirecting to e2e-origin"
  );
}

async function getQueueRows(page: Page, repertoireId: string) {
  // Ensure the test API is actually available before attempting to query.
  // After resetLocalDbAndReopenPractice the app may redirect asynchronously
  // (e.g. auth drift during sync), leaving the page on e2e-origin.html where
  // __ttTestApi does not exist.
  await waitForTestApi(page);

  return await page.evaluate(async (rid) => {
    const api = (globalThis as any).__ttTestApi;
    if (!api || typeof api.getPracticeQueue !== "function") {
      throw new Error("__ttTestApi.getPracticeQueue is not available");
    }
    return await api.getPracticeQueue(rid);
  }, repertoireId);
}

async function getQueueSnapshot(page: Page, repertoireId: string) {
  const rows = await getQueueRows(page, repertoireId);
  if (!rows.length) {
    throw new Error("Expected practice queue rows but found none");
  }

  return {
    windowStartUtc: rows[0].window_start_utc,
    tuneOrder: rows.map((row: { tune_ref: string }) => row.tune_ref),
    rows,
  };
}

function getPendingTuneOrder(
  rows: Array<{ tune_ref: string; completed_at: string | null }>
) {
  return rows.filter((row) => !row.completed_at).map((row) => row.tune_ref);
}

function getQueueSignature(
  rows: Array<{
    tune_ref: string;
    bucket: number;
    order_index: number;
    completed_at: string | null;
  }>
) {
  return rows.map((row) => ({
    tuneRef: row.tune_ref,
    bucket: row.bucket,
    orderIndex: row.order_index,
    completed: !!row.completed_at,
  }));
}

function normalizeWindowStartUtc(value: string) {
  return value.replace(" ", "T").replace(/(?:\.0+)?Z?$/, "Z");
}

function normalizeRepertoireLabel(value: string) {
  const compact = value.replace(/\s+/g, " ").trim();
  if (!compact) return "";

  if (compact.length % 2 === 0) {
    const half = compact.length / 2;
    const first = compact.slice(0, half);
    const second = compact.slice(half);
    if (first === second) {
      return first.trim();
    }
  }

  return compact;
}

async function getQueueStorage(page: Page, owner: string, repertoire: string) {
  return page.evaluate(
    ({ owner, repertoire }) => {
      const value = JSON.parse(
        localStorage.getItem(`TT_QUEUE_SELECTION:${owner}:${repertoire}`) ??
          "null"
      );
      return {
        queueDate: value?.start as string | undefined,
        manualFlag: String(value?.manual),
      };
    },
    { owner, repertoire }
  );
}

async function expectQueueMatchesGrid(page: Page, repertoireId: string) {
  const snapshot = await getQueueSnapshot(page, repertoireId);
  const rows = ttPage.getRows("scheduled");
  await expect(rows).toHaveCount(snapshot.tuneOrder.length, {
    timeout: 10000,
  });
  return snapshot;
}

async function selectRepertoireByName(page: Page, repertoireName: string) {
  await ttPage.repertoireDropdownButton.click();
  await expect(ttPage.topNavManageRepertoiresPanel).toBeVisible({
    timeout: 10000,
  });
  const escapedName = repertoireName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await ttPage.topNavManageRepertoiresPanel
    .getByRole("button", { name: new RegExp(escapedName) })
    .click();
  await expect(ttPage.topNavManageRepertoiresPanel).toBeHidden({
    timeout: 10000,
  });
  await page.waitForLoadState("networkidle", { timeout: 15000 });
}

async function ensureRepertoireWithTunes(
  userKey: string,
  userId: string,
  repertoireName: string,
  tuneIds: string[],
  scheduleBase: Date
) {
  const { supabase } = await getTestUserClient(userKey);
  const repertoireId = randomUUID();

  const { error: repertoireError } = await supabase.from("repertoire").upsert(
    {
      repertoire_id: repertoireId,
      user_ref: userId,
      name: repertoireName,
      deleted: false,
      sync_version: 1,
      last_modified_at: new Date().toISOString(),
      device_id: "test-seed",
    },
    { onConflict: "repertoire_id" }
  );
  if (repertoireError) {
    throw new Error(`Failed to upsert repertoire: ${repertoireError.message}`);
  }

  const scheduledDate = new Date(scheduleBase);
  scheduledDate.setDate(scheduledDate.getDate() - 1);
  const scheduledIso = scheduledDate.toISOString();

  for (const tuneId of tuneIds) {
    const { error: tuneError } = await supabase.from("repertoire_tune").upsert(
      {
        repertoire_ref: repertoireId,
        tune_ref: tuneId,
        current: null,
        learned: null,
        scheduled: scheduledIso,
        goal: "recall",
        deleted: false,
        sync_version: 1,
        last_modified_at: new Date().toISOString(),
        device_id: "test-seed",
      },
      { onConflict: "repertoire_ref,tune_ref" }
    );

    if (tuneError) {
      throw new Error(`Failed to seed repertoire_tune: ${tuneError.message}`);
    }
  }

  return repertoireId;
}

async function cleanupRepertoire(userKey: string, repertoireId: string) {
  const { supabase } = await getTestUserClient(userKey);

  const { error: clearQueueError } = await supabase
    .from("daily_practice_queue")
    .delete()
    .eq("repertoire_ref", repertoireId);
  if (clearQueueError) {
    throw new Error(
      `Failed to clear daily_practice_queue during cleanup: ${clearQueueError.message}`
    );
  }

  const { error: clearPracticeError } = await supabase.rpc(
    "e2e_clear_practice_record",
    {
      target_repertoire: repertoireId,
    }
  );
  if (clearPracticeError) {
    throw new Error(
      `Failed to clear practice_record during cleanup: ${clearPracticeError.message}`
    );
  }

  const { error: clearRepertoireTunesError } = await supabase
    .from("repertoire_tune")
    .delete()
    .eq("repertoire_ref", repertoireId);
  if (clearRepertoireTunesError) {
    throw new Error(
      `Failed to clear repertoire_tune during cleanup: ${clearRepertoireTunesError.message}`
    );
  }

  // Visiting the temporary repertoire saves grid state referencing it. Remove
  // that dependent state before deleting the repertoire (authenticated RLS
  // keeps this cleanup scoped to the test user).
  const { error: clearTableStateError } = await supabase
    .from("table_state")
    .delete()
    .eq("repertoire_id", repertoireId);
  if (clearTableStateError) {
    throw new Error(
      `Failed to clear table_state during cleanup: ${clearTableStateError.message}`
    );
  }

  const { error: deleteRepertoireError } = await supabase
    .from("repertoire")
    .delete()
    .eq("repertoire_id", repertoireId);
  if (deleteRepertoireError) {
    throw new Error(
      `Failed to delete repertoire during cleanup: ${deleteRepertoireError.message}`
    );
  }
}

test.describe("PRACTICE-005: Practice queue across dates", () => {
  if (!process.env.PWDEBUG) {
    test.setTimeout(120_000);
  }

  test.beforeEach(async ({ page, context, testUser }) => {
    await setRolloverInterval(page);
    await setInjectedTestUserId(page, testUser.userId);

    ttPage = new TuneTreesPage(page);
    currentDate = new Date(STANDARD_TEST_DATE);
    await setStableDate(context, currentDate);

    const { privateTune1Id, privateTune2Id } = getPrivateTuneIds(
      testUser.userId
    );
    primaryTuneIds = [privateTune1Id, privateTune2Id];

    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: primaryTuneIds,
      startTab: "practice",
      scheduleDaysAgo: 1,
      scheduleBaseDate: currentDate,
    });

    await setInjectedTestUserId(page, testUser.userId);

    await waitForTestApi(page);
    await expect(ttPage.practiceColumnsButton).toBeVisible({ timeout: 20000 });
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 20000 });
    await expect(
      ttPage.getRowInPracticeGridByTuneId(primaryTuneIds[0])
    ).toBeVisible({ timeout: 10000 });
    await expect(
      ttPage.getRowInPracticeGridByTuneId(primaryTuneIds[1])
    ).toBeVisible({ timeout: 10000 });
  });

  test.describe("cached practice startup", () => {
    test.use({ hasTouch: true });

    test("opens a saved draft by keyboard and touch before the first sync response", async ({
      page,
      context,
    }) => {
      const tune = primaryTuneIds[0];
      const ready = { timeout: 10000 };
      await ttPage.setRowEvaluation(
        ttPage.getRowInPracticeGridByTuneId(tune),
        "again"
      );
      await page.waitForLoadState("networkidle", { timeout: 15000 });
      await expect(ttPage.submitEvaluationsButton).toBeEnabled({
        timeout: 10000,
      });
      await triggerManualSync(page);
      await waitForSync(page);
      currentDate = await advanceDays(context, 1, currentDate);

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const endpoint = "**/api/sync";
      await page.route(endpoint, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      });
      const request = page.waitForRequest(
        (req) => req.method() === "POST" && req.url().endsWith("/api/sync")
      );
      const rating = page.getByTestId(`recall-eval-${tune}`);
      const picker = page.getByRole("dialog", {
        name: "Select Practice Queue",
      });
      // The browser clock is controlled for rollover. Measure in the test runner.
      const started = performance.now();
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(rating).toHaveText(/Again/i, { timeout: 15000 });
        const draftMs = Math.round(performance.now() - started);
        await request;
        await expect(rating).toBeDisabled(ready);
        await expect(ttPage.submitEvaluationsButton).toBeDisabled(ready);
        // Both Playwright projects exercise the desktop toolbar and phone overflow.
        const addMore = page.getByRole("button", {
          name: "Add More",
          exact: true,
        });
        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(addMore).toBeDisabled(ready);
        await ttPage.practiceQueuePicker.press("Enter");
        // Let the dialog finish moving focus before sending another Enter.
        await expect(
          picker.getByRole("button", { name: "Practice Queue Help" })
        ).toBeFocused(ready);
        await expect(picker.getByTestId("queue-refresh-today")).toBeDisabled(
          ready
        );
        await expect(ttPage.practiceStartQueue).toBeDisabled(ready);
        await page.keyboard.press("Tab"); // Close dialog
        await page.keyboard.press("Tab"); // Most Recent
        await expect(picker.getByTestId("queue-latest-option")).toBeFocused(
          ready
        );
        await page.keyboard.press("Enter");
        await expect(
          picker.getByText("Unsubmitted", { exact: true })
        ).toBeVisible(ready);
        const openedMs = Math.round(performance.now() - started);
        console.log(
          `[Practice startup] Cached draft ${draftMs}ms, keyboard preview ${openedMs}ms, first response still held`
        );
        await picker
          .getByRole("button", { name: /^More Actions for / })
          .click();
        await expect(
          page.getByRole("menuitem", { name: "Delete Queue" })
        ).toBeDisabled(ready);
        await page.keyboard.press("Escape");
        await picker.getByRole("button", { name: "Close dialog" }).click();

        await page.setViewportSize({ width: 390, height: 844 });
        await page
          .getByRole("button", { name: "More options", exact: true })
          .tap();
        await expect(addMore).toBeDisabled(ready);
        await page.keyboard.press("Escape");
        await ttPage.practiceQueuePicker.tap();
        await picker.getByTestId("queue-latest-option").tap();
        await expect(
          picker.getByText("Unsubmitted", { exact: true })
        ).toBeVisible(ready);
        await expect(ttPage.practiceStartQueue).toBeDisabled(ready);
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
      await expect(ttPage.practiceStartQueue).toBeEnabled({ timeout: 20000 });
      await picker.getByRole("button", { name: "Close dialog" }).tap();
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(rating).toBeEnabled({ timeout: 10000 });
      await expect(rating).toHaveText(/Again/i, ready);
      await expect(ttPage.submitEvaluationsButton).toBeEnabled(ready);
    });
  });

  test("should offer Start in the picker on rollover and keep queue stable while incomplete", async ({
    page,
    context,
    testUser,
  }) => {
    await ttPage.expectTodayAction("current");

    const initialQueue = await expectQueueMatchesGrid(
      page,
      testUser.repertoireId
    );
    const initialStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );
    expect(normalizeWindowStartUtc(initialStorage.queueDate ?? "")).toBe(
      normalizeWindowStartUtc(initialQueue.windowStartUtc)
    );
    expect(initialStorage.manualFlag).toBe("false");

    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.expectTodayAction("start");

    const afterQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const afterStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );

    expect(afterQueue.windowStartUtc).toBe(initialQueue.windowStartUtc);
    expect(afterQueue.tuneOrder).toEqual(initialQueue.tuneOrder);
    expect(afterStorage.queueDate).toBe(initialStorage.queueDate);
    expect(afterStorage.manualFlag).toBe(initialStorage.manualFlag);

    currentDate = await advanceDays(context, 1, currentDate);
    await page.waitForTimeout(ROLLOVER_WAIT_MS);

    const afterSecondQueue = await getQueueSnapshot(
      page,
      testUser.repertoireId
    );
    expect(afterSecondQueue.windowStartUtc).toBe(initialQueue.windowStartUtc);
    expect(afterSecondQueue.tuneOrder).toEqual(initialQueue.tuneOrder);
  });

  test("keeps a draft on its entry through Cancel, Start and reopening the original queue", async ({
    page,
    context,
    testUser,
  }) => {
    const source = await page.evaluate(
      (rep) => window.__ttTestApi!.getQueueInfo(rep),
      testUser.repertoireId
    );
    const tune = primaryTuneIds[0];
    await ttPage.setRowEvaluation(
      ttPage.getRowInPracticeGridByTuneId(tune),
      "again"
    );
    await expect(ttPage.submitEvaluationsButton).toBeEnabled({
      timeout: 10000,
    });
    await ttPage.expectTodayAction("current");
    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.openPracticeQueuePicker();
    await ttPage.practiceStartQueue.click();
    const leave = page.getByRole("alertdialog");
    await expect(leave).toContainText("1 rating is waiting for Submit", {
      timeout: 10000,
    });
    await expect(leave).toContainText("1 tune is still to practice", {
      timeout: 10000,
    });
    await leave.getByRole("button", { name: "Cancel" }).click();
    await page
      .getByRole("button", { name: "Close dialog", exact: true })
      .click();
    await expect(page.getByTestId(`recall-eval-${tune}`)).toHaveText(/Again/i, {
      timeout: 10000,
    });
    await ttPage.openTodaysQueue();
    await ttPage.openPracticeQueuePicker();
    const original = new Date(
      `${source.queueDate}T12:00:00`
    ).toLocaleDateString("en-US", { dateStyle: "long" });
    await page
      .getByRole("dialog", { name: "Select Practice Queue" })
      .getByRole("button", { name: new RegExp(original) })
      .click();
    await expect(page.getByText("Unsubmitted", { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Close dialog" }).click();
    await expect(page.getByTestId(`recall-eval-${tune}`)).toHaveText(/Again/i, {
      timeout: 10000,
    });
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(
      page.getByRole("status").filter({ hasText: "Practice Again" })
    ).toContainText("Show Submitted", { timeout: 10000 });
  });

  test("shows both practice workflows and returns from Help to the open queue", async ({
    page,
  }) => {
    await ttPage.openPracticeQueuePicker();
    const picker = page.getByRole("dialog", { name: "Select Practice Queue" });
    const tunes = picker.getByRole("list", { name: "Tunes in this queue" });
    await expect(tunes.getByRole("listitem")).toHaveCount(2, {
      timeout: 10000,
    });
    const before = await tunes.allTextContents();
    const help = picker.getByRole("button", { name: "Practice Queue Help" });
    await help.click();
    const guide = page.getByRole("dialog", { name: "Practice Help" });
    await expect(
      guide.getByText(/a saved list of tunes from your repertoire/)
    ).toBeVisible({ timeout: 10000 });
    await expect(
      guide.getByText("Daily practice", { exact: true })
    ).toBeVisible({ timeout: 10000 });
    await expect(
      guide.getByText("Practice when you like", { exact: true })
    ).toBeVisible({ timeout: 10000 });
    const question = guide.getByText("How do I pick up where I left off?");
    await expect(
      guide.getByRole("heading", { name: "Practice Help", exact: true })
    ).toBeFocused({ timeout: 10000 });
    await page.keyboard.press("Tab");
    await expect(
      guide.getByRole("button", { name: "Close Practice Help" })
    ).toBeFocused({ timeout: 10000 });
    await page.keyboard.press("Tab");
    await expect(question).toBeFocused({ timeout: 10000 });
    await page.keyboard.press("Enter");
    await expect(guide.getByText(/Still working on Monday/)).toBeVisible({
      timeout: 10000,
    });
    await page.keyboard.press("Escape");
    await expect(help).toBeFocused({ timeout: 10000 });
    await expect(tunes).toBeVisible({ timeout: 10000 });
    expect(await tunes.allTextContents()).toEqual(before);
  });

  test("deletes the last queue only after confirmation and stays empty on reload", async ({
    page,
  }) => {
    const tune = primaryTuneIds[0];
    await ttPage.setRowEvaluation(
      ttPage.getRowInPracticeGridByTuneId(tune),
      "again"
    );
    await expect(ttPage.submitEvaluationsButton).toBeEnabled({
      timeout: 10000,
    });
    await ttPage.openPracticeQueuePicker();
    const picker = page.getByRole("dialog", { name: "Select Practice Queue" });
    const requestDelete = async () => {
      await picker.getByRole("button", { name: /^More Actions for / }).click();
      await page.getByRole("menuitem", { name: "Delete Queue" }).click();
    };
    await requestDelete();
    const prompt = page.getByRole("alertdialog");
    await expect(prompt).toContainText("1 unsubmitted rating", {
      timeout: 10000,
    });
    await expect(prompt.getByRole("button", { name: "Cancel" })).toBeFocused({
      timeout: 10000,
    });
    await page.keyboard.press("Escape");
    await expect(picker.getByText("Unsubmitted", { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await requestDelete();
    await prompt.getByRole("button", { name: "Delete Queue" }).click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    const empty = picker.getByText("No saved queues on this device.");
    await expect(empty).toBeVisible({ timeout: 10000 });
    await expect(ttPage.practiceStartQueue).toBeFocused({ timeout: 10000 });
    await triggerManualSync(page);
    await waitForSync(page);
    await page.reload();
    await ttPage.openPracticeQueuePicker();
    await expect(ttPage.practiceStartQueue).toBeEnabled({ timeout: 20000 });
    await expect(empty).toBeVisible({ timeout: 10000 });
    await ttPage.practiceStartQueue.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(picker.getByTestId("practice-today-open")).toBeVisible({
      timeout: 10000,
    });
    await expect(picker.getByText("To play", { exact: true })).toHaveCount(2, {
      timeout: 10000,
    });
  });

  test("should offer Start after reload and keep incomplete queue window stable", async ({
    page,
    context,
    testUser,
  }) => {
    const initialQueue = await expectQueueMatchesGrid(
      page,
      testUser.repertoireId
    );

    currentDate = await advanceDays(context, 1, currentDate);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForTestApi(page);
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 20000 });
    await ttPage.expectTodayAction("start");

    const reloadedQueue = await getQueueSnapshot(page, testUser.repertoireId);
    expect(reloadedQueue.windowStartUtc).toBe(initialQueue.windowStartUtc);
    expect(reloadedQueue.tuneOrder).toEqual(initialQueue.tuneOrder);

    const reloadedStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );
    expect(normalizeWindowStartUtc(reloadedStorage.queueDate ?? "")).toBe(
      normalizeWindowStartUtc(initialQueue.windowStartUtc)
    );
    expect(reloadedStorage.manualFlag).toBe("false");
  });

  test("should leave unfinished practice only after confirming Start", async ({
    page,
    context,
    testUser,
  }) => {
    const initialQueue = await expectQueueMatchesGrid(
      page,
      testUser.repertoireId
    );
    const initialStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );
    expect(normalizeWindowStartUtc(initialStorage.queueDate ?? "")).toBe(
      normalizeWindowStartUtc(initialQueue.windowStartUtc)
    );
    expect(initialStorage.manualFlag).toBe("false");

    // Setting the first row evaluation to "again", will allow us to
    // properly observe if a new queue is generated on date rollover
    const rows = ttPage.getRows("scheduled");
    const firstRow = rows.first();

    await ttPage.setRowEvaluation(firstRow, "again");
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.expectTodayAction("start");

    await ttPage.openPracticeQueuePicker();
    await ttPage.practiceStartQueue.click();
    const leave = page.getByRole("alertdialog");
    await expect(leave).toContainText("still to practice", { timeout: 10000 });
    await leave.getByRole("button", { name: "Cancel" }).click();
    expect(
      (await getQueueSnapshot(page, testUser.repertoireId)).windowStartUtc
    ).toBe(initialQueue.windowStartUtc);
    await ttPage.practiceStartQueue.click();
    await leave.getByRole("button", { name: "Start New Queue" }).click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(page.getByTestId("practice-today-open")).toBeVisible({
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Close dialog" }).click();

    await expect
      .poll(
        async () =>
          (await getQueueSnapshot(page, testUser.repertoireId)).windowStartUtc,
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .not.toBe(initialQueue.windowStartUtc);

    const refreshedQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const refreshedPendingCount = refreshedQueue.rows.filter(
      (row: { completed_at: string | null }) => !row.completed_at
    ).length;

    if (refreshedPendingCount > 0) {
      await expect
        .poll(async () => await ttPage.getRows("scheduled").count(), {
          timeout: 10000,
          intervals: [200, 500, 1000],
        })
        .toBeGreaterThan(0);
    }

    const refreshedVisibleCount = await ttPage.getRows("scheduled").count();
    const refreshedStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );

    expect(refreshedVisibleCount).toBeLessThanOrEqual(refreshedPendingCount);

    expect(refreshedQueue.windowStartUtc).not.toBe(initialQueue.windowStartUtc);
    expect(
      (
        await page.evaluate(
          (rep) => window.__ttTestApi!.getQueueInfo(rep),
          testUser.repertoireId
        )
      ).queueDate
    ).toBe("2025-07-21");
    expect(refreshedStorage.queueDate).not.toBe(initialStorage.queueDate);
    expect(normalizeWindowStartUtc(refreshedStorage.queueDate ?? "")).toBe(
      normalizeWindowStartUtc(refreshedQueue.windowStartUtc)
    );
    expect(refreshedStorage.manualFlag).toBe("false");
  });

  test("should start a new day without a leave warning after completing the queue", async ({
    page,
    context,
    testUser,
  }) => {
    const initialQueue = await expectQueueMatchesGrid(
      page,
      testUser.repertoireId
    );

    const rows = ttPage.getRows("scheduled");
    const firstRow = rows.first();
    const secondRow = rows.nth(1);

    // Complete all tunes in the queue
    await ttPage.setRowEvaluation(firstRow, "good");
    await ttPage.setRowEvaluation(secondRow, "good");
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    await expect
      .poll(
        async () => {
          const rows = await getQueueRows(page, testUser.repertoireId);
          return rows.every(
            (row: { completed_at: string | null }) => !!row.completed_at
          );
        },
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .toBe(true);

    // Finishing the list still leaves the musician in the same queue the next day.
    currentDate = await advanceDays(context, 1, currentDate);
    await page.waitForTimeout(ROLLOVER_WAIT_MS);
    await ttPage.expectTodayAction("start");

    // Browsing the picker preserves the old queue.
    const queueWhileBannerVisible = await getQueueSnapshot(
      page,
      testUser.repertoireId
    );
    expect(queueWhileBannerVisible.windowStartUtc).toBe(
      initialQueue.windowStartUtc
    );

    await ttPage.openPracticeQueuePicker();
    await ttPage.practiceStartQueue.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(page.getByRole("alertdialog")).toBeHidden({ timeout: 10000 });
    await expect(
      page.getByRole("dialog", { name: "Select Practice Queue" })
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("practice-today-open")).toBeVisible({
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Close dialog" }).click();

    await expect
      .poll(
        async () =>
          (await getQueueSnapshot(page, testUser.repertoireId)).windowStartUtc,
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .not.toBe(initialQueue.windowStartUtc);

    const refreshedQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const refreshedStorage = await getQueueStorage(
      page,
      testUser.userId,
      testUser.repertoireId
    );
    expect(normalizeWindowStartUtc(refreshedStorage.queueDate ?? "")).toBe(
      normalizeWindowStartUtc(refreshedQueue.windowStartUtc)
    );
    expect(refreshedStorage.manualFlag).toBe("false");

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForTestApi(page);
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 20000 });
    await ttPage.expectTodayAction("current");

    const reloadedQueue = await getQueueSnapshot(page, testUser.repertoireId);
    expect(reloadedQueue.windowStartUtc).toBe(refreshedQueue.windowStartUtc);
    expect(reloadedQueue.tuneOrder).toEqual(refreshedQueue.tuneOrder);
    expect(reloadedQueue.windowStartUtc).not.toBe(initialQueue.windowStartUtc);
  });

  test("should keep incomplete queue stable after local reset and reload", async ({
    page,
    testUser,
  }) => {
    await ttPage.expectTodayAction("current");

    const firstRow = ttPage.getRows("scheduled").first();
    await ttPage.setRowEvaluation(firstRow, "again");
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect
      .poll(
        async () => {
          const rows = await getQueueRows(page, testUser.repertoireId);
          return rows.some(
            (row: { completed_at: string | null }) => !!row.completed_at
          );
        },
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .toBe(true);

    const afterEvalQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const expectedPendingOrder = getPendingTuneOrder(afterEvalQueue.rows);

    expect(expectedPendingOrder.length).toBeGreaterThan(0);

    await resetLocalDbAndReopenPractice(page, testUser.userId);

    const queueAfterReset = await getQueueSnapshot(page, testUser.repertoireId);
    const pendingAfterReset = getPendingTuneOrder(queueAfterReset.rows);

    expect(normalizeWindowStartUtc(queueAfterReset.windowStartUtc)).toBe(
      normalizeWindowStartUtc(afterEvalQueue.windowStartUtc)
    );
    expect(pendingAfterReset).toEqual(expectedPendingOrder);
    expect(getQueueSignature(queueAfterReset.rows)).toEqual(
      getQueueSignature(afterEvalQueue.rows)
    );
  });

  test("should keep incomplete queue stable after rollover then local reset", async ({
    page,
    context,
    testUser,
  }) => {
    await ttPage.expectTodayAction("current");

    const firstRow = ttPage.getRows("scheduled").first();
    await ttPage.setRowEvaluation(firstRow, "again");
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect
      .poll(
        async () => {
          const rows = await getQueueRows(page, testUser.repertoireId);
          return rows.some(
            (row: { completed_at: string | null }) => !!row.completed_at
          );
        },
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .toBe(true);

    const afterEvalQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const expectedPendingOrder = getPendingTuneOrder(afterEvalQueue.rows);
    expect(expectedPendingOrder.length).toBeGreaterThan(0);

    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.expectTodayAction("start");

    await resetLocalDbAndReopenPractice(page, testUser.userId);
    await ttPage.expectTodayAction("start");

    const queueAfterReset = await getQueueSnapshot(page, testUser.repertoireId);
    const pendingAfterReset = getPendingTuneOrder(queueAfterReset.rows);

    expect(normalizeWindowStartUtc(queueAfterReset.windowStartUtc)).toBe(
      normalizeWindowStartUtc(afterEvalQueue.windowStartUtc)
    );
    expect(pendingAfterReset).toEqual(expectedPendingOrder);
    expect(getQueueSignature(queueAfterReset.rows)).toEqual(
      getQueueSignature(afterEvalQueue.rows)
    );
  });

  test("keeps the rating on Cancel and discards it only after confirming removal", async ({
    page,
  }) => {
    const ready = { timeout: 15000 };
    const [tune, other] = primaryTuneIds;
    const row = ttPage.getRowInPracticeGridByTuneId(tune);
    await ttPage.setRowEvaluation(row, "good");
    await page.waitForLoadState("networkidle", ready);
    await expect(ttPage.submitEvaluationsButton).toBeEnabled(ready);
    await ttPage.setGridRowChecked(tune, ttPage.practiceGrid);
    const remove = page.getByTestId("practice-remove");
    await remove.click();
    const prompt = page.getByRole("alertdialog");
    await expect(prompt).toContainText("Discard unsubmitted ratings", ready);
    const cancel = prompt.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused(ready);
    await cancel.click();
    await expect(row.getByTestId(`recall-eval-${tune}`)).toHaveText(
      /Good/i,
      ready
    );
    await expect(ttPage.submitEvaluationsButton).toBeEnabled(ready);

    await remove.click();
    await prompt
      .getByRole("button", { name: "Remove from Practice Queue" })
      .click();
    await page.waitForLoadState("networkidle", ready);
    await expect(row).toBeHidden(ready);
    await expect(ttPage.getRowInPracticeGridByTuneId(other)).toBeVisible(ready);
    await expect(ttPage.submitEvaluationsButton).toBeDisabled(ready);
  });

  test("removes only the selected queue entry and keeps its repertoire pin", async ({
    page,
    testUser,
  }) => {
    const ready = { timeout: 15000 };
    const [removed, kept] = primaryTuneIds;
    const pinId = `practice-pin-${removed}`;
    const pin = ttPage.practiceGrid.getByTestId(pinId);
    await expect(pin).toHaveAttribute("aria-pressed", "false", ready);
    await pin.click();
    await page.waitForLoadState("networkidle", ready);
    await expect(pin).toHaveAttribute("aria-pressed", "true", ready);

    await ttPage.setGridRowChecked(removed, ttPage.practiceGrid);
    await page.getByTestId("practice-remove").click();
    await page.waitForLoadState("networkidle", ready);
    await expect(ttPage.getRowInPracticeGridByTuneId(removed)).toBeHidden(
      ready
    );
    await expect(ttPage.getRowInPracticeGridByTuneId(kept)).toBeVisible(ready);
    expect(
      (await getQueueSnapshot(page, testUser.repertoireId)).tuneOrder
    ).toEqual([kept]);

    await ttPage.navigateToTab("repertoire");
    const repertoirePin = ttPage.repertoireGrid.getByTestId(pinId);
    await expect(repertoirePin).toHaveAttribute("aria-pressed", "true", ready);
    await repertoirePin.click();
    await page.waitForLoadState("networkidle", ready);
    await expect(repertoirePin).toHaveAttribute("aria-pressed", "false", ready);
  });

  test("keeps the picker open and counts one tune across two instruments", async ({
    page,
    testUser,
    testUserKey,
  }) => {
    const ready = { timeout: 15000 };
    const secondary = await ensureRepertoireWithTunes(
      testUserKey,
      testUser.userId,
      REPERTOIRE_B_NAME,
      primaryTuneIds,
      currentDate
    );
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await resetLocalDbAndReopenPractice(page, testUser.userId);
      await ttPage.openPracticeQueuePicker();
      const picker = page.getByRole("dialog", {
        name: "Select Practice Queue",
      });
      await picker.getByRole("checkbox", { name: REPERTOIRE_B_NAME }).check();
      await picker.getByLabel("Tunes to practice").fill("1");
      await ttPage.practiceStartQueue.click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Start New Queue" })
        .click();
      await page.waitForLoadState("networkidle", ready);

      const combined = picker
        .getByRole("region", { name: "Combined queues" })
        .getByRole("button");
      const preview = picker
        .getByRole("list", { name: "Tunes in this queue" })
        .getByRole("listitem");
      await expect(combined).toHaveAttribute("aria-current", "true", ready);
      await expect(preview).toHaveCount(1, ready);
      const single = picker.getByTestId("queue-latest-option");
      await single.click();
      await page.waitForLoadState("networkidle", ready);
      await expect(single).toHaveAttribute("aria-current", "true", ready);
      await expect(preview).toHaveCount(2, ready);
      await combined.click();
      await page.waitForLoadState("networkidle", ready);
      await expect(preview).toHaveCount(1, ready);
      await picker.getByRole("button", { name: "Close dialog" }).click();
      await expect(picker).toBeHidden(ready);

      // Both repertoires contain the tune, but only the original queue owns an entry.
      const rows = ttPage.getRows("scheduled");
      await expect(rows).toHaveCount(1, ready);
      const menu = rows.getByTestId("practice-instrument-menu");
      await menu.click();
      await page.getByTestId(`instrument-${secondary}`).click();
      await page.waitForLoadState("networkidle", ready);
      await expect(menu).toHaveAccessibleName(
        /Irish Fiddle.*Not scheduled/,
        ready
      );
      expect(await getQueueRows(page, secondary)).toHaveLength(0);
      await ttPage.setRowEvaluation(rows, "good");
      await page.waitForLoadState("networkidle", ready);
      await expect(menu).toHaveAccessibleName(/Good.*Pending/, ready);
      expect(await getQueueRows(page, secondary)).toHaveLength(1);

      // Switch back on a phone. The other instrument's draft remains submittable.
      await page.setViewportSize({ width: 390, height: 844 });
      const select = rows.getByTestId("practice-instrument-select");
      await expect(select).toHaveValue(secondary, ready);
      await select.selectOption(testUser.repertoireId);
      await page.waitForLoadState("networkidle", ready);
      await expect(select).toHaveValue(testUser.repertoireId, ready);
      await expect(rows.getByTestId(/^recall-eval-/)).toHaveText(
        /Not Set/i,
        ready
      );
      await ttPage.submitEvaluationsButton.click();
      await page.waitForLoadState("networkidle", ready);
      await expect(
        page.getByText(/1 of 1 tunes practiced · 1 evaluation submitted/)
      ).toBeVisible(ready);
      await triggerManualSync(page);
      await waitForSync(page);
    } finally {
      await cleanupRepertoire(testUserKey, secondary);
    }
  });

  test("should preserve queues when switching repertoires", async ({
    page,
    testUser,
    testUserKey,
  }) => {
    let repertoireBId: string | null = null;
    try {
      repertoireBId = await ensureRepertoireWithTunes(
        testUserKey,
        testUser.userId,
        REPERTOIRE_B_NAME,
        [TEST_TUNE_MORRISON_ID],
        currentDate
      );

      await resetLocalDbAndReopenPractice(page, testUser.userId);

      const repertoireAName = normalizeRepertoireLabel(
        (await ttPage.repertoireDropdownButton.textContent()) || ""
      );
      if (!repertoireAName) {
        throw new Error(
          "Primary repertoire selection is empty; cannot switch back in UI"
        );
      }

      const queueA = await getQueueSnapshot(page, testUser.repertoireId);

      await selectRepertoireByName(page, REPERTOIRE_B_NAME);
      if (!repertoireBId) {
        throw new Error("Secondary repertoire ID missing after creation");
      }
      await ttPage.openTodaysQueue();
      await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10000 });
      const queueB = await getQueueSnapshot(page, repertoireBId);
      expect(queueB.tuneOrder).not.toEqual(queueA.tuneOrder);

      await selectRepertoireByName(page, repertoireAName);
      const queueAAfter = await getQueueSnapshot(page, testUser.repertoireId);
      expect(queueAAfter.windowStartUtc).toBe(queueA.windowStartUtc);
      expect(queueAAfter.tuneOrder).toEqual(queueA.tuneOrder);
    } finally {
      if (repertoireBId) {
        await cleanupRepertoire(testUserKey, repertoireBId);
      }
    }
  });

  test("should allow top-nav controls while continuing an older queue", async ({
    context,
  }) => {
    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.expectTodayAction("start");

    // Dismiss setup notifications before opening a menu. Once open, clicking
    // a toast would also dismiss the menu and the next click would reopen it.
    await ttPage.clickWithToastRecovery(ttPage.logoDropdownButton, {
      timeout: 3000,
    });
    await expect(ttPage.logoDropdownPanel).toBeVisible({ timeout: 10000 });
    await ttPage.logoDropdownButton.click({ timeout: 10000 });
    await expect(ttPage.logoDropdownPanel).toBeHidden({ timeout: 10000 });

    await ttPage.clickWithToastRecovery(ttPage.repertoireDropdownButton, {
      timeout: 3000,
    });
    await expect(ttPage.topNavManageRepertoiresPanel).toBeVisible({
      timeout: 10000,
    });
    await ttPage.repertoireDropdownButton.click({ timeout: 10000 });
    await expect(ttPage.topNavManageRepertoiresPanel).toBeHidden({
      timeout: 10000,
    });

    await ttPage.clickWithToastRecovery(ttPage.userMenuButton, {
      timeout: 3000,
    });
    await expect(ttPage.userMenuPanel).toBeVisible({ timeout: 10000 });
    await ttPage.userMenuButton.click({ timeout: 10000 });
    await expect(ttPage.userMenuPanel).toBeHidden({ timeout: 10000 });

    await ttPage.clickWithToastRecovery(ttPage.databaseStatusButton, {
      timeout: 3000,
    });
    await expect(ttPage.databaseDropdownPanel).toBeVisible({ timeout: 10000 });
    await ttPage.databaseStatusButton.click({ timeout: 10000 });
    await expect(ttPage.databaseDropdownPanel).toBeHidden({ timeout: 10000 });
  });

  /**
   * Regression test for the bug where completing all tunes in the current queue
   * caused the UI to jump to a stale old queue date (e.g. 2/25) because
   * getLatestActiveQueueWindow preferred the latest *incomplete* window over
   * the chronologically latest window.
   *
   * Scenario: An old queue (12 days ago) has one incomplete row. The current
   * queue (today) is fully completed. On date rollover, the queue should
   * auto-advance to today+1, NOT jump back to the old date.
   */
  test("should not jump to stale queue when current queue is complete and old queue has incomplete rows", async ({
    page,
    context,
    testUser,
    testUserKey,
  }) => {
    const initialQueue = await expectQueueMatchesGrid(
      page,
      testUser.repertoireId
    );

    // Insert a stale old queue row with an incomplete entry via Supabase.
    // This simulates a previous queue that was never fully completed.
    const { supabase } = await getTestUserClient(testUserKey);
    const staleDate = new Date(currentDate);
    staleDate.setUTCDate(staleDate.getUTCDate() - 12);
    const staleWindowStart = new Date(
      Date.UTC(
        staleDate.getUTCFullYear(),
        staleDate.getUTCMonth(),
        staleDate.getUTCDate(),
        0,
        0,
        0,
        0
      )
    );
    const staleWindowStartIso = staleWindowStart.toISOString();
    const staleWindowEnd = new Date(staleWindowStart);
    staleWindowEnd.setUTCDate(staleWindowEnd.getUTCDate() + 1);
    const staleWindowEndIso = staleWindowEnd.toISOString();
    const nowIso = currentDate.toISOString();

    // Use a catalog tune that's not in the current queue to avoid conflicts
    const staleTuneRef = TEST_TUNE_MORRISON_ID;
    const staleRowId = randomUUID();
    const { error: insertError } = await supabase
      .from("daily_practice_queue")
      .insert({
        id: staleRowId,
        user_ref: testUser.userId,
        repertoire_ref: testUser.repertoireId,
        tune_ref: staleTuneRef,
        window_start_utc: staleWindowStartIso,
        window_end_utc: staleWindowEndIso,
        bucket: 1,
        order_index: 0,
        snapshot_coalesced_ts: staleWindowStartIso,
        generated_at: nowIso,
        active: true,
        sync_version: 1,
        last_modified_at: nowIso,
        // completed_at is NULL → this row is "incomplete"
      });
    expect(
      insertError,
      `Failed to insert stale queue row: ${insertError?.message}`
    ).toBeNull();

    // Resync so the stale row appears in local DB
    await resetLocalDbAndReopenPractice(page, testUser.userId);

    // Queue should still be on the current date, not the stale one
    const queueAfterSync = await getQueueSnapshot(page, testUser.repertoireId);
    expect(queueAfterSync.windowStartUtc).toBe(initialQueue.windowStartUtc);

    // Complete all tunes in the current queue
    const rows = ttPage.getRows("scheduled");
    const rowCount = await rows.count();
    for (let i = 0; i < rowCount; i++) {
      await ttPage.setRowEvaluation(rows.nth(i), "good");
    }
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    // Confirm all rows are completed
    await expect
      .poll(
        async () => {
          const queueRows = await getQueueRows(page, testUser.repertoireId);
          return queueRows.every(
            (row: { completed_at: string | null }) => !!row.completed_at
          );
        },
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .toBe(true);

    // Advance date. The banner should remain visible until the user refreshes,
    // but the refresh must NOT jump back to the stale queue date.
    currentDate = await advanceDays(context, 1, currentDate);
    await page.waitForTimeout(ROLLOVER_WAIT_MS);

    await ttPage.expectTodayAction("start");
    await ttPage.openTodaysQueue();

    // The queue window should have advanced to today, NOT to the stale date
    await expect
      .poll(
        async () =>
          (await getQueueSnapshot(page, testUser.repertoireId)).windowStartUtc,
        { timeout: 15000, intervals: [200, 500, 1000] }
      )
      .not.toBe(initialQueue.windowStartUtc);

    const refreshedQueue = await getQueueSnapshot(page, testUser.repertoireId);
    const refreshedDatePortion = refreshedQueue.windowStartUtc.slice(0, 10);
    const staleDatePortion = staleWindowStartIso.slice(0, 10);

    // CRITICAL: must NOT have jumped to the stale old queue date
    expect(
      refreshedDatePortion,
      `Queue jumped to stale date ${staleDatePortion} instead of advancing to today`
    ).not.toBe(staleDatePortion);

    // Should be on today's date (the advanced date)
    expect(refreshedDatePortion).toBe(currentDate.toISOString().slice(0, 10));

    // Clean up: remove the stale queue row (scoped to this test's inserted id)
    const { data: deletedStaleRows, error: deleteStaleError } = await supabase
      .from("daily_practice_queue")
      .delete()
      .eq("id", staleRowId)
      .eq("user_ref", testUser.userId)
      .select("id");

    // Ensure cleanup behaved as expected and only removed this test's row
    expect(deleteStaleError).toBeNull();
    expect(deletedStaleRows?.length).toBe(1);
  });

  /**
   * Regression test for the bug where the date-rollover banner did not clear
   * when another device created a new queue for today (delivered via sync).
   *
   * Scenario: Queue is incomplete, date advances, banner appears. Then a new
   * queue for "today" is inserted via Supabase (simulating another device)
   * and synced. After resync, the banner should clear because the queue date
   * now matches the wall-clock date.
   */
  test("should identify today’s open queue when sync delivers it", async ({
    page,
    context,
    testUser,
    testUserKey,
  }) => {
    // The picker identifies the exact open queue.
    await ttPage.expectTodayAction("current");

    // Advancing the date leaves the incomplete queue open.
    currentDate = await advanceDays(context, 1, currentDate);
    await ttPage.expectTodayAction("start");

    // Simulate another device creating a new queue for "today" via Supabase
    const { supabase } = await getTestUserClient(testUserKey);
    const todayWindowStart = new Date(
      Date.UTC(
        currentDate.getUTCFullYear(),
        currentDate.getUTCMonth(),
        currentDate.getUTCDate(),
        0,
        0,
        0,
        0
      )
    );
    const todayWindowStartIso = todayWindowStart.toISOString();
    const todayWindowEnd = new Date(todayWindowStart);
    todayWindowEnd.setUTCDate(todayWindowEnd.getUTCDate() + 1);
    const todayWindowEndIso = todayWindowEnd.toISOString();
    const nowIso = currentDate.toISOString();

    const todayRowId = randomUUID();
    const { error: insertError } = await supabase
      .from("daily_practice_queue")
      .insert({
        id: todayRowId,
        user_ref: testUser.userId,
        repertoire_ref: testUser.repertoireId,
        tune_ref: primaryTuneIds[0],
        window_start_utc: todayWindowStartIso,
        window_end_utc: todayWindowEndIso,
        bucket: 1,
        order_index: 0,
        snapshot_coalesced_ts: todayWindowStartIso,
        generated_at: nowIso,
        active: true,
        sync_version: 1,
        last_modified_at: nowIso,
      });
    expect(
      insertError,
      `Failed to insert today's queue row: ${insertError?.message}`
    ).toBeNull();

    // Resync to pick up the new queue from "another device"
    await resetLocalDbAndReopenPractice(page, testUser.userId);

    // The newly synced queue now matches the local date.
    await ttPage.expectTodayAction("current");

    // Verify the queue resolved to today's date
    const queueAfterSync = await getQueueSnapshot(page, testUser.repertoireId);
    expect(queueAfterSync.windowStartUtc.slice(0, 10)).toBe(
      currentDate.toISOString().slice(0, 10)
    );

    // Clean up: remove the inserted queue row (scoped to this test's inserted id)
    const { data: deletedTodayRows, error: deleteTodayError } = await supabase
      .from("daily_practice_queue")
      .delete()
      .eq("id", todayRowId)
      .eq("user_ref", testUser.userId)
      .select("id");

    // Ensure cleanup behaved as expected and only removed this test's row
    expect(deleteTodayError).toBeNull();
    expect(deletedTodayRows?.length).toBe(1);
  });
});
