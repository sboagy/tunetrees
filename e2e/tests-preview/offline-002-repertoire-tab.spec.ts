/**
 * Offline Test 1.2: Repertoire Tab Offline CRUD
 *
 * Verifies that repertoire operations (delete, sort, filter) work correctly
 * when offline and sync properly when connectivity is restored.
 *
 * Priority: P0 (Critical)
 * Feature: Offline Repertoire Management
 */

import { expect } from "@playwright/test";
import {
  CATALOG_TUNE_66_ID,
  CATALOG_TUNE_70_ID,
  CATALOG_TUNE_72_ID,
  CATALOG_TUNE_ABBY_REEL,
  CATALOG_TUNE_ALASDRUIMS_MARCH,
  CATALOG_TUNE_ALEXANDERS_ID,
  CATALOG_TUNE_BANISH_MISFORTUNE,
  CATALOG_TUNE_COOLEYS_ID,
  CATALOG_TUNE_KESH_ID,
  CATALOG_TUNE_MORRISON_ID,
} from "../../src/lib/db/catalog-tune-ids";
import { STANDARD_TEST_DATE, setStableDate } from "../helpers/clock-control";
import { goOffline, goOnline } from "../helpers/network-control";
import { setupForRepertoireTestsParallel } from "../helpers/practice-scenarios";
import {
  triggerManualSync,
  verifySyncOutboxEmpty,
  waitForSync,
} from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

let ttPage: TuneTreesPage;
let currentDate: Date;

// Pins and saved column preferences change the position of Title and Type.
async function repertoireCells(column: "Title" | "Type") {
  const index = await ttPage.getColumnIndexByHeaderText(
    "tunes-grid-repertoire",
    column
  );
  return ttPage.getRows("repertoire").locator(`td:nth-child(${index + 1})`);
}

test.describe("OFFLINE-002: Repertoire Tab Offline CRUD", () => {
  test.beforeEach(async ({ page, context, testUser }) => {
    ttPage = new TuneTreesPage(page);

    // Freeze clock
    currentDate = new Date(STANDARD_TEST_DATE);
    await setStableDate(context, currentDate);

    // Setup with 10 tunes in repertoire (navigates to repertoire tab by default)
    await setupForRepertoireTestsParallel(page, testUser, {
      repertoireTunes: [
        CATALOG_TUNE_KESH_ID,
        CATALOG_TUNE_COOLEYS_ID,
        CATALOG_TUNE_BANISH_MISFORTUNE,
        CATALOG_TUNE_MORRISON_ID,
        CATALOG_TUNE_ABBY_REEL,
        CATALOG_TUNE_ALEXANDERS_ID,
        CATALOG_TUNE_ALASDRUIMS_MARCH,
        CATALOG_TUNE_66_ID,
        CATALOG_TUNE_70_ID,
        CATALOG_TUNE_72_ID,
      ],
    });

    await expect(ttPage.repertoireGrid).toBeVisible({ timeout: 10000 });

    // Wait for at least one tune to appear in the grid
    await expect(
      ttPage.repertoireGrid.locator("tbody tr[data-index='0']")
    ).toBeVisible({
      timeout: 15000,
    });
  });

  test("should delete tunes offline and sync when online", async ({ page }) => {
    // Count initial tunes

    const initialCount = await ttPage.getRows("repertoire").count();
    expect(initialCount).toBe(10);

    // Go offline
    await goOffline(page);

    // Select first 2 tunes
    const firstCheckbox = ttPage
      .getRows("repertoire")
      .first()
      .locator('input[type="checkbox"]');
    await firstCheckbox.click();

    const secondCheckbox = ttPage
      .getRows("repertoire")
      .nth(1)
      .locator('input[type="checkbox"]');
    await secondCheckbox.click();

    // Click Remove From Repertoire button
    await ttPage.repertoireRemoveButton.click({ timeout: 10000 });

    // Confirm removal dialog (required)
    const confirmButton = page.getByRole("button", { name: /^remove$/i });
    await expect(confirmButton).toBeVisible({ timeout: 5000 });
    await confirmButton.click();

    await expect
      .poll(async () => ttPage.getRows("repertoire").count(), {
        timeout: 15_000,
        intervals: [250, 500, 1000],
      })
      .toBe(8);

    // Go back online
    await goOnline(page);

    // Trigger sync
    await triggerManualSync(page);
    await waitForSync(page, 30000);

    // Verify sync completed
    await verifySyncOutboxEmpty(page);

    // Reload and verify tunes remain deleted
    await page.reload();
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    const finalCount = await ttPage.getRows("repertoire").count();
    expect(finalCount).toBe(8);
  });

  test("should sort repertoire offline", async ({ page }) => {
    // Go offline
    await goOffline(page);

    const titles = await repertoireCells("Title");
    const ready = { timeout: 10_000 };
    await expect(titles).toHaveCount(10, ready);
    const titlesBefore = (await titles.allTextContents()).map((s) => s.trim());
    expect(titlesBefore).not.toContain("");
    const expectedAsc = [...titlesBefore].sort((a, b) => a.localeCompare(b));
    const expectedDesc = [...expectedAsc].reverse();

    // The first Title click sorts descending. Check the full original tune set.
    const titleSortButton = page.getByTestId("column-sort-title");
    expect(titlesBefore).not.toEqual(expectedDesc);
    await titleSortButton.click();
    await expect(titles).toHaveText(expectedDesc, ready);

    // Go back online
    await goOnline(page);

    // Verify sorting still works after going online (toggle to ascending)
    await titleSortButton.click();
    await expect(titles).toHaveText(expectedAsc, ready);
  });

  test("should filter repertoire by tune type offline", async ({ page }) => {
    // Go offline
    await goOffline(page);

    const types = await repertoireCells("Type");
    const ready = { timeout: 15_000 };
    await expect(types).toHaveCount(10, ready);
    const originalTypes = (await types.allTextContents()).map((s) => s.trim());
    const jigs = originalTypes.filter((type) => type === "JigD");
    expect(jigs.length).toBeGreaterThan(0);
    expect(jigs.length).toBeLessThan(originalTypes.length);

    // Open filters panel
    await ttPage.filtersButton.click();

    const filterByType = page.getByRole("button", { name: "Filter by Type" });
    await filterByType.click();

    // Select "Jig" from type filter
    const typeFilterSelect = page.locator("label").filter({ hasText: "JigD" });
    await typeFilterSelect.check();

    // Close the filters
    await ttPage.filtersButton.click();

    await expect(types).toHaveText(jigs, ready);

    // Clear filter
    await ttPage.filtersButton.click();
    await ttPage.clearFilters.click();
    // Close the filters panel
    await ttPage.filtersButton.click();

    await expect(types).toHaveText(originalTypes, ready);

    // Go back online
    await goOnline(page);
  });

  test("should handle multiple offline deletions and sync correctly", async ({
    page,
  }) => {
    // Go offline
    await goOffline(page);

    // Delete 3 tunes in succession
    for (let i = 0; i < 3; i++) {
      const checkbox = ttPage
        .getRows("repertoire")
        .first()
        .locator('input[type="checkbox"]');
      await checkbox.click();

      await ttPage.repertoireRemoveButton.click({ timeout: 10000 });

      const confirmButton = page.getByRole("button", {
        name: /^remove$/i,
      });
      await expect(confirmButton).toBeVisible({ timeout: 5000 });
      await confirmButton.click();
    }

    await expect
      .poll(async () => ttPage.getRows("repertoire").count(), {
        timeout: 15_000,
        intervals: [250, 500, 1000],
      })
      .toBe(7);

    // Go online and sync
    await goOnline(page);
    await triggerManualSync(page);
    await waitForSync(page, 30000);

    // Verify sync succeeded
    await verifySyncOutboxEmpty(page);

    // Reload and verify state persisted
    await page.reload();
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    const finalCount = await ttPage.getRows("repertoire").count();
    expect(finalCount).toBe(7);
  });
});
