/** Verify the IrishTune fallback, legacy ties and shared-reference drafts against SQLite and the grid. */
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
const persist = vi.fn(async () => {});
vi.mock("@/lib/db/client-sqlite", () => ({
  getDb: () => db,
  persistDb: () => persist(),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "me" }),
    localDb: () => db,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId: () => "jig" }),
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
    INSERT INTO user_profile (id,last_modified_at) VALUES ('me','2026-01-01'),('other','2026-01-01');
    INSERT INTO tune (id,title,primary_origin,id_foreign,last_modified_at) VALUES ('jig','Tobin','irishtune.info','1917','2026-01-01');
    INSERT INTO reference (id,tune_ref,user_ref,title,url,ref_type,favorite,public,last_modified_at) VALUES
      ('audio','jig','me','Recording','https://example.org/take.wav','audio',1,0,'2026-01-01'),
      ('mine','jig','me','Session','https://thesession.org/tunes/308','sheet-music',0,1,'2026-01-01'),
      ('catalog','jig',NULL,'IrishTune','https://www.irishtune.info/tune/1917/','website',1,1,'2026-01-01'),
      ('shared','jig','other','Score','https://example.org/score','website',1,1,'2026-01-01');
  `);
});
afterEach(() => {
  cleanup();
  sqlite.close();
  vi.clearAllMocks();
});

async function show() {
  render(() => (
    <ReferenceProvider>
      <ReferencesPanel />
      <TuneTitle
        tuneId="jig"
        title="Tobin"
        primaryOrigin="irishtune.info"
        idForeign="1917"
      />
    </ReferenceProvider>
  ));
  await screen.findByTestId("references-list");
}
const ownedFavorites = () =>
  sqlite
    .prepare(
      "SELECT title, public FROM reference WHERE user_ref = 'me' AND favorite = 1"
    )
    .all();

it("restores the default without creating a row, keeps focus and switches back to audio after reopening", async () => {
  const user = userEvent.setup();
  await show();
  expect(screen.getByText("Catalog · Read-only")).toBeTruthy();
  expect(screen.getByText("Shared with others")).toBeTruthy();
  expect(screen.getByTestId("reference-edit-button-mine")).toBeTruthy();
  expect(screen.queryByTestId("reference-edit-button-catalog")).toBeNull();
  const star = screen.getByTestId("reference-favorite-button-catalog");
  expect(star.getAttribute("aria-pressed")).toBe("false");
  star.focus();
  await user.keyboard(" ");
  const selected = await screen.findByRole("button", {
    name: "Favorite IrishTune",
    pressed: true,
  });
  expect(document.activeElement).toBe(selected);
  expect(screen.getByRole("link", { name: "Tobin" }).getAttribute("href")).toBe(
    "https://www.irishtune.info/tune/1917/"
  );
  expect(ownedFavorites()).toEqual([]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM reference").get()).toEqual({
    n: 4,
  });
  expect(selected).toBe(star);
  await user.keyboard("{Enter}");
  expect(star.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("references-count").textContent).toContain(
    "4 references"
  );
  expect(persist).toHaveBeenCalledOnce();
  cleanup();
  const bytes = sqlite.serialize();
  sqlite.close();
  sqlite = new Database(bytes);
  db = drizzle(sqlite);
  await show();
  expect(
    screen.getByRole("button", { name: "Favorite IrishTune", pressed: true })
  ).toBeTruthy();
  await user.click(screen.getByTestId("reference-favorite-button-audio"));
  await screen.findByTestId("tune-title-audio");
  expect(ownedFavorites()).toEqual([{ title: "Recording", public: 0 }]);
  expect(
    sqlite
      .prepare(
        "SELECT user_ref, favorite, sync_version FROM reference WHERE id='catalog'"
      )
      .get()
  ).toEqual({ user_ref: null, favorite: 1, sync_version: 1 });
});

it("retries clearing all personal favorites while preserving other listeners and tunes", async () => {
  sqlite.exec(`
    UPDATE reference SET favorite = 1 WHERE id = 'mine';
    INSERT INTO tune (id,title,last_modified_at) VALUES ('reel','Reel','2026-01-01');
    INSERT INTO reference (id,tune_ref,user_ref,url,favorite,last_modified_at)
    VALUES ('another','reel','me','https://example.org/reel',1,'2026-01-01');
  `);
  await show();
  persist.mockRejectedValueOnce(new Error("Disk full"));
  screen.getByTestId("reference-favorite-button-catalog").click();
  (await screen.findByRole("button", { name: "Retry" })).click();
  await waitFor(() => expect(persist).toHaveBeenCalledTimes(2));
  await screen.findByRole("button", {
    name: "Favorite IrishTune",
    pressed: true,
  });
  expect(
    sqlite
      .prepare("SELECT id FROM reference WHERE favorite = 1 ORDER BY id")
      .all()
  ).toEqual([{ id: "another" }, { id: "catalog" }, { id: "shared" }]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows the matching default when a personal star is cleared even if the catalog flag is off", async () => {
  sqlite.exec("UPDATE reference SET favorite=0 WHERE id='catalog'");
  await show();
  screen.getByTestId("reference-favorite-button-audio").click();
  await screen.findByRole("button", {
    name: "Favorite IrishTune",
    pressed: true,
  });
  expect(ownedFavorites()).toEqual([]);
  expect(screen.queryByTestId("reference-favorite-button-shared")).toBeNull();
  expect(screen.getByTestId("reference-edit-copy-shared")).toBeTruthy();
});

it("does not offer a default star on a catalog link that points to a different tune", async () => {
  sqlite.exec(
    "UPDATE reference SET url='https://www.irishtune.info/tune/999/' WHERE id='catalog'"
  );
  await show();
  expect(screen.queryByTestId("reference-favorite-button-catalog")).toBeNull();
  const copy = screen.getByTestId("reference-edit-copy-catalog");
  expect(copy.getAttribute("aria-label")).toBe("Edit a copy of this reference");
  copy.focus();
  expect((await screen.findByRole("tooltip")).textContent).toMatch(
    /Edit a copy.*original unchanged/
  );
});

it("opens a private draft without inheriting the catalog favorite or writing on cancel", async () => {
  await show();
  screen.getByTestId("reference-edit-copy-catalog").click();
  expect(
    screen.getByTestId<HTMLInputElement>("reference-url-input").value
  ).toBe("https://www.irishtune.info/tune/1917/");
  expect(
    screen.getByTestId<HTMLInputElement>("reference-public-checkbox").checked
  ).toBe(false);
  expect(
    screen.getByTestId<HTMLInputElement>("reference-favorite-checkbox").checked
  ).toBe(false);
  screen.getByTestId("reference-cancel-button").click();
  expect(persist).not.toHaveBeenCalled();
  expect(ownedFavorites()).toEqual([{ title: "Recording", public: 0 }]);
});

it("clears hidden legacy favorites when the displayed personal star is toggled off", async () => {
  sqlite.exec(
    "UPDATE reference SET favorite=1, last_modified_at='2025-12-01' WHERE id='mine'"
  );
  await show();
  const winner = await screen.findByRole("button", {
    name: "Favorite Recording",
    pressed: true,
  });
  winner.click();
  await screen.findByRole("button", {
    name: "Favorite IrishTune",
    pressed: true,
  });
  expect(ownedFavorites()).toEqual([]);
  expect(
    sqlite
      .prepare("SELECT id FROM reference WHERE favorite=1 ORDER BY id")
      .all()
  ).toEqual([{ id: "catalog" }, { id: "shared" }]);
});

it("keeps the shared audio type when copying a stream without a file extension", async () => {
  sqlite.exec(
    "UPDATE reference SET ref_type='audio', url='https://example.org/stream' WHERE id='shared'"
  );
  await show();
  screen.getByTestId("reference-edit-copy-shared").click();
  expect(screen.getByTestId("reference-type-select").textContent).toContain(
    "Audio"
  );
  const user = userEvent.setup();
  await user.type(screen.getByTestId("reference-title-input"), " copy");
  screen.getByTestId("reference-submit-button").click();
  await waitFor(() => expect(persist).toHaveBeenCalledOnce());
  expect(
    sqlite
      .prepare(
        "SELECT title,ref_type,public,favorite FROM reference WHERE user_ref='me' AND url='https://example.org/stream'"
      )
      .get()
  ).toEqual({ title: "Score copy", ref_type: "audio", public: 0, favorite: 0 });
});

it("closes a clean copy immediately after its changes are undone", async () => {
  await show();
  screen.getByTestId("reference-edit-copy-shared").click();
  const share = screen.getByTestId("reference-public-checkbox");
  share.click();
  share.click();
  screen.getByTestId("reference-cancel-button").click();
  expect(screen.queryByTestId("reference-form")).toBeNull();
  expect(screen.queryByText("Discard Changes?")).toBeNull();
  expect(persist).not.toHaveBeenCalled();
});
