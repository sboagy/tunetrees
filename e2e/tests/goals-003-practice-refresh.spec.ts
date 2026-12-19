/** GOALS-003 (P1). An unchanged practice refresh preserves keyboard interaction. */
import { expect } from "@playwright/test";
import { CATALOG_TUNE_KESH_ID } from "../../src/lib/db/catalog-tune-ids";
import { setupForPracticeTestsParallel } from "../helpers/practice-scenarios";
import { triggerManualSync, waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

test("keeps the goal menu open across an unchanged practice sync", async ({
  page,
  testUser,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await setupForPracticeTestsParallel(page, testUser, {
    repertoireTunes: [CATALOG_TUNE_KESH_ID],
    scheduleDaysAgo: 1,
    startTab: "practice",
  });
  await waitForSync(page);
  const app = new TuneTreesPage(page);
  const goal = app
    .getRows("scheduled")
    .first()
    .getByRole("button", { name: /recall/i })
    .first();
  const recall = page.getByTestId("goal-option-recall");
  const ready = { timeout: 10000 };
  await goal.focus();
  await page.keyboard.press("Enter");
  await expect(recall).toBeVisible(ready);

  // Force the same background refresh that can land between key presses.
  await triggerManualSync(page);
  await waitForSync(page);
  await expect(recall).toBeVisible(ready);
  await expect(recall).toHaveAttribute("aria-checked", "true", ready);
  await page.keyboard.press("Escape");
  await expect(goal).toBeFocused(ready);
});
