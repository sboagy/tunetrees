/** Shared catalog setup for references. Use the public tune ID because
 * private test tunes can have the same name without the IrishTune link.
 */
import { expect, type Page } from "@playwright/test";
import { TEST_TUNE_BANISH_ID } from "../../tests/fixtures/test-data";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";
import { setupDeterministicTestParallel } from "./practice-scenarios";
import type { TestUser } from "./test-users";

export const catalogTitle = "irishtune.info #113";
export const catalogUrl = "https://www.irishtune.info/tune/113/";

export async function openCatalogReferences(page: Page, user: TestUser) {
  await setupDeterministicTestParallel(page, user, {
    clearRepertoire: true,
    seedRepertoire: [],
    clearNotesAndReferences: true,
  });
  const ui = new TuneTreesPage(page);
  await ui.navigateToTab("catalog");
  await expect(ui.catalogGrid).toBeVisible({ timeout: 15_000 });
  await ui.searchForTune("Banish Misfortune", ui.catalogGrid);
  const row = ui.getTuneRowById(TEST_TUNE_BANISH_ID, ui.catalogGrid);
  await ui.selectGridRow(row, { timeout: 15_000 });
  await ui.ensureTuneInfoExpanded({ timeoutMs: 15_000 });
  const items = ui.getAllReferenceItems();
  const original = items.filter({ hasText: catalogTitle });
  await expect(original).toBeVisible({ timeout: 15_000 });
  await expect(items).toHaveCount(1, { timeout: 15_000 });
  return { ui, row, items, original };
}
