/** Restored sidebar selections must wait for local SQLite, independent of sync and BYOS. */
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotesPanel } from "@/components/notes/NotesPanel";
import { ReferenceProvider } from "@/components/references/ReferenceProvider";
import { ReferencesPanel } from "@/components/references/ReferencesPanel";
import StorageProviderSettings from "@/routes/user-settings/storage-provider";

const [localDb, publish] = createSignal<object | null>(null);
const [currentTuneId, selectTune] = createSignal("restored");
const { readReferences, readAssets, readNotes } = vi.hoisted(() => ({
  readReferences: vi.fn(async (_db: object, tuneId: string) => [
    {
      id: "site",
      tuneRef: tuneId,
      userRef: null,
      title: "Public score",
      url: "https://example.org/score",
    },
    {
      id: "take",
      tuneRef: tuneId,
      userRef: "listener",
      refType: "audio",
      title: "Recording",
      url: "byos:google-drive:take",
    },
  ]),
  readAssets: vi.fn(async () => [
    { referenceRef: "take", originalFilename: "take.wav" },
  ]),
  readNotes: vi.fn(async () => [
    { id: "first", userRef: "listener", noteText: "Watch the pickup." },
  ]),
}));
const readConfig =
  vi.fn<() => { providerId: string; folderName: string } | null>();

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "listener" }),
    session: () => null,
    localDb,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId, setCurrentTuneId: selectTune }),
}));
vi.mock("@/components/audio/AudioPlayerContext", () => ({
  useAudioPlayer: () => ({}),
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({}),
}));
vi.mock("@/lib/context/UIPreferencesContext", () => ({
  useUIPreferences: () => ({ sidebarFontSize: () => "medium" }),
  getSidebarFontClasses: () => ({}),
}));
vi.mock("@/components/notes/NotesEditor", () => ({ NotesEditor: () => null }));
vi.mock("@/lib/byos/draft-store", () => ({
  listAudioDrafts: async () => [],
  getAudioDraft: async () => undefined,
  registerReferenceDraftCapture: () => () => {},
}));
vi.mock("@/lib/byos/provider-selection", () => ({
  getStorageConfig: () => readConfig(),
}));
vi.mock("@/lib/byos/local-secret-store", () => ({
  getLocalRefreshToken: async () => null,
}));
vi.mock("@/lib/db/queries/references", () => ({
  getFavoriteReferences: () => new Map(),
  getReferencesByTune: readReferences,
}));
vi.mock("@/lib/db/queries/media-assets", () => ({
  getMediaAssetsByTune: readAssets,
}));
vi.mock("@/lib/db/queries/notes", () => ({ getNotesByTune: readNotes }));

beforeEach(() => {
  publish(null);
  selectTune("restored");
  readConfig.mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderSidebar() {
  render(() => (
    <ReferenceProvider>
      <ReferencesPanel />
      <NotesPanel />
    </ReferenceProvider>
  ));
}

it("does not report empty lists or query a global database during startup", () => {
  renderSidebar();
  expect(screen.getByTestId("references-loading")).toBeDefined();
  expect(screen.getByTestId("notes-loading")).toBeDefined();
  expect(screen.queryByText("No references yet")).toBeNull();
  expect(screen.queryByTestId("notes-empty-message")).toBeNull();
  expect(readReferences).not.toHaveBeenCalled();
  expect(readAssets).not.toHaveBeenCalled();
  expect(readNotes).not.toHaveBeenCalled();
});

it("loads web, audio, and notes as soon as SQLite arrives without a provider or a sync completion", async () => {
  renderSidebar();
  const db = {};
  publish(db);
  await screen.findByText("Public score");
  await screen.findByText("take.wav");
  await screen.findByText("Watch the pickup.");
  expect(readReferences).toHaveBeenCalledWith(db, "restored", "listener");
  expect(readAssets).toHaveBeenCalledWith(db, "restored", "listener");
  expect(readNotes).toHaveBeenCalledWith(db, "restored");
  expect(screen.queryByTestId("references-loading")).toBeNull();
  expect(screen.queryByTestId("notes-loading")).toBeNull();
});

it("uses the latest tune when selection changes before SQLite is ready", async () => {
  renderSidebar();
  selectTune("next");
  const db = {};
  publish(db);
  await screen.findByText("Public score");
  expect(readReferences).toHaveBeenCalledExactlyOnceWith(
    db,
    "next",
    "listener"
  );
  expect(readNotes).toHaveBeenCalledExactlyOnceWith(db, "next");
});

it("distinguishes checking settings from a missing provider and from missing authorization", async () => {
  readConfig.mockReturnValue({ providerId: "dropbox", folderName: "Tunes" });
  render(() => <StorageProviderSettings />);
  expect(screen.getByTestId("byos-connection-status").textContent).toBe(
    "Loading storage settings…"
  );
  publish({});
  await screen.findByText(/Storage configured\. Connect this device/);
  expect(
    screen.getByTestId<HTMLInputElement>("byos-provider-dropbox").checked
  ).toBe(true);
  expect(screen.getByTestId<HTMLInputElement>("byos-folder-name").value).toBe(
    "Tunes"
  );
});
