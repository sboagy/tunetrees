/**
 * PRACTICE-006 checks that browsing a future date without a queue is read-only.
 * One flow compares queue rows, drafts, notes and the sync outbox across an offline
 * preview, reconnect, reload and a second device, then opens a synced arrival.
 * It runs under both the desktop and mobile projects.
 */

import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { TEST_TUNE_BANISH_ID as tuneId } from "../../tests/fixtures/test-data";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  navigateToTabForTest,
  setupForPracticeTestsParallel,
} from "../helpers/practice-scenarios";
import { runTestHook } from "../helpers/practice-view";
import { setOfflineForTest } from "../helpers/sync-error-guard";
import { waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

const PRACTICE_TABLES = [
  "daily_practice_queue",
  "table_transient_data",
  "note",
  "practice_record",
  "repertoire_tune",
];

/** Unsent practice data. Grid and tab preferences may sync at any time. */
async function unsentPracticeChanges(page: Page) {
  const items = await page.evaluate(() =>
    window.__ttTestApi!.getPendingSyncOutboxItems()
  );
  return items.filter((item) => PRACTICE_TABLES.includes(item.tableName));
}

async function selectDate(page: Page, date: string) {
  await new TuneTreesPage(page).openPracticeQueuePicker();
  await page.getByLabel("Custom Date").fill(date);
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(page.getByTestId("queue-date-selector-backdrop")).toBeHidden({
    timeout: 10000,
  });
}

/** Every action that could write to the previewed date is unavailable. */
async function expectReadOnlyPreview(page: Page, mobile: boolean) {
  const practice = new TuneTreesPage(page);
  await expect(page.getByTestId("practice-no-queue")).toBeVisible();
  await expect(page.getByTestId(`recall-eval-${tuneId}`)).toHaveCount(0);
  await expect(practice.submitEvaluationsButton).toBeDisabled();

  if (mobile) await practice.practiceColumnsButton.click();
  await expect(
    page.getByRole("button", { name: "Add More", exact: true })
  ).toBeDisabled();
  if (mobile) await page.keyboard.press("Escape");

  await practice.openPracticeQueuePicker();
  await expect(page.getByTestId("queue-refresh-today")).toBeDisabled();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
}

async function expectRatedQueue(page: Page) {
  await navigateToTabForTest(page, "practice");
  await expect(page.getByTestId(`recall-eval-${tuneId}`)).toHaveText(/Good/i, {
    timeout: 20000,
  });
  await expect(page.getByTestId("practice-no-queue")).toHaveCount(0);
}

test.describe("PRACTICE-006: Read-only queue preview", () => {
  test.use({ timezoneId: "UTC" });

  test("previewing a future date leaves saved work and sync untouched", async ({
    page,
    context,
    browser,
    testUser,
    testUserKey,
    storageState,
    baseURL,
  }, testInfo) => {
    test.setTimeout(120_000);
    const mobile = testInfo.project.name === "Mobile Chrome";
    const { repertoireId } = testUser;
    const practice = new TuneTreesPage(page);
    await practice.setSchedulingPrefs();
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
      startTab: "practice",
    });
    await practice.setRowEvaluation(
      practice.getRowInPracticeGridByTuneId(tuneId),
      "good"
    );
    await waitForSync(page);

    const { supabase } = await getTestUserClient(testUserKey);
    const remote = async () => {
      const results = await Promise.all([
        supabase
          .from("daily_practice_queue")
          .select("*")
          .eq("repertoire_ref", repertoireId)
          .order("id"),
        supabase
          .from("table_transient_data")
          .select("*")
          .eq("repertoire_id", repertoireId),
        supabase
          .from("note")
          .select("*")
          .eq("user_ref", testUser.userId)
          .order("id"),
      ]);
      for (const { error } of results) expect(error).toBeNull();
      const [queue, drafts, notes] = results.map(({ data }) => data ?? []);
      return { queue, drafts, notes };
    };
    await expect
      .poll(async () => (await remote()).drafts.length, { timeout: 15000 })
      .toBe(1);
    const before = await remote();
    const current = before.queue[0];
    const dayAfter = (date: string, days: number) =>
      new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
        .toISOString()
        .slice(0, 10);
    // Relative to the saved queue, so setup may safely cross UTC midnight.
    const future = dayAfter(current.queue_date.slice(0, 10), 5);

    await setOfflineForTest(context, true);
    try {
      await selectDate(page, future);
      await expectReadOnlyPreview(page, mobile);
      expect(await unsentPracticeChanges(page)).toEqual([]);
    } finally {
      await setOfflineForTest(context, false);
    }
    await runTestHook(page, "__forceSyncUpForTest");
    await waitForSync(page);
    await expect(page.getByTestId("practice-no-queue")).toBeVisible();
    expect(await remote()).toEqual(before);

    // Reload drops the preview and returns to the real queue.
    await page.reload();
    await expectRatedQueue(page);
    await selectDate(page, future);
    expect(await unsentPracticeChanges(page)).toEqual([]);

    const peerContext = await browser.newContext({
      storageState,
      baseURL,
      timezoneId: "UTC",
      viewport: page.viewportSize(),
    });
    try {
      const peer = await peerContext.newPage();
      await resetLocalDbAndResync(peer);
      await expectRatedQueue(peer);
      expect(await unsentPracticeChanges(peer)).toEqual([]);
    } finally {
      await peerContext.close();
    }
    expect(await remote()).toEqual(before);

    // A queue saved elsewhere for the previewed date opens without a local write.
    const arrival = await supabase.from("daily_practice_queue").insert({
      ...current,
      id: randomUUID(),
      last_modified_at: new Date().toISOString(),
      queue_date: future,
      window_start_utc: future,
      window_end_utc: dayAfter(future, 1),
    });
    expect(arrival.error).toBeNull();
    await runTestHook(page, "__forceSyncUpForTest");
    await expect(
      page.getByText("The practice queue for this date is now available.")
    ).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId(`recall-eval-${tuneId}`)).toBeVisible();
    expect(await unsentPracticeChanges(page)).toEqual([]);
  });
});
