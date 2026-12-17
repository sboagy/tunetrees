/**
 * REFS-003: Audio Reference Waveform Persistence
 * Priority: Critical
 *
 * Guards favorite title playback and the save/reopen path for marks, regions and settings.
 */

import {
  type Locator,
  type Page,
  expect as playwrightExpect,
} from "@playwright/test";
import {
  configureMockGoogleDriveByos,
  createSilentWavBuffer,
  saveMockGoogleStorageSettings,
} from "../helpers/byos-provider";
import { resetLocalDbAndResync } from "../helpers/local-db-lifecycle";
import {
  getTestUserClient,
  setupDeterministicTestParallel,
} from "../helpers/practice-scenarios";
import { runTestHook } from "../helpers/practice-view";
import { setOfflineForTest } from "../helpers/sync-error-guard";
import { test } from "../helpers/test-fixture";
import { TuneTreesPage } from "../page-objects/TuneTreesPage";

const expect = playwrightExpect.configure({ timeout: 10000 });
let ttPage: TuneTreesPage;

async function readPersistedAudioState(page: Page, referenceId: string) {
  return page.evaluate((id) => {
    return (globalThis as any).__ttTestApi?.readMediaAssetRegions(id) ?? null;
  }, referenceId);
}

async function showReferenceList(page: Page, ui: TuneTreesPage) {
  await ui.navigateToTab("catalog");
  await expect(ui.catalogGrid).toBeVisible({ timeout: 10000 });

  await ui.searchForTune("Banish Misfortune", ui.catalogGrid);
  const tuneRow = ui
    .getRows("catalog")
    .filter({ hasText: "Banish Misfortune" })
    .first();
  await expect(tuneRow).toBeVisible();
  await ui.selectGridRow(tuneRow, { timeout: 10_000 });

  await ui.ensureSidebarExpanded();
  await ui.ensureTuneInfoExpanded();

  await expect(
    page.getByRole("heading", { name: "Banish Misfortune" })
  ).toBeVisible({ timeout: 10000 });
}

async function mockRecording(page: Page, userId: string) {
  await configureMockGoogleDriveByos(page, userId);
  // Use a long enough clip to observe transport transitions before it ends.
  const audioBytes = createSilentWavBuffer(12);
  await page.route(
    (url) =>
      url.hostname === "www.googleapis.com" &&
      url.searchParams.get("alt") === "media",
    (route) => route.fulfill({ contentType: "audio/wav", body: audioBytes })
  );
  return audioBytes;
}

async function uploadAndOpenAudio(page: Page, userId: string) {
  const audioBytes = await mockRecording(page, userId);
  await ttPage.referencesAddButton.click();
  await expect(ttPage.referenceForm).toBeVisible({ timeout: 10000 });

  await saveMockGoogleStorageSettings(page);

  await ttPage.selectReferenceType("audio");
  await ttPage.referenceAudioSourceUploadButton.click();
  await ttPage.referenceAudioFileInput.setInputFiles({
    name: "tt-e2e-audio-persist.wav",
    mimeType: "audio/wav",
    buffer: audioBytes,
  });

  await expect(ttPage.referenceAudioSelectedFile).toHaveText(
    "tt-e2e-audio-persist.wav",
    {
      timeout: 5000,
    }
  );
  await expect(ttPage.referenceSubmitButton).toBeEnabled({ timeout: 5000 });

  await ttPage.referenceSubmitButton.click();
  await page.waitForLoadState("networkidle", { timeout: 15000 });
  await expect(ttPage.referencesCount).toHaveText(/^2 references$/i, {
    timeout: 20000,
  });

  const audioReference = ttPage.referencesList
    .locator('[data-testid^="reference-link-"]')
    .filter({ hasText: "tt-e2e-audio-persist" })
    .first();
  const referenceTestId = await audioReference.getAttribute("data-testid");
  const referenceId = referenceTestId?.replace("reference-link-", "");

  expect(referenceId).toBeTruthy();

  await audioReference.click();

  await expect(ttPage.audioPlayerOverlay).toBeVisible({ timeout: 10000 });
  await expect(ttPage.audioPlayerTitle).toContainText("tt-e2e-audio-persist");

  // Ensure WaveSurfer and regions plugin are fully ready before annotation clicks.
  await expect(ttPage.audioPlayerPlayToggle).toBeEnabled({ timeout: 10000 });

  await expect(page.getByTestId("audio-player-duration")).toHaveText("0:12");
  return { audioReference, referenceId };
}

async function activateWaveformButton(button: Locator) {
  if (test.info().project.use.hasTouch) await button.tap();
  else await button.click();
}

async function dragWaveform(page: Page, x: number, y: number, deltaX: number) {
  if (test.info().project.name === "Mobile Chrome") {
    // Playwright's touchscreen has tap only. Send a real touch sequence so
    // this also exercises pointer capture and the browser's touch cancellation.
    const client = await page.context().newCDPSession(page);
    try {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      // WaveSurfer gives a coarse pointer 100 ms before it recognizes a region drag.
      await page.waitForTimeout(120);
      for (let step = 1; step <= 8; step++) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + (deltaX * step) / 8, y }],
        });
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    } finally {
      await client.detach();
    }
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 8 });
  await page.mouse.up();
}

test.describe("REFS-003: Audio Reference Waveform Persistence", () => {
  test.setTimeout(180_000);

  test.beforeEach(async ({ page, testUser }) => {
    ttPage = new TuneTreesPage(page);

    await setupDeterministicTestParallel(page, testUser, {
      clearRepertoire: true,
      seedRepertoire: [],
      clearNotesAndReferences: true,
    });

    await showReferenceList(page, ttPage);
  });

  test("opens the selected favorite audio from the catalog title without reloading", async ({
    page,
    testUser,
  }) => {
    const { referenceId } = await uploadAndOpenAudio(page, testUser.userId);
    await ttPage.audioPlayerCloseButton.click();
    await page.getByTestId(`reference-edit-button-${referenceId}`).click();
    await ttPage.referenceFavoriteCheckbox.check();
    await ttPage.referenceSubmitButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(ttPage.referenceForm).toBeHidden({ timeout: 10000 });
    await ttPage.sidebarCollapseButton.first().click();
    const title = ttPage.catalogGrid.getByRole("button", {
      name: "Open audio player for Banish Misfortune",
      exact: true,
    });
    await expect(title).toBeVisible({ timeout: 10000 });
    await title.click();
    await expect(ttPage.audioPlayerTitle).toContainText("tt-e2e-audio-persist");
    await expect(ttPage.audioPlayerPlayToggle).toBeEnabled({ timeout: 10000 });
    await ttPage.audioPlayerCloseButton.click();
    await expect(title).toBeFocused();
  });

  test("should persist waveform marks, regions, tempo, and zoom after closing and reopening", async ({
    page,
    testUser,
  }) => {
    const { audioReference, referenceId } = await uploadAndOpenAudio(
      page,
      testUser.userId
    );
    // Canvas lives in WaveSurfer's open shadow root; readiness alone does not
    // prove the waveform renderer survived the library upgrade.
    await expect(
      ttPage.audioPlayerWaveform.locator("canvas").first()
    ).toBeVisible({
      timeout: 10000,
    });
    await ttPage.audioPlayerPlayToggle.click();
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Pause (,)");
    await expect(ttPage.audioPlayerCurrentTime).not.toHaveText("0:00");
    await ttPage.audioPlayerPlayToggle.click();
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Resume (,)");
    await ttPage.audioPlayerStop.click();
    await expect(ttPage.audioPlayerCurrentTime).toHaveText("0:00");
    await ttPage.audioPlayerWaveform.click({ position: { x: 100, y: 64 } });
    await expect(ttPage.audioPlayerCurrentTime).not.toHaveText("0:00");
    const stop = ttPage.audioPlayerStop;
    const cursor = ttPage.audioPlayerCurrentTime;
    const wrapper = ttPage.audioPlayerWaveform.locator('[part="wrapper"]');
    const waveWidth = (await wrapper.boundingBox())!.width;
    const chosenTime = `0:${String(Math.floor((12 * 100) / waveWidth)).padStart(2, "0")}`;
    await expect(cursor).toHaveText(chosenTime);
    expect(chosenTime).toMatch(/^0:\d{2}$/);
    await expect(ttPage.audioPlayerChosenStart).toHaveText(
      `Chosen start ${chosenTime}`
    );
    const startFlag = ttPage.audioPlayerStartSlider;
    await expect(startFlag).toBeVisible({ timeout: 10000 });
    await expect(stop).toBeDisabled();
    expect(
      await page.evaluate(
        () =>
          !document.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "/",
              cancelable: true,
              bubbles: true,
            })
          )
      )
    ).toBe(true);
    await ttPage.audioPlayerPlayToggle.click();
    await expect(cursor).not.toHaveText(chosenTime);
    await stop.click();
    await expect(cursor).toHaveText(chosenTime);
    await expect(stop).toBeDisabled();
    await ttPage.audioPlayerWaveform.click({ position: { x: 0, y: 64 } });

    await ttPage.audioPlayerAddRegionButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(ttPage.audioPlayerRegionList).toContainText("Loop 1");
    const firstLoopToggle = ttPage.audioPlayerLoopToggle("Loop 1");
    await expect(firstLoopToggle).not.toBeChecked({
      timeout: 10_000,
    });
    const loopName = ttPage.audioPlayerWaveform.getByRole("button", {
      name: "Activate Loop 1",
      exact: true,
    });
    await activateWaveformButton(loopName);
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Play (,)");
    await expect(
      ttPage.audioPlayerRegionList.getByRole("button", {
        name: /Selected: Loop 1/,
      })
    ).toBeVisible({ timeout: 10000 });
    const loopGuide = ttPage.audioPlayerWaveform.locator('[part="loop-guide"]');
    await expect(loopGuide.getByText("Play once")).toBeVisible({
      timeout: 10000,
    });
    await expect(loopGuide).toHaveCSS("pointer-events", "none");
    await firstLoopToggle.check();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(loopGuide.getByText("Repeat")).toBeVisible({
      timeout: 10_000,
    });
    await ttPage.audioPlayerPlayToggle.click();
    // Observe a real wrap across the four-second region boundary, rather than
    // only checking that the loop checkbox changes its appearance.
    await expect(ttPage.audioPlayerCurrentTime).toHaveText("0:03", {
      timeout: 10000,
    });
    await expect(ttPage.audioPlayerCurrentTime).toHaveText("0:00", {
      timeout: 10000,
    });
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Pause (,)");
    await firstLoopToggle.uncheck();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(loopGuide.getByText("Play once")).toBeVisible({
      timeout: 10_000,
    });
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Play (,)", {
      timeout: 10000,
    });
    await expect(cursor).toHaveText("0:04");
    await ttPage.audioPlayerPlayToggle.click();
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Pause (,)");
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Play (,)", {
      timeout: 10000,
    });
    await expect(cursor).toHaveText("0:04");

    // A single click inside the shaded block chooses a whole-track start.
    const body = ttPage.audioPlayerWaveform.locator('[part~="region"]').first();
    const rect = (await body.boundingBox())!;
    await body.click({ position: { x: rect.width / 2, y: rect.height * 0.8 } });
    await expect(firstLoopToggle).not.toBeChecked({
      timeout: 10_000,
    });
    await expect(loopGuide).toBeHidden();
    await expect(
      ttPage.audioPlayerRegionList.getByRole("button", {
        name: /Selected: Loop 1/,
      })
    ).toBeVisible({ timeout: 10000 });
    await ttPage.audioPlayerPlayToggle.click();
    await expect(cursor).toHaveText("0:05", { timeout: 10000 });
    await loopName.press("Enter");
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Pause (,)");
    await expect(cursor).toHaveText("0:00");
    await expect(loopGuide).toBeVisible({ timeout: 10000 });
    await expect(firstLoopToggle).not.toBeChecked();
    await stop.click();
    await ttPage.audioPlayerAddBeatButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(ttPage.audioPlayerRegionList).toContainText("Beat 1");
    await page.keyboard.press("s");
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(ttPage.audioPlayerRegionList).toContainText("Section 1");

    await ttPage.audioPlayerTempoInput.fill("25");
    await ttPage.audioPlayerZoomInput.fill("200");
    await ttPage.audioPlayerZoomInput.press("Enter");
    await page.waitForLoadState("networkidle", { timeout: 15000 });

    await expect(ttPage.audioPlayerZoomInput).toHaveValue("200");
    await expect(ttPage.audioPlayerTempoInput).toHaveValue("25");
    // Check the rendered waveform after WaveSurfer redraws, including fractional pixel rounding.
    await expect
      .poll(async () => (await wrapper.boundingBox())!.width / waveWidth)
      .toBeCloseTo(2, 1);

    await ttPage.closeAudioPlayer();
    await expect(audioReference).toBeFocused();
    expect(
      await page.evaluate(() =>
        document.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "/",
            cancelable: true,
            bubbles: true,
          })
        )
      )
    ).toBe(true);
    await page.waitForTimeout(500);

    const persistedRegionsJson = await readPersistedAudioState(
      page,
      referenceId!
    );
    expect(persistedRegionsJson).toBeTruthy();

    const persistedState = JSON.parse(persistedRegionsJson!) as {
      regions: Array<{ label?: string | null }>;
      settings: { playbackRate: number; zoomPercent: number };
    };

    expect(persistedState.settings).toMatchObject({
      playbackRate: 0.25,
      zoomPercent: 200,
    });
    expect(persistedState.regions).toMatchObject([
      { label: "Loop 1" },
      { label: "Beat 1" },
      { label: "Section 1" },
    ]);

    await audioReference.click();

    await expect(ttPage.audioPlayerOverlay).toBeVisible({ timeout: 10000 });
    await expect(ttPage.audioPlayerRegionList).toContainText("Loop 1");
    await expect(ttPage.audioPlayerRegionList).toContainText("Beat 1");
    await expect(ttPage.audioPlayerRegionList).toContainText("Section 1");
    await expect(ttPage.audioPlayerZoomInput).toHaveValue("200");
    await expect(ttPage.audioPlayerTempoInput).toHaveValue("25");
    await expect(loopGuide).toBeHidden();
    await loopName.press("Space");
    await expect(loopGuide).toBeVisible({ timeout: 10000 });
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Play (,)");

    // A passage in the middle of the recording must leave visible space on both sides.
    await ttPage.audioPlayerZoomFit.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    // Wait for the fit redraw before seeking at the center of the full recording.
    await expect
      .poll(async () => (await wrapper.boundingBox())!.width / waveWidth)
      .toBeCloseTo(1, 1);
    await ttPage.audioPlayerWaveform.click();
    await ttPage.audioPlayerAddRegionButton.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await ttPage.audioPlayerRegionList
      .getByRole("button", { name: /Loop 2/ })
      .click();
    const frame = loopGuide.locator('[part="active-loop-frame"]');
    const activeRegion = ttPage.audioPlayerWaveform
      .locator('[part~="region"]')
      .filter({ hasText: "Loop 2" });
    const bounds = await frame.boundingBox();
    const wave = await loopGuide.boundingBox();
    const block = await activeRegion.boundingBox();
    expect(bounds).toBeTruthy();
    expect(bounds!.x).toBeGreaterThan(wave!.x);
    expect(bounds!.x + bounds!.width).toBeLessThan(wave!.x + wave!.width);
    expect(Math.abs(bounds!.x - block!.x)).toBeLessThan(1);
    expect(Math.abs(bounds!.width - block!.width)).toBeLessThan(1);

    // The lower loop handle and the Start flag share a time but have separate hit areas.
    await ttPage.audioPlayerWaveform.scrollIntoViewIfNeeded();
    const second = wave!.width / 12;
    const initial = Number(await startFlag.getAttribute("aria-valuenow"));
    const edge = (await activeRegion
      .locator('[part~="region-handle-left"]')
      .boundingBox())!;
    await dragWaveform(
      page,
      edge.x + edge.width / 2,
      edge.y + edge.height * 0.8,
      -second
    );
    const earlier = Number(await startFlag.getAttribute("aria-valuenow"));
    expect(earlier).toBeCloseTo(initial - 1, 1);
    await expect(loopGuide).toBeVisible({ timeout: 10000 });

    const secondLoopToggle = ttPage.audioPlayerLoopToggle("Loop 2");
    await secondLoopToggle.check();
    await page.waitForLoadState("networkidle", { timeout: 15000 });
    await expect(firstLoopToggle).not.toBeChecked();
    await ttPage.audioPlayerWaveform.scrollIntoViewIfNeeded();
    const flag = (await startFlag.boundingBox())!;
    await dragWaveform(
      page,
      flag.x + flag.width / 2,
      flag.y + flag.height / 2,
      2 * second
    );
    expect(Number(await startFlag.getAttribute("aria-valuenow"))).toBeCloseTo(
      earlier + 2,
      1
    );
    await expect(secondLoopToggle).toBeChecked();
    await startFlag.press("ArrowLeft");
    expect(Number(await startFlag.getAttribute("aria-valuenow"))).toBeCloseTo(
      earlier + 1,
      1
    );
    // Grab the exposed line inside the block and move it beyond the loop end.
    const line = (await ttPage.audioPlayerWaveform
      .locator('[part="start-line"]')
      .boundingBox())!;
    await dragWaveform(
      page,
      line.x + 1,
      line.y + line.height * 0.8,
      5 * second
    );
    await expect(loopGuide).toBeHidden();
    await expect(secondLoopToggle).not.toBeChecked({
      timeout: 10_000,
    });
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Play (,)");
  });

  test("restores offline practice positions on a second device after sync", async ({
    page,
    browser,
    baseURL,
    storageState,
    testUser,
    testUserKey,
  }) => {
    const { audioReference, referenceId } = await uploadAndOpenAudio(
      page,
      testUser.userId
    );
    const flag = ttPage.audioPlayerStartSlider;
    await setOfflineForTest(page.context(), true);
    try {
      await flag.press("ArrowRight");
      await flag.press("ArrowRight");
      await ttPage.audioPlayerTempoInput.fill("75");
      await ttPage.audioPlayerTempoInput.press("Enter");
      await page.waitForLoadState("networkidle", { timeout: 15000 });
      await ttPage.audioPlayerPlayToggle.click();
      await expect(ttPage.audioPlayerCurrentTime).toHaveText("0:04");
      await ttPage.audioPlayerPlayToggle.click();
      await ttPage.closeAudioPlayer();
    } finally {
      await setOfflineForTest(page.context(), false);
    }
    const expected = JSON.parse(
      (await readPersistedAudioState(page, referenceId!))!
    );
    expect(expected.positions.chosenStart).toBe(2);
    expect(expected.positions.playhead).toBeGreaterThanOrEqual(4);
    await audioReference.click();
    await expect(ttPage.audioPlayerPlayToggle).toHaveText("Resume (,)");
    await ttPage.closeAudioPlayer();
    await runTestHook(page, "__forceSyncUpForTest");
    const { supabase } = await getTestUserClient(testUserKey);
    await expect
      .poll(async () => {
        const { data } = await supabase
          .from("media_asset")
          .select("regions_json")
          .eq("reference_ref", referenceId!)
          .single();
        return JSON.parse(data?.regions_json ?? "{}").positions;
      })
      .toEqual(expected.positions);
    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      test.info().project.use;
    const context = await browser.newContext({
      baseURL,
      storageState,
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    try {
      const peer = await context.newPage();
      await resetLocalDbAndResync(peer);
      await runTestHook(peer, "__forceSyncDownForTest");
      await expect
        .poll(() => readPersistedAudioState(peer, referenceId!))
        .toEqual(JSON.stringify(expected));
      await mockRecording(peer, testUser.userId);
      const ui = new TuneTreesPage(peer);
      await showReferenceList(peer, ui);
      await peer.getByTestId(`reference-link-${referenceId}`).click();
      await expect(ui.audioPlayerPlayToggle).toHaveText("Resume (,)");
      await expect(ui.audioPlayerTempoInput).toHaveValue("75");
      await expect(ui.audioPlayerChosenStart).toHaveText("Chosen start 0:02");
      const savedSecond = Math.floor(expected.positions.playhead);
      await expect(ui.audioPlayerCurrentTime).toHaveText(
        `${Math.floor(savedSecond / 60)}:${String(savedSecond % 60).padStart(2, "0")}`
      );
      await ui.audioPlayerPlayToggle.click();
      // Wait for the displayed clock to pass the actual saved fractional position.
      await expect
        .poll(async () => {
          const [minutes, seconds] = (
            (await ui.audioPlayerCurrentTime.textContent()) ?? ""
          )
            .split(":")
            .map(Number);
          return minutes * 60 + seconds;
        })
        .toBeGreaterThan(expected.positions.playhead);
      // Exercise the pagehide checkpoint without terminating the test page.
      // The SQLite write is asynchronous and playback continues while it settles.
      await peer.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent("pagehide"))
      );
      await expect
        .poll(async () => {
          const json = await readPersistedAudioState(peer, referenceId!);
          return JSON.parse(json ?? "{}").positions?.playhead;
        })
        .toBeGreaterThan(expected.positions.playhead);
      await expect(ui.audioPlayerPlayToggle).toHaveText("Pause (,)");

      await peer.getByTestId("audio-player-restart-button").click();
      await expect(ui.audioPlayerCurrentTime).toHaveText("0:02");
      await ui.audioPlayerStop.click();
      await expect(ui.audioPlayerPlayToggle).toHaveText("Play (,)");
      await ui.closeAudioPlayer();
    } finally {
      await context.close();
    }
  });
});
