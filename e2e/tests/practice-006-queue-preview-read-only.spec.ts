/**
 * PRACTICE-006 (high priority) checks that browsing a missing date is read-only.
 * One flow compares queue rows, drafts, notes and the sync outbox across an offline
 * preview, reconnect, reload and a second device, then opens a synced arrival.
 * A separate flow adds a tune through Repertoire. Both run on desktop and mobile.
 */

import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import {
  TEST_TUNE_KESH_ID as extraTune,
  TEST_TUNE_BANISH_ID as tuneId,
} from "../../tests/fixtures/test-data";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  navigateToTabForTest,
  seedUserRepertoire,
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
  const picker = new TuneTreesPage(page).practiceQueuePicker;
  await picker.press("Enter");
  await page.getByLabel("Custom Date").fill(date);
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(page.getByTestId("queue-date-selector-backdrop")).toBeHidden({
    timeout: 10000,
  });
  await expect(picker).toBeFocused();
}

function dayAfter(date: string, days: number) {
  return new Date(
    Date.parse(`${date.slice(0, 10)}T00:00:00Z`) + days * 86_400_000
  )
    .toISOString()
    .slice(0, 10);
}

function savedWork(
  page: Page,
  repertoireId: string,
  noteId: string,
  start: string
) {
  return page.evaluate(
    async (args) => {
      const api = window.__ttTestApi!;
      const draft = await api.getPracticeDraft(
        args.repertoireId,
        args.tuneId,
        args.start
      );
      const note = await api.getLocalRecord("note", args.noteId);
      return {
        windows: await api.getAllQueueWindows(args.repertoireId),
        queue: await api.getPracticeQueue(args.repertoireId),
        entry: draft?.queueEntryId,
        privateText: draft?.notePrivate,
        publicText: draft?.notePublic,
        panelText: note?.note_text,
      };
    },
    { repertoireId, noteId, start, tuneId }
  );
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
  // Both flows include remote fixture setup and a complete sync after the action.
  test.describe.configure({ timeout: 120_000 });

  test("previewing a future date leaves saved work and sync untouched", async ({
    page,
    context,
    browser,
    testUser,
    testUserKey,
    storageState,
    baseURL,
  }, testInfo) => {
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
    const noteId = randomUUID();
    const panel = await supabase.from("note").insert({
      id: noteId,
      user_ref: testUser.userId,
      repertoire_ref: repertoireId,
      tune_ref: tuneId,
      note_text: "Keep the bowing notes",
      last_modified_at: new Date().toISOString(),
    });
    expect(panel.error).toBeNull();
    await runTestHook(page, "__forceSyncDownForTest");
    await page.evaluate(
      (args) =>
        window.__ttTestApi!.seedPracticeSubmissionRecovery({
          ...args,
          kind: "notes",
        }),
      { repertoireId, tuneId }
    );
    await runTestHook(page, "__forceSyncUpForTest");
    await waitForSync(page);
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
    // Establish the synced baseline before disconnecting the first browser.
    await expect
      .poll(async () => (await remote()).drafts.length, { timeout: 15000 })
      .toBe(1);
    const before = await remote();
    const current = before.queue[0];
    const readWork = (device: Page) =>
      savedWork(device, repertoireId, noteId, current.window_start_utc);
    const local = await readWork(page);
    expect(local).toMatchObject({
      entry: current.id,
      privateText: "Private text to preserve",
      publicText: "Public text to preserve",
      panelText: "Keep the bowing notes",
    });
    expect(before.drafts[0]).toMatchObject({
      queue_entry_id: current.id,
      note_private: local.privateText,
      note_public: local.publicText,
    });
    expect(before.notes).toContainEqual(
      expect.objectContaining({ id: noteId, note_text: local.panelText })
    );
    expect(await unsentPracticeChanges(page)).toEqual([]);
    // Relative to the saved queue, so setup may safely cross UTC midnight.
    const future = dayAfter(current.queue_date, 5);

    await setOfflineForTest(context, true);
    try {
      // Test API reads otherwise call Supabase Auth, which requires a network.
      // Use the fixture identity only for offline SQLite inspection.
      await page.evaluate(
        (id) => window.__ttTestApi!.setTestUserId(id),
        testUser.userId
      );
      await selectDate(page, future);
      await expectReadOnlyPreview(page, mobile);
      expect(await readWork(page)).toEqual(local);
      expect(await unsentPracticeChanges(page)).toEqual([]);
    } finally {
      await setOfflineForTest(context, false);
      await page.evaluate(() => window.__ttTestApi!.clearTestUserId());
    }
    await runTestHook(page, "__forceSyncUpForTest");
    await waitForSync(page);
    await expect(page.getByTestId("practice-no-queue")).toBeVisible();
    expect(await readWork(page)).toEqual(local);
    expect(await remote()).toEqual(before);

    // Reload drops the preview and returns to the real queue.
    await page.reload();
    await expectRatedQueue(page);
    expect(await readWork(page)).toEqual(local);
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
      expect(await readWork(peer)).toEqual(local);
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

  test("Add to Review after a preview appends to the saved window", async ({
    page,
    testUser,
    testUserKey,
  }) => {
    const { repertoireId } = testUser;
    const practice = new TuneTreesPage(page);
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
    });
    // Add the second tune only after allocation so it cannot be a top-up.
    await seedUserRepertoire(testUser, [extraTune]);
    await runTestHook(page, "__forceSyncDownForTest");
    const { supabase } = await getTestUserClient(testUserKey);
    const readQueue = async () => {
      const { data, error } = await supabase
        .from("daily_practice_queue")
        .select("id, tune_ref, queue_date, window_start_utc")
        .eq("repertoire_ref", repertoireId);
      if (error) throw error;
      return data;
    };
    const before = await readQueue();
    expect(before).toHaveLength(1);
    const [saved] = before;
    await selectDate(page, dayAfter(saved.queue_date, 5));
    await expect(page.getByTestId("practice-no-queue")).toBeVisible({
      timeout: 10000,
    });
    await navigateToTabForTest(page, "repertoire");
    await practice.setGridRowChecked(extraTune, practice.repertoireGrid);
    await practice.clickRepertoireAddToReview();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await waitForSync(page);
    const after = await readQueue();
    expect(after).toHaveLength(2);
    expect(after).toContainEqual(saved);
    expect(after).toContainEqual(
      expect.objectContaining({
        tune_ref: extraTune,
        queue_date: saved.queue_date,
        window_start_utc: saved.window_start_utc,
      })
    );
    expect(await unsentPracticeChanges(page)).toEqual([]);
  });
});
