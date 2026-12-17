/**
 * NOTES-001: Notes CRUD Operations
 * Priority: Critical
 *
 * Tests for creating, reading, editing, and deleting notes.
 * Uses the Catalog tab to select a public tune (Banish Misfortune).
 */
// spec: e2e/tests/notes-references-test-plan.md

import { expect, type Locator, type Page } from "@playwright/test";
import { setupDeterministicTestParallel } from "../helpers/practice-scenarios";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

let ttPage: TuneTreesPage;

const PASTED_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2C9f8AAAAASUVORK5CYII=";

async function pastePngImageIntoEditor(page: Page, editor: Locator) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await page.evaluate(async (base64Image) => {
    const html = `<p><img src="data:image/png;base64,${base64Image}" alt=""></p>`;
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([html], {
          type: "text/html",
        }),
        "text/plain": new Blob([""], {
          type: "text/plain",
        }),
      }),
    ]);
  }, PASTED_IMAGE_BASE64);

  await editor.click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+V" : "Control+V"
  );
}

test.describe("NOTES-001: Notes CRUD Operations", () => {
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
    await page.waitForTimeout(500); // Wait for filter to apply

    const tuneRow = ttPage.getRows("catalog").first();
    await expect(tuneRow).toBeVisible({ timeout: 5000 });
    await ttPage.selectGridRow(tuneRow, { timeout: 10_000 });

    // On mobile, expand the sidebar (collapsed by default)
    await ttPage.ensureSidebarExpanded();

    // Wait for sidebar to show tune details
    await ttPage.ensureTuneInfoExpanded();
    await expect(
      page.getByRole("heading", { name: "Banish Misfortune" })
    ).toBeVisible({
      timeout: 10000,
    });
  });

  test("should display notes panel with empty state", async ({ page }) => {
    // Verify notes panel shows 0 notes
    await expect(ttPage.notesPanel).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("heading", { name: "0 notes" })).toBeVisible({
      timeout: 5000,
    });

    // Verify empty state message
    await expect(ttPage.notesEmptyMessage).toBeVisible({ timeout: 5000 });

    // Verify Add button is visible
    await expect(ttPage.notesAddButton).toBeVisible({
      timeout: 5000,
    });
  });

  test("should disable save button when editor is empty", async () => {
    // Click Add button to create a new note
    await ttPage.notesAddButton.click();

    // Wait for Jodit editor to appear
    await expect(ttPage.notesNewEditor).toBeVisible({
      timeout: 10000,
    });

    // Verify Save button is disabled when editor is empty
    await expect(ttPage.notesSaveButton).toBeDisabled();
  });

  test("should create a new note with text content", async ({ page }) => {
    // Click Add button to create a new note
    await ttPage.notesAddButton.click();

    // Wait for Jodit editor to appear
    await expect(ttPage.notesNewEditor).toBeVisible({
      timeout: 10000,
    });

    // Type in Jodit editor
    const joditEditor = page.locator(".jodit-wysiwyg");
    await joditEditor.click();
    await joditEditor.fill("Test note content");

    // Verify Save button is now enabled
    await expect(ttPage.notesSaveButton).toBeEnabled();

    // Save the note
    await ttPage.notesSaveButton.click();

    // Verify note appears in list
    await expect(page.getByRole("heading", { name: "1 note" })).toBeVisible({
      timeout: 15000,
    });

    // Verify note content is displayed
    await expect(page.getByText("Test note content")).toBeVisible({
      timeout: 5000,
    });
  });

  test("should persist pasted images as worker media URLs instead of base64 html", async ({
    page,
  }, testInfo) => {
    // This fixture grants Chromium clipboard permissions and pastes with Ctrl/Cmd+V.
    // Mobile paste uses a touch menu, which this keyboard test doesn't exercise.
    test.skip(
      testInfo.project.name !== "chromium",
      "Image paste requires the desktop Chromium clipboard permissions and keyboard shortcut"
    );

    await ttPage.notesAddButton.click();
    await expect(ttPage.notesNewEditor).toBeVisible({ timeout: 10000 });

    const joditEditor = ttPage.notesNewEditor.locator(".jodit-wysiwyg");
    await expect(joditEditor).toBeVisible({ timeout: 10000 });

    await pastePngImageIntoEditor(page, joditEditor);

    await expect
      .poll(async () => joditEditor.locator("img").count(), { timeout: 15000 })
      .toBe(1);

    await expect
      .poll(async () => ttPage.notesSaveButton.isEnabled(), { timeout: 15000 })
      .toBe(true);

    await ttPage.notesSaveButton.click();
    await expect(ttPage.notesNewEditor).not.toBeVisible({ timeout: 10000 });
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    await expect(ttPage.notesCount).toContainText("1 note", {
      timeout: 15000,
    });

    const firstNote = ttPage.getAllNoteItems().first();
    const firstNoteTestId = await firstNote.getAttribute("data-testid");
    expect(firstNoteTestId).toMatch(/^note-item-/);
    const noteId = (firstNoteTestId ?? "").replace("note-item-", "");

    const firstNoteContent = ttPage.getNoteContent(noteId);
    const renderedImage = firstNoteContent.locator("img");
    await expect(renderedImage).toBeVisible({ timeout: 10000 });
    await expect(renderedImage).toHaveAttribute(
      "src",
      /\/api\/media\/view\?key=/
    );

    const firstNoteEditButton = ttPage.getNoteEditButton(noteId);
    await expect(firstNoteEditButton).toBeVisible({ timeout: 5000 });
    await firstNoteEditButton.click();

    const noteEditor = ttPage.getNoteEditor(noteId);
    await expect(noteEditor).toBeVisible({ timeout: 5000 });

    const editorTextarea = noteEditor.locator("textarea");
    await expect
      .poll(async () =>
        (await editorTextarea.inputValue().catch(() => "")).trim()
      )
      .toContain("/api/media/view?key=");
    await expect
      .poll(async () =>
        (await editorTextarea.inputValue().catch(() => "")).includes(
          "data:image/"
        )
      )
      .toBe(false);
  });

  test("should edit an existing note with text content", async ({ page }) => {
    await ttPage.addNote("This will be edited");

    // Verify note appears in list
    await expect(page.getByRole("heading", { name: "1 note" })).toBeVisible({
      timeout: 15000,
    });

    const firstNote = ttPage.getAllNoteItems().first();
    const firstNoteTestId = await firstNote.getAttribute("data-testid");
    expect(firstNoteTestId).toMatch(/^note-item-/);
    const noteId = (firstNoteTestId ?? "").replace("note-item-", "");
    const firstNoteContent = ttPage.getNoteContent(noteId);

    await expect(firstNoteContent).toContainText("This will be edited", {
      timeout: 5000,
    });

    const firstNoteEditButton = ttPage.getNoteEditButton(noteId);

    await expect(firstNoteEditButton).toBeVisible({ timeout: 5000 });
    await firstNoteEditButton.click();

    const noteEditor = ttPage.getNoteEditor(noteId);
    await expect(noteEditor).toBeVisible({ timeout: 5000 });

    const editorText2 = await noteEditor.textContent();
    expect(editorText2).toContain("This will be edited");

    // Update the note content
    const joditEditor2 = noteEditor.locator(".jodit-wysiwyg");
    await expect(joditEditor2).toBeVisible({ timeout: 5000 });
    await joditEditor2.click();
    await joditEditor2.fill("This has been edited");
    await expect
      .poll(async () => {
        const editorTextarea = noteEditor.locator("textarea");
        return (await editorTextarea.inputValue().catch(() => "")).trim();
      })
      .toContain("This has been edited");

    const noteSaveButton = page.getByTestId(`note-save-button-${noteId}`);

    await expect(noteSaveButton).toBeVisible({ timeout: 5000 });
    await expect(noteSaveButton).toBeEnabled({ timeout: 5000 });

    await noteSaveButton.click();
    await expect(noteEditor).not.toBeVisible({ timeout: 10000 });

    await expect(firstNoteContent).toContainText("This has been edited", {
      timeout: 10000,
    });

    console.log("Note edited successfully");
  });

  test("should cancel note creation without saving", async ({ page }) => {
    // Click Add button to create a new note
    await ttPage.notesAddButton.click();

    // Wait for Jodit editor to appear
    await expect(ttPage.notesNewEditor).toBeVisible({
      timeout: 10000,
    });

    // Type some content
    const joditEditor = page.locator(".jodit-wysiwyg");
    await joditEditor.click();
    await joditEditor.fill("This will be cancelled");

    // Click Cancel button
    await ttPage.notesCancelButton.click();

    // Verify editor is closed
    await expect(ttPage.notesNewEditor).not.toBeVisible();

    // Verify no note was created
    await expect(page.getByRole("heading", { name: "0 notes" })).toBeVisible({
      timeout: 5000,
    });
  });
});
