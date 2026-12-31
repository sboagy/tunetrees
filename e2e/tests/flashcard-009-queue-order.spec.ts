/** FLASHCARD-009 (P1): hide submitted cards without skipping the next tune. */
import { expect } from "@playwright/test";
import {
  TEST_TUNE_BANISH_ID,
  TEST_TUNE_KESH_ID,
  TEST_TUNE_MASONS_ID,
  TEST_TUNE_MORRISON_ID,
} from "../../tests/fixtures/test-data";
import { STANDARD_TEST_DATE, setStableDate } from "../helpers/clock-control";
import { setupForPracticeTestsParallel } from "../helpers/practice-scenarios";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

test("hiding two submitted cards from card two opens the original third tune", async ({
  page,
  context,
  testUser,
}) => {
  const app = new TuneTreesPage(page);
  const ready = { timeout: 15000 };
  const today = new Date(STANDARD_TEST_DATE);
  await setStableDate(context, today);
  await setupForPracticeTestsParallel(page, testUser, {
    repertoireTunes: [
      TEST_TUNE_KESH_ID,
      TEST_TUNE_MASONS_ID,
      TEST_TUNE_BANISH_ID,
      TEST_TUNE_MORRISON_ID,
    ],
    scheduleDaysAgo: 1,
    scheduleBaseDate: today,
    startTab: "practice",
  });

  await app.setShowSubmitted(true, 0);
  await app.enableFlashcardMode(0);
  await expect(app.flashcardHeaderCounter).toHaveText("1 of 4", ready);
  await app.selectFlashcardEvaluation("good", 0);
  await page.waitForLoadState("networkidle", ready);
  await app.flashcardNextButton.click();
  await expect(app.flashcardHeaderCounter).toHaveText("2 of 4", ready);
  await app.selectFlashcardEvaluation("good", 0);
  await page.waitForLoadState("networkidle", ready);
  await expect(app.submitEvaluationsButton).toContainText("2", ready);

  // Read the actual successor rather than assuming a particular catalog order.
  await app.flashcardNextButton.click();
  await expect(app.flashcardHeaderCounter).toHaveText("3 of 4", ready);
  const third = await app.getFlashcardTitle();
  await app.flashcardPrevButton.click();
  await expect(app.flashcardHeaderCounter).toHaveText("2 of 4", ready);
  await app.submitEvaluationsButton.click();
  await page.waitForLoadState("networkidle", ready);
  await expect(app.flashcardView.getByTestId(/^practice-again-/)).toBeVisible(
    ready
  );
  await expect(app.flashcardHeaderCounter).toHaveText("2 of 4", ready);

  await app.setShowSubmitted(false, 0);
  await expect(app.flashcardHeaderCounter).toHaveText("1 of 2", ready);
  await expect(app.flashcardTitle).toHaveText(third, ready);
});
