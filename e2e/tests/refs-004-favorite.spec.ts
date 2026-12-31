/**
 * REFS-004: Change a grid title's destination from the References list (#1056).
 * Priority: High
 *
 * Serve both reference targets locally and verify the audio choice after reload.
 */
import { expect as playwrightExpect } from "@playwright/test";
import { TEST_TUNE_BANISH_ID } from "../../tests/fixtures/test-data";
import { createSilentWavBuffer } from "../helpers/byos-provider";
import { setupDeterministicTestParallel } from "../helpers/practice-scenarios";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

const expect = playwrightExpect.configure({ timeout: 15_000 });
const scoreUrl = "https://example.org/score";
const recordingUrl = "https://example.org/take-two.wav";

test("switches the catalog title from a web favorite to audio and remembers the choice", async ({
  page,
  testUser,
}) => {
  test.setTimeout(180_000);
  const ui = new TuneTreesPage(page);
  await setupDeterministicTestParallel(page, testUser, {
    clearRepertoire: true,
    seedRepertoire: [],
    clearNotesAndReferences: true,
  });
  // The score opens in a new tab, so handle its navigation at the context level.
  await page
    .context()
    .route(scoreUrl, (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>Test score</h1>" })
    );
  await page.route(recordingUrl, (route) =>
    route.fulfill({
      contentType: "audio/wav",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: createSilentWavBuffer(3),
    })
  );

  const row = ui.getTuneRowById(TEST_TUNE_BANISH_ID, ui.catalogGrid);
  const showReferences = async () => {
    await expect(ui.catalogGrid).toBeVisible();
    await ui.searchForTune("Banish Misfortune", ui.catalogGrid);
    await ui.selectGridRow(row, { timeout: 15_000 });
    await ui.ensureTuneInfoExpanded();
    await expect(ui.referencesAddButton).toBeVisible();
  };
  const web = ui.referencesList.getByRole("button", {
    name: "Favorite Score",
    exact: true,
  });
  const audio = ui.referencesList.getByRole("button", {
    name: "Favorite Take Two",
    exact: true,
  });
  const openRecording = async () => {
    await expect(web).toHaveAttribute("aria-pressed", "false");
    await expect(audio).toHaveAttribute("aria-pressed", "true");
    await expect(ui.referenceForm).toBeHidden();
    await expect(ui.audioPlayerOverlay).toBeHidden();
    await ui.sidebarCollapseButton.first().click();
    await row.getByTestId("tune-title-audio").click();
    await expect(ui.audioPlayerTitle).toContainText("Take Two");
    await expect(ui.audioPlayerPlayToggle).toBeEnabled();
    await ui.audioPlayerCloseButton.click();
    await expect(ui.audioPlayerOverlay).toBeHidden();
  };

  await ui.navigateToTab("catalog");
  await showReferences();
  await ui.addReference(scoreUrl, { title: "Score" });
  await expect(web).toHaveAttribute("aria-pressed", "false");
  await ui.referencesAddButton.click();
  await ui.selectReferenceType("audio");
  await ui.referenceAudioSourceUrlButton.click();
  await ui.referenceUrlInput.fill(recordingUrl);
  await ui.referenceTitleInput.fill("Take Two");
  await ui.referenceSubmitButton.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(audio).toHaveAttribute("aria-pressed", "false");

  await web.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await expect(web).toHaveAttribute("aria-pressed", "true");
  await expect(ui.referenceForm).toBeHidden();
  await ui.sidebarCollapseButton.first().click();
  const [score] = await Promise.all([
    page.context().waitForEvent("page"),
    row.getByRole("link", { name: "Banish Misfortune", exact: true }).click(),
  ]);
  await expect(score).toHaveURL(scoreUrl);
  await score.close();

  await ui.ensureTuneInfoExpanded();
  await audio.click();
  await page.waitForLoadState("networkidle", { timeout: 15_000 });
  await openRecording();
  await page.reload();
  await showReferences();
  await openRecording();
});
