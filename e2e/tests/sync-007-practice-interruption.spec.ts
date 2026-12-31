/** SYNC-007 (P1). A rejected download must leave local practice visible and safe. */
import { expect } from "@playwright/test";
import { TEST_TUNE_BANISH_ID } from "../../tests/fixtures/test-data";
import {
  advanceDays,
  STANDARD_TEST_DATE,
  setStableDate,
} from "../helpers/clock-control";
import { setupForPracticeTestsParallel } from "../helpers/practice-scenarios";
import { runTestHook } from "../helpers/practice-view";
import {
  expectSyncFailures,
  setOfflineForTest,
} from "../helpers/sync-error-guard";
import { triggerManualSync, waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

test("interrupts an open queue, keeps the draft through Cancel and resumes on complete sync", async ({
  page,
  context,
  testUser,
}) => {
  const app = new TuneTreesPage(page);
  const ready = { timeout: 15000 };
  const today = new Date(STANDARD_TEST_DATE);
  await setStableDate(context, today);
  await setupForPracticeTestsParallel(page, testUser, {
    scheduleBaseDate: today,
    repertoireTunes: [TEST_TUNE_BANISH_ID],
    startTab: "practice",
    scheduleDaysAgo: 1,
  });
  const rating = page.getByTestId(`recall-eval-${TEST_TUNE_BANISH_ID}`);
  await expect(rating).toBeEnabled(ready);
  const endpoint = "**/api/sync";
  const finish = expectSyncFailures(
    context,
    "Deliberately reject practice download history",
    ["/api/sync"]
  );
  const warning = page.getByTestId("practice-sync-interrupted");
  const dialog = page.getByRole("alertdialog");
  try {
    // Preserve the actual upload acknowledgement, simulate only the Worker read error.
    await page.route(endpoint, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      if (json.rowSync?.tables?.daily_practice_queue) {
        json.rowSync.tables.daily_practice_queue = {
          error: "reconcile_required",
        };
      }
      await route.fulfill({ response, json });
    });
    await app.setRowEvaluation(
      app.getRowInPracticeGridByTuneId(TEST_TUNE_BANISH_ID),
      "good"
    );
    await page.waitForLoadState("networkidle", ready);
    // The expected rejection would make triggerManualSync retry via the UI
    // and close the database menu while we're checking the reset controls.
    await expect(runTestHook(page, "__forceSyncUpForTest")).rejects.toThrow(
      "daily_practice_queue: reconcile_required"
    );
    await expect(warning).toBeVisible(ready);
    await expect(rating).toHaveText(/Good/i, ready);
    await expect(rating).toBeDisabled(ready);
    await expect(app.submitEvaluationsButton).toBeDisabled(ready);
    await expect(page.getByText(/Sync upload failed/)).toHaveCount(0, ready);
    // Start only exists when today's queue isn't already selected.
    await advanceDays(context, 1, today);
    await page.evaluate(() => globalThis.dispatchEvent(new Event("pageshow")));
    await app.openPracticeQueuePicker();
    await expect(page.getByTestId("practice-start-queue")).toBeDisabled(ready);
    await page
      .getByRole("dialog", { name: "Select Practice Queue" })
      .getByRole("button", { name: "Close dialog" })
      .click();

    await page.getByTestId("practice-sync-help").click();
    await dialog.getByRole("button", { name: "Reset Local Database…" }).click();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused(
      ready
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden(ready);
    await expect(rating).toHaveText(/Good/i, ready);

    await app.databaseStatusButton.click();
    await expect(app.databaseDropdownPanel).toContainText(
      "Practice sync interrupted",
      ready
    );
    await expect(app.databaseDropdownPanel).not.toContainText(
      "All changes synced",
      ready
    );
    await page.getByTestId("force-clean-local-reset-button").click();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused(
      ready
    );
    await setOfflineForTest(context, true);
    await expect(page.getByTestId("confirm-local-reset")).toBeDisabled(ready);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(rating).toBeDisabled(ready);
  } finally {
    // A background sync can still be awaiting route.fetch() when we cancel.
    // Let it fulfill before removing interception and restoring connectivity.
    await page.unrouteAll({ behavior: "wait" });
    await setOfflineForTest(context, false);
    finish();
    // Restore a healthy exchange even if a UI assertion fails.
    await triggerManualSync(page);
  }
  await waitForSync(page);
  await expect(warning).toBeHidden(ready);
  await expect(rating).toBeEnabled(ready);
  await expect(rating).toHaveText(/Good/i, ready);
});
