/**
 * REFS-001: References CRUD Operations
 * Priority: Critical
 *
 * Tests for creating, reading, editing, and deleting references.
 */
// spec: e2e/tests/notes-references-test-plan.md

import { expect } from "@playwright/test";
import { TEST_TUNE_BANISH_ID } from "../../tests/fixtures/test-data";
import {
  configureMockGoogleDriveByos,
  saveMockGoogleStorageSettings,
} from "../helpers/byos-provider";
import { setupDeterministicTestParallel } from "../helpers/practice-scenarios";
import { setOfflineForTest } from "../helpers/sync-error-guard";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

let ttPage: TuneTreesPage;

test.describe("REFS-001: References CRUD Operations", () => {
  // Run tests serially to avoid database conflicts on shared tune
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ page, testUser }) => {
    ttPage = new TuneTreesPage(page);

    // Setup deterministic test environment
    await setupDeterministicTestParallel(page, testUser, {
      clearRepertoire: true,
      seedRepertoire: [],
      clearNotesAndReferences: true,
    });

    // Navigate to Catalog tab to find and select a tune
    await ttPage.navigateToTab("catalog");
    await expect(ttPage.catalogGrid).toBeVisible({ timeout: 10000 });

    // Search for and select Banish Misfortune tune
    await ttPage.searchForTune("Banish Misfortune", ttPage.catalogGrid);
    // Private fixture tunes can share this title. Only the public catalog tune
    // has the baseline reference assumed by this suite; never select by order.
    const tuneRow = ttPage.getTuneRowById(
      TEST_TUNE_BANISH_ID,
      ttPage.catalogGrid
    );
    await expect(tuneRow).toBeVisible({ timeout: 30000 });
    await ttPage.selectGridRow(tuneRow, { timeout: 10_000 });

    // On mobile, expand the sidebar (collapsed by default)
    await ttPage.ensureSidebarExpanded();
    await ttPage.ensureTuneInfoExpanded();

    // Wait for sidebar to show tune details
    await expect(
      page.getByRole("heading", { name: "Banish Misfortune" })
    ).toBeVisible({
      timeout: 10000,
    });
    await expect(ttPage.referencesCount).toHaveText(/^1 reference$/i, {
      timeout: 10000,
    });
  });

  test("should display references panel with existing baseline reference", async () => {
    await expect(ttPage.referencesPanel).toBeVisible({ timeout: 10000 });
    await expect(ttPage.referencesCount).toHaveText(/^1 reference$/i, {
      timeout: 5000,
    });
    await expect(ttPage.getAllReferenceItems()).toHaveCount(1, {
      timeout: 5000,
    });

    // Verify Add button is visible
    await expect(ttPage.referencesAddButton).toBeVisible({
      timeout: 5000,
    });
  });

  test("should open add form with visible type options and disabled save", async ({
    page,
  }) => {
    await ttPage.referencesAddButton.click();

    await expect(ttPage.referenceForm).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("reference-type-option-audio")).toBeVisible({
      timeout: 5000,
    });
    await expect(ttPage.referenceSubmitButton).toBeDisabled({ timeout: 5000 });
  });

  test("should open a file chooser from Choose Audio File and create an ingested audio reference", async ({
    page,
    testUser,
  }) => {
    await configureMockGoogleDriveByos(page, testUser.userId);
    await ttPage.referencesAddButton.click();
    await expect(ttPage.referenceForm).toBeVisible({ timeout: 10000 });

    await saveMockGoogleStorageSettings(page);

    await ttPage.selectReferenceType("audio");

    await expect(ttPage.referenceAudioDropzone).toBeVisible({ timeout: 5000 });
    await expect(ttPage.referenceUrlInput).toBeHidden({ timeout: 5000 });

    await page.evaluate(() => {
      const pickerFile = new File(
        ["audio-bytes"],
        "sidebar-audio-default.mp3",
        {
          type: "audio/mpeg",
        }
      );

      (
        globalThis as unknown as Window & {
          __TT_ALLOW_DEBUG_FILE_PICKER__?: boolean;
        }
      ).__TT_ALLOW_DEBUG_FILE_PICKER__ = true;

      Object.defineProperty(globalThis, "showOpenFilePicker", {
        configurable: true,
        writable: true,
        value: async () => [
          {
            getFile: async () => pickerFile,
          },
        ],
      });
    });

    await ttPage.referenceAudioChooseFileButton.click();

    await expect(ttPage.referenceAudioSelectedFile).toHaveText(
      "sidebar-audio-default.mp3",
      { timeout: 5000 }
    );

    await expect(ttPage.referenceSubmitButton).toBeEnabled({ timeout: 5000 });
    await ttPage.referenceSubmitButton.click();

    await expect(ttPage.referencesCount).toHaveText(/^2 references$/i, {
      timeout: 20000,
    });
    await expect(ttPage.referencesList).toContainText("sidebar-audio-default", {
      timeout: 10000,
    });
  });

  test("should seed the audio upload form when an audio file is dropped on the references panel", async ({
    page,
    testUser,
  }) => {
    await configureMockGoogleDriveByos(page, testUser.userId);
    await ttPage.dropAudioFileOnReferencesPanel({
      fileName: "banish-misfortune.mp3",
    });

    await expect(ttPage.referenceForm).toBeVisible({ timeout: 10000 });
    await expect(ttPage.referenceAudioSelectedFile).toHaveText(
      "banish-misfortune.mp3",
      { timeout: 5000 }
    );
    await expect(ttPage.referenceTypeSelect).toContainText(/audio/i);
    await saveMockGoogleStorageSettings(page);
    await expect(ttPage.referenceSubmitButton).toBeEnabled({ timeout: 5000 });
  });

  test("should restore the selected file and reference fields after Google OAuth", async ({
    page,
    testUser,
  }) => {
    // Includes deterministic setup plus a full reload and auth/SQLite bootstrap.
    test.setTimeout(60_000);
    await configureMockGoogleDriveByos(page, testUser.userId);
    await ttPage.dropAudioFileOnReferencesPanel({
      fileName: "oauth-draft.mp3",
    });
    await ttPage.referenceTitleInput.fill("Keep this draft");
    const returnUrl = page.url();
    // Simulate Google's redirect without transmitting personal credentials.
    await page.route(
      "https://accounts.google.com/o/oauth2/v2/auth?**",
      async (route) => {
        const request = new URL(route.request().url());
        const callback = new URL(request.searchParams.get("redirect_uri")!);
        callback.searchParams.set("state", request.searchParams.get("state")!);
        callback.searchParams.set("code", "mock-code");
        await route.fulfill({
          status: 302,
          headers: { Location: callback.toString() },
        });
      }
    );
    await page.getByTestId("byos-configure-storage").click();
    await page.getByTestId("byos-provider-google-drive").check();
    await Promise.all([
      page.waitForURL("**/byos/callback?**"),
      page.getByTestId("byos-provider-connect").click(),
    ]);
    await expect(page).toHaveURL(returnUrl, { timeout: 20000 });
    await expect(page.getByTestId("settings-modal")).toBeVisible({
      timeout: 10000,
    });
    await ttPage.closeSettings();
    await expect(ttPage.referenceAudioSelectedFile).toHaveText(
      "oauth-draft.mp3",
      { timeout: 10000 }
    );
    await expect(ttPage.referenceTitleInput).toHaveValue("Keep this draft", {
      timeout: 10000,
    });
    await expect(ttPage.referenceSubmitButton).toBeEnabled({ timeout: 10000 });
  });

  test("should preserve the audio draft when Google consent is cancelled", async ({
    page,
    testUser,
  }) => {
    // Cancellation still reloads the app and restores its local draft/DB state.
    test.setTimeout(60_000);
    await configureMockGoogleDriveByos(page, testUser.userId);
    await ttPage.dropAudioFileOnReferencesPanel({
      fileName: "cancelled-consent.mp3",
    });
    const returnUrl = page.url();
    await page.route(
      "https://accounts.google.com/o/oauth2/v2/auth?**",
      async (route) => {
        const request = new URL(route.request().url());
        const callback = new URL(request.searchParams.get("redirect_uri")!);
        callback.searchParams.set("state", request.searchParams.get("state")!);
        callback.searchParams.set("error", "access_denied");
        await route.fulfill({
          status: 302,
          headers: { Location: callback.toString() },
        });
      }
    );
    await page.getByTestId("byos-configure-storage").click();
    await page.getByTestId("byos-provider-google-drive").check();
    await Promise.all([
      page.waitForURL("**/byos/callback?**"),
      page.getByTestId("byos-provider-connect").click(),
    ]);
    await expect(page).toHaveURL(returnUrl, { timeout: 20000 });
    await ttPage.closeSettings();
    await expect(ttPage.referenceAudioSelectedFile).toHaveText(
      "cancelled-consent.mp3",
      { timeout: 10000 }
    );
  });

  test("should save a configured audio draft offline and upload once after reconnecting", async ({
    page,
    context,
    testUser,
  }) => {
    await configureMockGoogleDriveByos(page, testUser.userId);
    await ttPage.dropAudioFileOnReferencesPanel({
      fileName: "offline-draft.mp3",
    });
    await saveMockGoogleStorageSettings(page);
    await setOfflineForTest(context, true);
    await ttPage.referenceSubmitButton.click();
    await expect(page.getByTestId("byos-queued-upload")).toContainText(
      "offline-draft",
      { timeout: 10000 }
    );
    await setOfflineForTest(context, false);
    await expect(ttPage.referencesList).toContainText("offline-draft", {
      timeout: 20000,
    });
    await expect(page.getByTestId("byos-queued-upload")).toHaveCount(0, {
      timeout: 10000,
    });
  });

  test("should create a reference with YouTube URL", async () => {
    // Click Add button to create a new reference
    await ttPage.referencesAddButton.click();

    // Wait for reference form to appear
    await expect(ttPage.referenceForm).toBeVisible({
      timeout: 10000,
    });

    // Enter YouTube URL
    await ttPage.referenceUrlInput.fill(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );

    // Wait for auto-detection (type should change to video)
    await expect(ttPage.referenceTypeSelect).toContainText(/video/i, {
      timeout: 5000,
    });

    // Submit the reference
    await ttPage.referenceSubmitButton.click();

    // Verify reference appears in list
    await expect(ttPage.referencesCount).toHaveText(/^2 references$/i, {
      timeout: 15000,
    });
  });

  test("should show validation error for invalid URL", async ({ page }) => {
    // Click Add button to create a new reference
    await ttPage.referencesAddButton.click();

    // Wait for reference form to appear
    await expect(ttPage.referenceForm).toBeVisible({
      timeout: 10000,
    });

    // Enter invalid URL
    await ttPage.referenceUrlInput.fill("not a valid url");

    await expect(ttPage.referenceSubmitButton).toBeDisabled({ timeout: 5000 });

    // Verify validation error appears
    await expect(page.getByText(/valid URL/i)).toBeVisible({ timeout: 5000 });
  });

  test("should confirm cancellation of an unsaved reference", async ({
    page,
  }) => {
    // Click Add button to create a new reference
    await ttPage.referencesAddButton.click();

    // Wait for reference form to appear
    await expect(ttPage.referenceForm).toBeVisible({
      timeout: 10000,
    });

    // Enter a URL
    await ttPage.referenceUrlInput.fill("https://example.com");

    await ttPage.referenceCancelButton.click();
    const confirmation = page.getByRole("dialog", { name: "Discard Changes?" });
    await expect(confirmation).toBeVisible({ timeout: 10_000 });
    await confirmation.getByRole("button", { name: "Discard Changes" }).click();
    await page.waitForLoadState("networkidle", { timeout: 15_000 });

    // Verify form is closed
    await expect(ttPage.referenceForm).not.toBeVisible();

    // Verify the existing baseline reference count is unchanged.
    await expect(ttPage.referencesCount).toHaveText(/^1 reference$/i, {
      timeout: 5000,
    });
  });

  test("should create reference with custom fields", async ({ page }) => {
    // Click Add button to create a new reference
    await ttPage.referencesAddButton.click();

    // Wait for reference form to appear
    await expect(ttPage.referenceForm).toBeVisible({
      timeout: 10000,
    });

    // Enter URL
    await ttPage.referenceUrlInput.fill("https://thesession.org/tunes/2");

    // Enter custom title
    await ttPage.referenceTitleInput.fill("The Session - Banish Misfortune");

    // Select type
    await ttPage.selectReferenceType("sheet-music");

    // Enter comment
    await ttPage.referenceCommentInput.fill("Great notation for this tune");

    // Toggle favorite
    await ttPage.referenceFavoriteCheckbox.check();

    // Submit
    await ttPage.referenceSubmitButton.click();

    // Verify reference appears in list
    await expect(ttPage.referencesCount).toHaveText(/^2 references$/i, {
      timeout: 15000,
    });

    // Verify custom title is displayed
    await expect(page.getByText("The Session - Banish Misfortune")).toBeVisible(
      {
        timeout: 5000,
      }
    );
  });
});
