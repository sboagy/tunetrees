/** Verifies that delayed audio saves stay with their recording when the sidebar changes. */
import { render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import { ReferenceProvider } from "@/components/references/ReferenceProvider";
import { ReferencesPanel } from "@/components/references/ReferencesPanel";

const db = {};
const [currentTuneId, setCurrentTuneId] = createSignal("a");
const retrySave = vi.fn<() => Promise<void>>();
const openTrack = vi.fn();
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId, setCurrentTuneId }),
}));
vi.mock("@/components/audio/AudioPlayerContext", () => ({
  useAudioPlayer: () => ({ openTrack, prepareTrackChange: async () => {} }),
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({}),
}));
vi.mock("@/lib/context/UIPreferencesContext", () => ({
  useUIPreferences: () => ({ sidebarFontSize: () => "medium" }),
  getSidebarFontClasses: () => ({}),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "owner" }),
    localDb: () => db,
    retryDetachedAudioSave: retrySave,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/byos/draft-store", () => ({
  listAudioDrafts: async () => [],
  getAudioDraft: async () => undefined,
  registerReferenceDraftCapture: () => () => {},
}));
vi.mock("@/lib/byos/provider-selection", () => ({
  getStorageConfig: () => null,
}));
vi.mock("@/lib/db/client-sqlite", () => ({ getDb: () => db }));
vi.mock("@/lib/db/queries/media-assets", () => ({
  getMediaAssetsByTune: async () => [],
  getMediaAssetByReferenceId: async () => undefined,
}));
vi.mock("@/lib/db/queries/references", () => ({
  getFavoriteReferences: () => new Map(),
  getReferencesByTune: async (_db: unknown, tune: string) => [
    {
      id: tune,
      refType: "audio",
      title: tune,
      url: "/recording.wav",
      userRef: "owner",
    },
  ],
}));

it("keeps a pending Retry on its recording and clears it when the save finishes off-screen", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  retrySave
    .mockRejectedValueOnce(new Error("disk unavailable"))
    .mockReturnValueOnce(pending)
    .mockResolvedValue(undefined);
  render(() => (
    <ReferenceProvider>
      <ReferencesPanel />
    </ReferenceProvider>
  ));
  (await screen.findByTestId("reference-link-a")).click();
  const retry = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Retry",
  });
  retry.click();
  expect(screen.getByText("Saving…")).toBeDefined();
  expect(retry.disabled).toBe(true);
  retry.click();
  await waitFor(() => expect(retrySave).toHaveBeenCalledTimes(2));

  setCurrentTuneId("b");
  (await screen.findByTestId("reference-link-b")).click();
  await waitFor(() => expect(openTrack).toHaveBeenCalledOnce());
  expect(openTrack.mock.calls[0][0].referenceId).toBe("b");
  finish();
  await pending;
  setCurrentTuneId("a");
  await screen.findByTestId("reference-link-a");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(openTrack).toHaveBeenCalledOnce();
});
