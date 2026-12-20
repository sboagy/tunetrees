/**
 * REFS-006: Editing a catalog link creates a private copy only on Save.
 * Priority: High
 */
import { expect as playwrightExpect } from "@playwright/test";
import { TEST_TUNE_BANISH_ID } from "../../tests/fixtures/test-data";
import {
  catalogTitle,
  catalogUrl,
  openCatalogReferences,
} from "../helpers/reference-scenarios";
import { waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";
import { getTestUserClient } from "../helpers/test-users";

const expect = playwrightExpect.configure({ timeout: 15_000 });

test("cancel discards the draft and save leaves the catalog original intact", async ({
  page,
  testUser,
  testUserKey,
}) => {
  test.setTimeout(180_000);
  const { ui, original, items } = await openCatalogReferences(page, testUser);
  const editCopy = original.getByTestId(/^reference-edit-copy-/);
  const edit = /^reference-edit-button-/;
  const remove = /^reference-delete-button-/;
  const expectOriginal = async () => {
    await expect(original).toContainText(catalogUrl);
    await expect(original).toContainText("Catalog · Read-only");
    await expect(original.getByTestId(edit)).toHaveCount(0);
    await expect(original.getByTestId(remove)).toHaveCount(0);
    await expect(editCopy).toHaveAccessibleName(
      "Edit a copy of this reference"
    );
  };
  await expectOriginal();
  await editCopy.click();
  await expect(ui.referenceUrlInput).toHaveValue(catalogUrl);
  await expect(ui.referenceTitleInput).toHaveValue(catalogTitle);
  await expect(ui.referenceFavoriteCheckbox).not.toBeChecked();
  await expect(page.getByTestId("reference-public-checkbox")).not.toBeChecked();
  await ui.referenceTitleInput.fill("Discard me");
  await ui.referenceCancelButton.click();
  const confirmation = page.getByRole("dialog", { name: "Discard Changes?" });
  const keep = confirmation.getByRole("button", { name: "Keep Editing" });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(ui.referenceTitleInput).toHaveValue("Discard me");
  await ui.referenceCancelButton.click();
  await confirmation.getByRole("button", { name: "Discard Changes" }).click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(ui.referenceForm).toBeHidden();
  await expect(items).toHaveCount(1);

  await editCopy.click();
  await expect(ui.referenceTitleInput).toHaveValue(catalogTitle);
  const title = "My annotated score";
  const url = "https://example.org/annotated";
  await ui.referenceTitleInput.fill(title);
  await ui.referenceUrlInput.fill(url);
  await ui.referenceSubmitButton.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(items).toHaveCount(2);
  await expectOriginal();
  const copy = items.filter({ hasText: title });
  await expect(copy).toContainText(url);
  await expect(copy.getByTestId(edit)).toBeEnabled();
  await expect(copy.getByTestId(remove)).toBeEnabled();
  await expect(copy.getByTestId(/^reference-visibility-badge-/)).toHaveCount(0);

  // Verify the saved ownership and sharing flags independently of the badges.
  await waitForSync(page);
  const { supabase } = await getTestUserClient(testUserKey);
  const { data, error } = await supabase
    .from("reference")
    .select("title,url,public,favorite")
    .eq("user_ref", testUser.userId)
    .eq("tune_ref", TEST_TUNE_BANISH_ID)
    .eq("deleted", false);
  expect(error).toBeNull();
  expect(data).toEqual([{ title, url, public: false, favorite: false }]);
});
