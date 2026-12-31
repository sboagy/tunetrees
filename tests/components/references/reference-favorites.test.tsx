/** Exercises #1056 through the References panel, grid title and local SQLite queries.
 * Reopen the snapshot taken at the persistence boundary to simulate a fresh session.
 */
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import Database from "better-sqlite3";
import {
  type BetterSQLite3Database,
  drizzle,
} from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TuneTitle } from "@/components/grids/TuneTitle";
import { ReferenceProvider } from "@/components/references/ReferenceProvider";
import { ReferencesPanel } from "@/components/references/ReferencesPanel";
import { applyMigrations } from "@/lib/services/test-schema-loader";

let sqlite: InstanceType<typeof Database>;
let db: BetterSQLite3Database;
let snapshot: Buffer;
const persist = vi.fn(async () => {
  snapshot = sqlite.serialize();
});
const openTrack = vi.fn();

vi.mock("@/lib/db/client-sqlite", () => ({
  getDb: () => db,
  persistDb: () => persist(),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "owner" }),
    localDb: () => db,
    retryDetachedAudioSave: async () => {},
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId: () => "reel" }),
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
vi.mock("@/lib/byos/draft-store", () => ({
  listAudioDrafts: async () => [],
  getAudioDraft: async () => undefined,
  registerReferenceDraftCapture: () => () => {},
}));

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite);
  applyMigrations(db);
  sqlite.exec(`
    INSERT INTO user_profile (id, last_modified_at) VALUES
      ('owner', '2026-01-01'), ('other', '2026-01-01');
    INSERT INTO tune (id, title, last_modified_at) VALUES
      ('reel', 'The Reel', '2026-01-01'), ('jig', 'The Jig', '2026-01-01');
    INSERT INTO reference (id, tune_ref, user_ref, title, url, ref_type, favorite, public, last_modified_at) VALUES
      ('web', 'reel', 'owner', 'Score', 'https://example.org/score', 'website', 0, 0, '2026-01-01'),
      ('audio', 'reel', 'owner', 'Take Two', 'https://example.org/two.wav', 'audio', 0, 0, '2026-01-01'),
      ('shared', 'reel', 'other', 'Shared', 'https://example.org/shared', 'website', 1, 1, '2026-01-01'),
      ('system', 'reel', NULL, 'System', 'https://example.org/system', 'website', 0, 0, '2026-01-01'),
      ('another', 'jig', 'owner', 'Other tune', 'https://example.org/jig', 'website', 1, 0, '2026-01-01');
  `);
});

afterEach(() => {
  cleanup();
  sqlite.close();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function showReferences() {
  render(() => (
    <ReferenceProvider>
      <ReferencesPanel />
      <TuneTitle tuneId="reel" title="The Reel" />
    </ReferenceProvider>
  ));
  const web = await screen.findByRole("button", { name: "Favorite Score" });
  const audio = screen.getByRole("button", { name: "Favorite Take Two" });
  return { web, audio };
}

it("switches a live grid title from a link to audio without opening either from the stars", async () => {
  const open = vi.spyOn(globalThis, "open").mockReturnValue(null);
  const { web, audio } = await showReferences();
  expect(
    screen.getAllByRole("button", { name: /^Favorite /, pressed: false })
  ).toHaveLength(2);
  web.click();
  const link = await screen.findByRole("link", { name: "The Reel" });
  expect(link.getAttribute("href")).toBe("https://example.org/score");
  expect(web.getAttribute("aria-pressed")).toBe("true");
  expect(web.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");

  audio.click();
  const title = await screen.findByRole("button", {
    name: "Open audio player for The Reel",
  });
  expect(web.getAttribute("aria-pressed")).toBe("false");
  expect(audio.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByTestId("references-edit-form")).toBeNull();
  expect(open).not.toHaveBeenCalled();
  expect(openTrack).not.toHaveBeenCalled();
  expect(
    sqlite
      .prepare("SELECT id FROM reference WHERE favorite = 1 ORDER BY id")
      .all()
  ).toEqual([{ id: "another" }, { id: "audio" }, { id: "shared" }]);
  title.click();
  await waitFor(() =>
    expect(openTrack).toHaveBeenCalledWith(
      expect.objectContaining({
        referenceId: "audio",
        url: "https://example.org/two.wav",
      }),
      title
    )
  );
});

it("restores the favorite and grid action from the persisted database", async () => {
  const { audio } = await showReferences();
  audio.click();
  await screen.findByTestId("tune-title-audio");
  cleanup();
  sqlite.close();
  sqlite = new Database(snapshot);
  db = drizzle(sqlite);
  const restored = await showReferences();
  expect(restored.audio.getAttribute("aria-pressed")).toBe("true");
  screen.getByTestId("tune-title-audio").click();
  await waitFor(() => expect(openTrack).toHaveBeenCalledOnce());
});

it("keeps keyboard focus on the toggle and clears a favorite on second activation", async () => {
  const user = userEvent.setup();
  const { web } = await showReferences();
  web.focus();
  await user.keyboard(" ");
  await screen.findByRole("link", { name: "The Reel" });
  expect(document.activeElement).toBe(web);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(web.getAttribute("aria-pressed")).toBe("false"));
  expect(screen.queryByRole("link", { name: "The Reel" })).toBeNull();
  expect(web.querySelector("svg")?.getAttribute("fill")).toBe("none");
});

it("starts Edit with the favorite selected directly in the list", async () => {
  const { web } = await showReferences();
  web.click();
  await screen.findByRole("link", { name: "The Reel" });
  screen.getByTestId("reference-edit-button-web").click();
  expect(
    screen.getByTestId<HTMLInputElement>("reference-favorite-checkbox").checked
  ).toBe(true);
});

it("blocks overlapping changes and retries the same selection after a persistence failure", async () => {
  persist.mockRejectedValueOnce(new Error("Storage full"));
  const { web, audio } = await showReferences();
  web.click();
  audio.click();
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(persist).toHaveBeenCalledOnce();
  retry.click();
  await waitFor(() => expect(persist).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(web.getAttribute("aria-pressed")).toBe("true");
  expect(audio.getAttribute("aria-pressed")).toBe("false");
});
