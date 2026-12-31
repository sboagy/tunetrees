/**
 * REFS-005: The catalog star restores the grid default without making a copy.
 * Priority: High
 */
import { expect as playwrightExpect } from "@playwright/test";
import {
  catalogUrl,
  openCatalogReferences,
} from "../helpers/reference-scenarios";
import { waitForSync } from "../helpers/sync-verification";
import { test } from "../helpers/test-fixture";

const expect = playwrightExpect.configure({ timeout: 15_000 });

test("returns from personal web and audio favorites to the IrishTune default", async ({
  page,
  testUser,
}) => {
  test.setTimeout(180_000);
  const { ui, row, items, original } = await openCatalogReferences(
    page,
    testUser
  );
  const fallback = original.getByTestId(/^reference-favorite-button-/);
  const title = row.getByRole("link", {
    name: "Banish Misfortune",
    exact: true,
  });
  const scoreUrl = "https://example.org/banish-score";
  const star = (name: string) =>
    ui.referencesList.getByRole("button", {
      name: `Favorite ${name}`,
      exact: true,
    });
  const score = star("Score");
  const audio = star("Recording");
  await expect(fallback).toHaveAttribute("aria-pressed", "true");
  await expect(fallback).toBeDisabled();

  await ui.addReference(scoreUrl, { title: "Score" });
  await ui.referencesAddButton.click();
  await ui.selectReferenceType("audio");
  await ui.referenceAudioSourceUrlButton.click();
  await ui.referenceUrlInput.fill("https://example.org/banish.wav");
  await ui.referenceTitleInput.fill("Recording");
  await ui.referenceSubmitButton.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(items).toHaveCount(3);

  await score.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(fallback).toHaveAttribute("aria-pressed", "false");
  await expect(score).toHaveAttribute("aria-pressed", "true");
  await expect(title).toHaveAttribute("href", scoreUrl);

  await audio.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(score).toHaveAttribute("aria-pressed", "false");
  await expect(audio).toHaveAttribute("aria-pressed", "true");
  await expect(row.getByTestId("tune-title-audio")).toHaveCount(1);

  const expectDefault = async () => {
    await expect(items).toHaveCount(3);
    await expect(fallback).toHaveAttribute("aria-pressed", "true");
    await expect(fallback).toBeDisabled();
    await expect(score).toHaveAttribute("aria-pressed", "false");
    await expect(audio).toHaveAttribute("aria-pressed", "false");
    await expect(title).toHaveAttribute("href", catalogUrl);
  };
  await fallback.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(ui.referenceForm).toBeHidden();
  await expectDefault();
  await waitForSync(page);
  await page.reload();
  await expect(ui.catalogGrid).toBeVisible();
  await ui.ensureTuneInfoExpanded({ timeoutMs: 15_000 });
  await expectDefault();
});
