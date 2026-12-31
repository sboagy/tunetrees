/**
 * REFS-007: A restored selection loads notes and references without storage.
 * Priority: High
 */
import { expect as playwrightExpect } from "@playwright/test";
import { openCatalogReferences } from "../helpers/reference-scenarios";
import { waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { getTestUserClient } from "../helpers/test-users";

const expect = playwrightExpect.configure({ timeout: 15_000 });

test("reload restores the selected tune's references and notes with no storage provider", async ({
  page,
  testUser,
  testUserKey,
}) => {
  test.setTimeout(180_000);
  // A previous audio test may have configured mock storage for this worker.
  // Clear only this test account's provider before the first browser sync.
  const { supabase } = await getTestUserClient(testUserKey);
  const { error } = await supabase
    .from("user_profile")
    .update({ byos_provider: null, byos_storage_config: null })
    .eq("id", testUser.userId)
    .select("id")
    .single();
  expect(error).toBeNull();

  const { ui, items, original } = await openCatalogReferences(page, testUser);
  const title = "Practice score";
  const note = "Repeat the second part slowly";
  await ui.referencesAddButton.click();
  await ui.selectReferenceType("website");
  await expect(page.getByTestId("byos-storage-warning")).toBeVisible();
  await ui.referenceUrlInput.fill("https://example.org/practice");
  await ui.referenceTitleInput.fill(title);
  await ui.referenceSubmitButton.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(items).toHaveCount(2);
  await ui.addNote(note);
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(ui.notesList).toContainText(note);
  await waitForSync(page);

  // Reselecting the row would trigger a second load and hide the startup bug.
  await page.reload();
  await expect(ui.catalogGrid).toBeVisible();
  await ui.ensureTuneInfoExpanded({ timeoutMs: 15_000 });
  await expect(
    page.getByRole("heading", { name: "Banish Misfortune" })
  ).toBeVisible();
  await expect(original).toBeVisible();
  await expect(items).toHaveCount(2);
  await expect(ui.referencesList).toContainText(title);
  await expect(ui.notesList).toContainText(note);
  await expect(ui.referencesLoading).toBeHidden();
  await expect(ui.notesLoading).toBeHidden();
});
