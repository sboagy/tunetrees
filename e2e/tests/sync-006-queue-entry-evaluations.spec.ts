/**
 * SYNC-006 checks ratings for the same tune on different queues.
 * Exercise offline edits, Delete Queue and Submit, then verify what each device sees after
 * reconnection, synchronization and a local database reopen.
 */

import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { TEST_TUNE_BANISH_ID as tuneId } from "../../tests/fixtures/test-data";
import { setStableDate } from "../helpers/clock-control";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  navigateToTabForTest,
  setupForPracticeTestsParallel,
} from "../helpers/practice-scenarios";
import { runTestHook } from "../helpers/practice-view";
import {
  expectSyncFailures,
  setOfflineForTest,
} from "../helpers/sync-error-guard";
import { getSyncOutboxCount, waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

function draftAt(page: Page, repertoireId: string, windowStart: string) {
  return page.evaluate(
    async (args) => {
      if (!window.__ttTestApi) throw new Error("Practice test API unavailable");
      return window.__ttTestApi.getPracticeDraft(
        args.repertoireId,
        args.tuneId,
        args.windowStart
      );
    },
    { repertoireId, tuneId, windowStart }
  );
}

async function rate(page: Page, value: string) {
  const practice = new TuneTreesPage(page);
  await practice.setRowEvaluation(
    practice.getRowInPracticeGridByTuneId(tuneId),
    value
  );
}

async function selectQueue(page: Page, date: string) {
  await page.getByTitle("Select practice queue date").click();
  await page.getByLabel("Custom Date").fill(date);
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(page.getByTestId("queue-date-selector-backdrop")).toBeHidden({
    timeout: 10000,
  });
}

test.describe("SYNC-006: Queue-entry evaluation ownership", () => {
  test.use({ timezoneId: "UTC", viewport: { width: 1280, height: 900 } });
  test("two clients retain independent drafts through reconnect and submit", async ({
    page,
    browser,
    testUser,
    testUserKey,
    storageState,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const { repertoireId } = testUser;
    await new TuneTreesPage(page).setSchedulingPrefs();
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
      startTab: "practice",
    });
    await waitForSync(page);
    const { supabase } = await getTestUserClient(testUserKey);
    const { data: current, error } = await supabase
      .from("daily_practice_queue")
      .select("*")
      .eq("repertoire_ref", repertoireId)
      .eq("tune_ref", tuneId)
      .single();
    if (error) throw error;
    // Use the saved queue window even if setup crossed UTC midnight.
    const queueDate = current.queue_date.slice(0, 10);
    const queueStart = Date.parse(`${queueDate}T00:00:00Z`);
    const dateDaysAgo = (days: number) =>
      new Date(queueStart - days * 86_400_000).toISOString().slice(0, 10);
    const earlier = dateDaysAgo(3);
    const earlierId = randomUUID();
    const oldQueue = await supabase.from("daily_practice_queue").insert({
      ...current,
      id: earlierId,
      last_modified_at: new Date().toISOString(),
      queue_date: earlier,
      window_start_utc: earlier,
      window_end_utc: dateDaysAgo(2),
    });
    expect(oldQueue.error).toBeNull();
    // The first client already has a sync watermark. Its next incremental pull
    // must deliver this newly inserted parent before either client stages a draft.
    await runTestHook(page, "__forceSyncUpForTest");
    const earlierEntries = await page.evaluate(
      ({ repertoireId, earlier }) =>
        window.__ttTestApi?.getPracticeQueue(
          repertoireId,
          `${earlier}T00:00:00`
        ),
      { repertoireId, earlier }
    );
    expect(earlierEntries).toEqual([
      expect.objectContaining({ id: earlierId }),
    ]);

    // Start from the auth fixture in an independent browser store. Download the
    // shared queue entries before the peer goes offline and records its own rating.
    const peerContext = await browser.newContext({
      storageState,
      baseURL,
      timezoneId: "UTC",
      viewport: { width: 1280, height: 900 },
    });
    try {
      const peer = await peerContext.newPage();
      await resetLocalDbAndResync(peer);
      await navigateToTabForTest(peer, "practice");
      await selectQueue(peer, earlier);
      // Offline SQLite assertions must not call Supabase Auth to resolve the test user.
      await peer.evaluate((userId) => {
        window.__ttTestUserId = userId;
      }, testUser.userId);
      await setOfflineForTest(peerContext, true);
      await rate(peer, "hard");
      await expect
        .poll(() => draftAt(peer, repertoireId, `${earlier}T00:00:00`), {
          timeout: 15000,
        })
        .toMatchObject({ queueEntryId: earlierId, evaluationId: "hard" });
      const offlineDraft = await supabase
        .from("table_transient_data")
        .select("queue_entry_id")
        .eq("queue_entry_id", earlierId);
      expect(offlineDraft.error).toBeNull();
      expect(offlineDraft.data).toEqual([]);
      await rate(page, "good");
      await expect
        .poll(() => draftAt(page, repertoireId, current.window_start_utc), {
          timeout: 15000,
        })
        .toMatchObject({ queueEntryId: current.id, evaluationId: "good" });
      await waitForSync(page);
      await setOfflineForTest(peerContext, false);
      await runTestHook(peer, "__forceSyncUpForTest");
      await waitForSync(peer);
      await runTestHook(page, "__forceSyncUpForTest");
      await expect
        .poll(() => draftAt(peer, repertoireId, current.window_start_utc), {
          timeout: 15000,
        })
        .toMatchObject({ queueEntryId: current.id, evaluationId: "good" });
      await test.step("oosync #96 delivers the delayed draft incrementally", async () => {
        await expect
          .poll(() => draftAt(page, repertoireId, `${earlier}T00:00:00`), {
            timeout: 15000,
          })
          .toMatchObject({ queueEntryId: earlierId, evaluationId: "hard" });
      });
      await setOfflineForTest(peerContext, true);
      // Update the already-synced sibling before the other device submits.
      // This edit will be uploaded after the submitter has advanced its cursor.
      await rate(peer, "easy");
      await expect
        .poll(() => draftAt(peer, repertoireId, `${earlier}T00:00:00`), {
          timeout: 15000,
        })
        .toMatchObject({ queueEntryId: earlierId, evaluationId: "easy" });
      const retained = await draftAt(page, repertoireId, `${earlier}T00:00:00`);
      expect(retained).toMatchObject({
        queueEntryId: earlierId,
        evaluationId: "hard",
      });
      await page.reload();
      await expect(page.getByTestId(`recall-eval-${tuneId}`)).toHaveText(
        /Good/i,
        { timeout: 20000 }
      );
      await new TuneTreesPage(page).submitEvaluationsButton.click();
      await expect(page.getByText(/Successfully submitted/i)).toBeVisible({
        timeout: 15000,
      });
      expect(
        await draftAt(page, repertoireId, current.window_start_utc)
      ).toBeNull();
      expect(await draftAt(page, repertoireId, `${earlier}T00:00:00`)).toEqual(
        retained
      );
      await waitForSync(page);
      const remote = await supabase
        .from("table_transient_data")
        .select("queue_entry_id,evaluation_id")
        .eq("repertoire_id", repertoireId)
        .eq("tune_id", tuneId);
      expect(remote.error).toBeNull();
      expect(remote.data).toEqual([
        { queue_entry_id: earlierId, evaluation_id: "hard" },
      ]);
      await test.step("oosync #95 removes only the submitted draft on the returning device", async () => {
        expect(
          await draftAt(peer, repertoireId, current.window_start_utc)
        ).toMatchObject({
          queueEntryId: current.id,
          evaluationId: "good",
        });
        const incremental = peer.waitForRequest(
          (request) =>
            request.method() === "POST" &&
            request.url().endsWith("/api/sync") &&
            !!request.postDataJSON()?.rowSync?.tables?.table_transient_data
              ?.checkpoint,
          { timeout: 20000 }
        );
        await setOfflineForTest(peerContext, false);
        await runTestHook(peer, "__forceSyncUpForTest");
        await incremental;
        await expect
          .poll(() => draftAt(peer, repertoireId, current.window_start_utc), {
            timeout: 15000,
          })
          .toBeNull();
        await waitForSync(peer);
        await runTestHook(peer, "__forceSyncUpForTest");
        await waitForSync(peer);
        await runTestHook(page, "__forceSyncUpForTest");
        await expect
          .poll(() => draftAt(page, repertoireId, `${earlier}T00:00:00`), {
            timeout: 15000,
          })
          .toMatchObject({ queueEntryId: earlierId, evaluationId: "easy" });
        await peer.reload();
        await navigateToTabForTest(peer, "practice");
        await expect
          .poll(() => draftAt(peer, repertoireId, `${earlier}T00:00:00`), {
            timeout: 15000,
          })
          .toMatchObject({ queueEntryId: earlierId, evaluationId: "easy" });
        expect(
          await draftAt(peer, repertoireId, current.window_start_utc)
        ).toBeNull();
      });
    } finally {
      await peerContext.close();
    }
  });

  test("offline deletion of the older same-date queue reaches a returning device", async ({
    page,
    context,
    browser,
    testUser,
    testUserKey,
    storageState,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const { repertoireId } = testUser;
    const practice = new TuneTreesPage(page);
    await practice.setSchedulingPrefs();
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
      startTab: "practice",
    });
    await waitForSync(page);
    const { supabase } = await getTestUserClient(testUserKey);
    const { data: current, error } = await supabase
      .from("daily_practice_queue")
      .select("*")
      .eq("repertoire_ref", repertoireId)
      .eq("tune_ref", tuneId)
      .single();
    if (error) throw error;
    // Tokyo starts the same calendar day nine hours before the UTC default.
    const midnight = Date.parse(`${current.queue_date.slice(0, 10)}T00:00:00Z`);
    const older = randomUUID();
    const start = new Date(midnight - 9 * 3600000).toISOString();
    const insert = await supabase.from("daily_practice_queue").insert({
      ...current,
      id: older,
      // Retain the old modification time. Server revisions must deliver late arrivals.
      queue_time_zone: "Asia/Tokyo",
      generated_at: start,
      window_start_utc: start,
      window_end_utc: new Date(midnight + 15 * 3600000).toISOString(),
    });
    expect(insert.error).toBeNull();
    await runTestHook(page, "__forceSyncUpForTest");
    await rate(page, "good");
    await waitForSync(page);
    await practice.openPracticeQueuePicker();
    const picker = page.getByRole("dialog", { name: "Select Practice Queue" });
    const tokyo = picker.getByRole("button", {
      name: /^(?!More Actions).*Asia\/Tokyo/,
    });
    await tokyo.click();
    await expect(tokyo).toContainText("Current Queue", { timeout: 10000 });
    await picker.getByRole("button", { name: "Close dialog" }).click();
    await rate(page, "hard");
    await waitForSync(page);

    const drafts = (device: Page) =>
      device.evaluate(
        (rid) => window.__ttTestApi!.getDraftEntryIds(rid),
        repertoireId
      );
    const olderEntries = (device: Page) =>
      device.evaluate(
        ({ rid, start }) => window.__ttTestApi!.getPracticeQueue(rid, start),
        { rid: repertoireId, start }
      );
    const peerContext = await browser.newContext({
      storageState,
      baseURL,
      timezoneId: "UTC",
    });
    try {
      const peer = await peerContext.newPage();
      await resetLocalDbAndResync(peer);
      await navigateToTabForTest(peer, "practice");
      expect(await drafts(peer)).toEqual([older, current.id].sort());
      expect(await olderEntries(peer)).toMatchObject([{ id: older }]);
      await page.evaluate((id) => {
        window.__ttTestUserId = id;
      }, testUser.userId);
      await setOfflineForTest(context, true);
      try {
        await practice.openPracticeQueuePicker();
        await picker
          .getByRole("button", { name: /^More Actions.*Asia\/Tokyo/ })
          .click();
        await page.getByRole("menuitem", { name: "Delete Queue" }).click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText("1 unsubmitted rating", {
          timeout: 10000,
        });
        await confirm.getByRole("button", { name: "Delete Queue" }).click();
        await page.waitForLoadState("networkidle", { timeout: 15000 });
        await expect(tokyo).toHaveCount(0, { timeout: 10000 });
        expect(await drafts(page)).toEqual([current.id]);
        expect(await getSyncOutboxCount(page)).toBeGreaterThan(0);
        // Advance the other device's draft checkpoint before the deletion uploads.
        await rate(peer, "easy");
        await waitForSync(peer);
        expect(await drafts(peer)).toEqual([older, current.id].sort());
      } finally {
        await setOfflineForTest(context, false);
      }
      await runTestHook(page, "__forceSyncUpForTest");
      await waitForSync(page);
      const remote = await supabase
        .from("table_transient_data")
        .select("queue_entry_id,evaluation_id")
        .eq("repertoire_id", repertoireId);
      expect(remote.error).toBeNull();
      expect(remote.data).toEqual([
        { queue_entry_id: current.id, evaluation_id: "easy" },
      ]);
      await runTestHook(peer, "__forceSyncUpForTest");
      // Check the actual draft table as well as the visible queue before any reload.
      await expect
        .poll(() => drafts(peer), { timeout: 15000 })
        .toEqual([current.id]);
      expect(await olderEntries(peer)).toEqual([]);
      for (const device of [page, peer]) {
        await waitForSync(device);
        await device.reload();
        await navigateToTabForTest(device, "practice");
        expect(await olderEntries(device)).toEqual([]);
        expect(await drafts(device)).toEqual([current.id]);
        expect(
          await draftAt(device, repertoireId, current.window_start_utc)
        ).toMatchObject({ queueEntryId: current.id, evaluationId: "easy" });
      }
    } finally {
      await peerContext.close();
    }
  });

  test("offline rating followed immediately by Submit drains the complete outbox on reconnect", async ({
    page,
    context,
    testUser,
  }) => {
    const { repertoireId } = testUser;
    const practice = new TuneTreesPage(page);
    await practice.setSchedulingPrefs();
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
      startTab: "practice",
    });
    await waitForSync(page);
    const { windowStartUtc } = await page.evaluate(
      (rid) => window.__ttTestApi!.getQueueInfo(rid),
      repertoireId
    );
    await page.evaluate((userId) => {
      window.__ttTestUserId = userId;
    }, testUser.userId);
    await setOfflineForTest(context, true);
    try {
      await rate(page, "good");
      // Wait for SQLite staging only. No upload may run between rating and Submit.
      await expect
        .poll(() => draftAt(page, repertoireId, windowStartUtc), {
          timeout: 15000,
        })
        .toMatchObject({ evaluationId: "good" });
      await practice.submitEvaluationsButton.click();
      await expect(page.getByText(/Successfully submitted/i)).toBeVisible({
        timeout: 15000,
      });
      expect(await draftAt(page, repertoireId, windowStartUtc)).toBeNull();
      const pending = await page.evaluate(() =>
        window.__ttTestApi!.getPendingSyncOutboxItems()
      );
      expect(
        pending
          .filter((item) => item.tableName === "table_transient_data")
          .map((item) => item.operation)
      ).toEqual(expect.arrayContaining(["INSERT", "DELETE"]));
    } catch (error) {
      await setOfflineForTest(context, false);
      throw error;
    }
    // The counter is shared by owners. Compare with the target actually
    // returned to this device, allowing another sync to advance it further.
    const acknowledged = page.waitForResponse(
      (response) =>
        response.url().includes("/api/sync") &&
        response.ok() &&
        response.request().method() === "POST" &&
        response
          .request()
          .postDataJSON()
          ?.changes?.some(
            (change: { table: string; deleted: boolean }) =>
              change.table === "table_transient_data" && change.deleted
          ),
      { timeout: 30000 }
    );
    await setOfflineForTest(context, false);
    const { rowSync } = await (await acknowledged).json();
    expect(rowSync.trackedPushConfirmed.table_transient_data).toBe(true);
    const { upper, historyId } = rowSync.tables.table_transient_data;
    await waitForSync(page);
    const state = await page.evaluate(() =>
      window.__ttTestApi!.getDraftSyncProgress()
    );
    expect(state.queued).toBe(0);
    expect(state.history).toBe(historyId);
    expect(BigInt(state.revision ?? "0")).toBeGreaterThanOrEqual(BigInt(upper));
  });

  test("a rejected queue-entry reference stays pending and shows the sync error", async ({
    page,
    context,
    testUser,
    testUserKey,
  }) => {
    const { repertoireId } = testUser;
    await new TuneTreesPage(page).setSchedulingPrefs();
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [tuneId],
      scheduleDaysAgo: 5,
    });
    await waitForSync(page);
    const { supabase } = await getTestUserClient(testUserKey);
    const queue = supabase.from("daily_practice_queue");
    const parent = await queue
      .select("id,window_start_utc")
      .eq("repertoire_ref", repertoireId)
      .eq("tune_ref", tuneId)
      .single();
    if (parent.error) throw parent.error;
    const localId = parent.data.id;
    const date = parent.data.window_start_utc;
    await page.evaluate((userId) => {
      window.__ttTestUserId = userId;
    }, testUser.userId);
    await setOfflineForTest(context, true);
    await rate(page, "good");
    // The grid updates before SQLite finishes staging. Capture the draft only
    // after its owning entry and rating are present in the offline database.
    await expect
      .poll(() => draftAt(page, repertoireId, date), { timeout: 15000 })
      .toMatchObject({ queueEntryId: localId, evaluationId: "good" });
    const draft = await draftAt(page, repertoireId, date);

    // Reproduce the losing client's state deterministically. The same logical
    // queue entry already has a different ID on the server when this draft uploads.
    const acceptedId = randomUUID();
    const replaced = await queue
      .update({ id: acceptedId })
      .eq("id", localId)
      .select("id")
      .single();
    expect(replaced.data).toEqual({ id: acceptedId });
    const endExpectedFailure = expectSyncFailures(
      context,
      "Deliberately mismatched queue-entry reference",
      ["/api/sync"]
    );
    try {
      await setOfflineForTest(context, false);
      // Wait for the ordinary periodic uploader so the actual user notification runs.
      await expect(
        page.getByText("Sync upload failed (attempt 1)", { exact: true })
      ).toBeVisible({ timeout: 25000 });
      expect(await getSyncOutboxCount(page)).toBeGreaterThan(0);
      expect(await draftAt(page, repertoireId, date)).toEqual(draft);
      const remote = await supabase
        .from("table_transient_data")
        .select("queue_entry_id")
        .eq("repertoire_id", repertoireId)
        .eq("tune_id", tuneId);
      expect(remote.error).toBeNull();
      expect(remote.data).toEqual([]);
    } finally {
      // Restore this test fixture so teardown can drain the outbox. This is not an app recovery flow.
      const restored = await queue
        .update({ id: localId })
        .eq("id", acceptedId)
        .select("id")
        .single();
      endExpectedFailure();
      expect(restored.data).toEqual({ id: localId });
      await runTestHook(page, "__forceSyncUpForTest");
      await waitForSync(page);
    }
  });
});

test.describe("Sydney early-morning queue reads", () => {
  test.use({ timezoneId: "Australia/Sydney" });
  for (const [season, instant, date] of [
    ["standard time", "2025-07-20T21:00:00Z", "2025-07-21"],
    ["daylight time", "2025-01-19T20:00:00Z", "2025-01-20"],
    ["spring transition", "2025-10-04T16:30:00Z", "2025-10-05"],
  ] as const) {
    test(`retains an evaluation through reload during ${season}`, async ({
      page,
      context,
      testUser,
    }) => {
      const clock = new Date(instant);
      await setStableDate(context, clock);
      await new TuneTreesPage(page).setSchedulingPrefs();
      await setupForPracticeTestsParallel(page, testUser, {
        repertoireTunes: [tuneId],
        scheduleDaysAgo: 2,
        scheduleBaseDate: clock,
        startTab: "practice",
      });
      const info = await page.evaluate(
        (rid) => window.__ttTestApi!.getQueueInfo(rid),
        testUser.repertoireId
      );
      expect(info.queueDate).toBe(date);
      await rate(page, "good");
      await expect
        .poll(() => draftAt(page, testUser.repertoireId, info.windowStartUtc), {
          timeout: 15000,
        })
        .toMatchObject({ evaluationId: "good" });
      await waitForSync(page);
      const before = await draftAt(
        page,
        testUser.repertoireId,
        info.windowStartUtc
      );
      if (!before?.practiced) throw new Error("Missing staged practice time");
      expect(Date.parse(before.practiced)).toBeLessThan(
        Date.parse(`${date}T00:00:00Z`)
      );
      await page.reload();
      await expect(page.getByTestId(`recall-eval-${tuneId}`)).toHaveText(
        /Good/i,
        { timeout: 20000 }
      );
      expect(
        await draftAt(page, testUser.repertoireId, info.windowStartUtc)
      ).toEqual(before);
    });
  }
});
