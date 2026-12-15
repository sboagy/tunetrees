/** SYNC-005 (high priority) checks saved queue identity and local dates across time zones. */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import {
  TEST_TUNE_BANISH_ID,
  TEST_TUNE_KESH_ID,
  TEST_TUNE_MORRISON_ID,
} from "../../tests/fixtures/test-data";
import { STANDARD_TEST_DATE, setStableDate } from "../helpers/clock-control";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  navigateToTabForTest,
  setupForPracticeTestsParallel,
} from "../helpers/practice-scenarios";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

// Inject globalThis.__ttTestUserId so test-api.ts can resolve the user after
// page reloads (Supabase session may not be available immediately after resync).
async function setInjectedTestUserId(page: Page, userId: string) {
  await page.addInitScript((id) => {
    (globalThis as unknown as { __ttTestUserId?: string }).__ttTestUserId = id;
  }, userId);
  await page.evaluate((id) => {
    (globalThis as unknown as { __ttTestUserId?: string }).__ttTestUserId = id;
  }, userId);
}

// The Paris civil date begins the previous evening in UTC.
const PARIS_START = "2025-07-19T22:00:00.000Z";
const EXPECTED_DATE = "2025-07-20";

test.describe("SYNC-005: persisted practice date across timezones", () => {
  if (!process.env.PWDEBUG) {
    test.setTimeout(120_000);
  }

  let ttPage: TuneTreesPage;
  let currentDate: Date;

  test.beforeEach(async ({ page, context, testUser }) => {
    currentDate = new Date(STANDARD_TEST_DATE);
    await setStableDate(context, currentDate);
    // Must be called before any navigation so addInitScript survives all reloads.
    await setInjectedTestUserId(page, testUser.userId);

    ttPage = new TuneTreesPage(page);

    // Seed the repertoire before exercising saved queues from other devices.
    await setupForPracticeTestsParallel(page, testUser, {
      repertoireTunes: [
        TEST_TUNE_BANISH_ID,
        TEST_TUNE_MORRISON_ID,
        TEST_TUNE_KESH_ID,
      ],
      scheduleDaysAgo: 1,
      scheduleBaseDate: currentDate,
      startTab: "repertoire",
    });
  });

  test.describe("saved windows in New York", () => {
    test.use({ timezoneId: "America/New_York" });
    for (const [zone, start] of [
      ["Europe/Paris", PARIS_START],
      [null, "2025-07-20T00:00:00.000Z"],
    ] as const) {
      test(`opens the ${zone ?? "legacy UTC-midnight"} queue on its saved day in New York`, async ({
        page,
        testUser,
        testUserKey,
      }) => {
        const { supabase } = await getTestUserClient(testUserKey);

        const nowIso = new Date().toISOString();
        const windowEndIso = new Date(
          new Date(start).getTime() + 24 * 60 * 60 * 1000
        ).toISOString();

        const { error: insertError } = await supabase
          .from("daily_practice_queue")
          .insert({
            id: randomUUID(),
            user_ref: testUser.userId,
            repertoire_ref: testUser.repertoireId,
            tune_ref: TEST_TUNE_BANISH_ID,
            window_start_utc: start,
            queue_date: EXPECTED_DATE,
            queue_time_zone: zone,
            window_end_utc: windowEndIso,
            bucket: 1,
            order_index: 0,
            snapshot_coalesced_ts: start,
            generated_at: nowIso,
            active: true,
            sync_version: 1,
            last_modified_at: nowIso,
          });
        expect(
          insertError,
          `Failed to insert Paris queue: ${insertError?.message}`
        ).toBeNull();

        // Simulate a fresh device pulling the saved window.
        await resetLocalDbAndResync(page);

        const inventory = () =>
          page.evaluate(
            (rep) => window.__ttTestApi!.getAllQueueWindows(rep),
            testUser.repertoireId
          );
        const before = await inventory();
        expect(before).toHaveLength(1);

        // Navigate to practice tab (setup used "repertoire" to avoid premature queue creation)
        await navigateToTabForTest(page, "practice");

        // Wait for practice UI to settle after queueReady resolves
        await expect(page.getByTestId("practice-columns-button")).toBeVisible({
          timeout: 20_000,
        });

        await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
        await expect(ttPage.practiceQueuePicker).toBeVisible({
          timeout: 10000,
        });

        // --- Secondary assertion: resolved queue window date is the correct calendar day ---
        await page.waitForFunction(
          () =>
            !!(globalThis as unknown as { __ttTestApi?: unknown }).__ttTestApi,
          { timeout: 20_000 }
        );

        const queueInfo = await page.evaluate(async (rid) => {
          const api = (
            globalThis as unknown as {
              __ttTestApi?: {
                getQueueInfo: (id: string) => Promise<{
                  windowStartUtc: string;
                  queueDate: string;
                  rowCount: number;
                  completedCount: number;
                }>;
              };
            }
          ).__ttTestApi;
          if (!api?.getQueueInfo)
            throw new Error("__ttTestApi.getQueueInfo not available");
          return await api.getQueueInfo(rid);
        }, testUser.repertoireId);

        expect(queueInfo.queueDate).toBe(EXPECTED_DATE);
        expect(queueInfo.windowStartUtc).toBe(
          start.slice(0, 19).replace("T", " ")
        );
        expect(queueInfo.rowCount).toBe(1);
        expect(await inventory()).toEqual(before);
        const selected = await page.evaluate(
          ({ owner, rep }) =>
            JSON.parse(
              localStorage.getItem(`TT_QUEUE_SELECTION:${owner}:${rep}`) ??
                "null"
            )?.start,
          { owner: testUser.userId, rep: testUser.repertoireId }
        );
        expect(selected).toBe(start.replace(".000Z", ".000000Z"));
      });
    }
  });
  test("resumes an earlier local day after traveling with two ahead-dated queues", async ({
    page,
    testUser,
    testUserKey,
    browserName,
    context,
  }) => {
    // Only Chromium can switch timezones through CDP while the Practice page stays open.
    test.skip(
      browserName !== "chromium",
      "Changing the running browser’s timezone requires CDP."
    );
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTimezoneOverride", {
      timezoneId: "America/New_York",
    });
    const { supabase } = await getTestUserClient(testUserKey);
    // Same Monday label on two offline devices. The Sydney queue was started last.
    const row = {
      user_ref: testUser.userId,
      repertoire_ref: testUser.repertoireId,
      tune_ref: TEST_TUNE_BANISH_ID,
      queue_date: "2025-07-21",
      bucket: 1,
      order_index: 0,
      active: true,
      snapshot_coalesced_ts: PARIS_START,
      last_modified_at: new Date(STANDARD_TEST_DATE).toISOString(),
    };
    const { error } = await supabase.from("daily_practice_queue").insert([
      {
        ...row,
        id: randomUUID(),
        order_index: 90,
        queue_time_zone: "Australia/Sydney",
        window_start_utc: "2025-07-20T14:00:00Z",
        window_end_utc: "2025-07-21T14:00:00Z",
        generated_at: "2025-07-21T07:00:00Z",
      },
      {
        ...row,
        id: randomUUID(),
        queue_time_zone: null,
        window_start_utc: "2025-07-21T00:00:00Z",
        window_end_utc: "2025-07-22T00:00:00Z",
        generated_at: "2025-07-21T05:00:00Z",
      },
    ]);
    expect(error).toBeNull();
    await resetLocalDbAndResync(page);
    await navigateToTabForTest(page, "practice");
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
    const picker = page.getByRole("dialog", { name: "Select Practice Queue" });
    await ttPage.openPracticeQueuePicker();
    await expect(
      picker.getByRole("button", { name: /Most Recent Queue/ })
    ).toContainText("Australia/Sydney", { timeout: 10000 });
    const legacy = picker.getByRole("button", {
      name: /^(?!More Actions).*timezone unknown/i,
    });
    await legacy.click();
    await expect(legacy).toContainText("Current Queue", { timeout: 10000 });
    await picker.getByRole("button", { name: "Close dialog" }).click();
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
    await expect(ttPage.practiceQueuePicker).toBeVisible({ timeout: 10000 });
    await ttPage.openPracticeAddMore();
    const addDialog = page.getByRole("dialog");
    await expect(addDialog).toContainText("Australia/Sydney", {
      timeout: 10000,
    });
    await addDialog.getByRole("spinbutton").fill("1");
    await addDialog.getByRole("button", { name: "Add", exact: true }).click();
    const readQueue = (start: string) =>
      page.evaluate(
        ({ rep, start }) => window.__ttTestApi!.getPracticeQueue(rep, start),
        { rep: testUser.repertoireId, start }
      );
    await expect
      .poll(async () => (await readQueue("2025-07-20T14:00:00")).length)
      .toBe(2);
    const sydney = "2025-07-20T14:00:00";
    const assigned = new Set(
      (await readQueue(sydney)).map((row) => row.tune_ref)
    );
    const remaining = [TEST_TUNE_MORRISON_ID, TEST_TUNE_KESH_ID].find(
      (id) => !assigned.has(id)
    );
    if (!remaining)
      throw new Error("Expected one remaining tune after Add More");
    await navigateToTabForTest(page, "repertoire");
    await ttPage.setGridRowChecked(remaining, ttPage.repertoireGrid);
    await ttPage.clickRepertoireAddToReview();
    await expect(
      page.getByText(
        "Added 1 tune to the 2025-07-21 practice queue (Australia/Sydney).",
        { exact: true }
      )
    ).toBeVisible({ timeout: 10000 });
    await expect
      .poll(async () => (await readQueue(sydney)).map((row) => row.tune_ref))
      .toContain(remaining);
    await navigateToTabForTest(page, "practice");
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
    await ttPage.setRowEvaluation(
      ttPage.getRowInPracticeGridByTuneId(TEST_TUNE_BANISH_ID),
      "good"
    );
    await expect(ttPage.submitEvaluationsButton).toBeEnabled({
      timeout: 10000,
    });
    const beforeSubmit = await readQueue(sydney);
    expect(beforeSubmit).toHaveLength(3);
    expect(beforeSubmit.some((row) => row.order_index === 90)).toBe(true);
    await ttPage.submitEvaluationsButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect
      .poll(
        async () => (await readQueue("2025-07-21T00:00:00"))[0]?.completed_at
      )
      .toBeTruthy();
    expect(
      (await readQueue(sydney)).map(({ id, completed_at }) => ({
        id,
        completed_at,
      }))
    ).toEqual(beforeSubmit.map(({ id }) => ({ id, completed_at: null })));
    await ttPage.openPracticeQueuePicker();
    await expect(legacy).toContainText("Current Queue", { timeout: 10000 });
    const refresh = picker.getByTestId("queue-refresh-today");
    await expect(refresh).toBeEnabled({ timeout: 10000 });
    await refresh.click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toContainText("Australia/Sydney", {
      timeout: 10000,
    });
    await confirmation.getByRole("button", { name: "Refresh Queue" }).click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(picker).toBeVisible({ timeout: 10000 });
    await expect
      .poll(
        async () => {
          const rows = await readQueue(sydney);
          return (
            rows.length > 0 &&
            rows.every(
              (row) =>
                row.order_index < 90 &&
                row.window_start_utc === "2025-07-20 14:00:00" &&
                row.window_end_utc === "2025-07-21 14:00:00"
            )
          );
        },
        { timeout: 15_000 }
      )
      .toBe(true);

    await expect(legacy).toContainText("Current Queue", { timeout: 10000 });
    // Simulate travel while Practice is still mounted.
    await cdp.send("Emulation.setTimezoneOverride", {
      timezoneId: "America/Los_Angeles",
    });
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    await picker
      .getByRole("button", { name: "Start Today’s Queue", exact: true })
      .click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
    await expect(picker.getByTestId("practice-today-open")).toBeVisible({
      timeout: 10000,
    });
    await picker.getByRole("button", { name: "Close dialog" }).click();
    await expect(picker).toBeHidden({ timeout: 10000 });
    await expect
      .poll(() =>
        page.evaluate(
          ({ owner, rep }) =>
            JSON.parse(
              localStorage.getItem(`TT_QUEUE_SELECTION:${owner}:${rep}`) ??
                "null"
            )?.start,
          { owner: testUser.userId, rep: testUser.repertoireId }
        )
      )
      .toMatch(/^2025-07-20T07:00:00/);
    await page.reload();
    await expect(ttPage.practiceGrid).toBeVisible({ timeout: 10_000 });
    await ttPage.openPracticeQueuePicker();
    await expect(
      picker.getByRole("button", { name: /Current Queue/ })
    ).toContainText("July 20", { timeout: 10000 });
    await expect(picker).toContainText("America/Los_Angeles", {
      timeout: 10000,
    });
    await expect(
      picker.getByRole("button", { name: /Most Recent Queue/ })
    ).toContainText("July 21", { timeout: 10000 });
  });
});
