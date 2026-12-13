/** SYNC-006 (P1): Offline queue-entry ownership and dated practice reads. */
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
      await test.step
        .skip("oosync#96: incremental pull delivers a delayed offline draft", async () => {
          expect(
            await draftAt(page, repertoireId, `${earlier}T00:00:00`)
          ).toMatchObject({
            queueEntryId: earlierId,
            evaluationId: "hard",
          });
        });
      // A full download lets this test verify Submit with both drafts present.
      await runTestHook(page, "__forceSyncDownForTest");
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
    } finally {
      await peerContext.close();
    }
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
