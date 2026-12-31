/**
 * Preview dates that have no queue on the real Practice page and prove nothing is written.
 * Only the app shell and grid are stubbed. The queue controller, toolbar, picker,
 * SQLite views and sync-outbox triggers are the production ones.
 */
import { readFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { createSignal, For } from "solid-js";
import { toast } from "solid-sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TunesGridScheduled } from "@/components/grids/TunesGridScheduled";
import {
  MobileControlBarProvider,
  useMobileControlBar,
} from "@/components/layout/MobileControlBarContext";
import { RepertoireToolbar } from "@/components/repertoire/RepertoireToolbar";
import { persistDb } from "@/lib/db/client-sqlite";
import { initializeViews } from "@/lib/db/init-views";
import {
  enableSyncTriggers,
  installSyncTriggers,
  suppressSyncTriggers,
} from "@/lib/db/install-triggers";
import {
  dailyPracticeQueue,
  goal,
  note,
  repertoireTune,
  tableTransientData,
  tune,
} from "@/lib/db/schema";
import { getBuiltInGoals } from "@/lib/goals/builtins";
import { canonicalJson } from "@/lib/goals/config";
import { runGoalQueueCommand } from "@/lib/goals/queue-commands";
import { readPreferredQueue } from "@/lib/services/practice-queue";
import {
  combinedHistory,
  saveCombinedSession,
} from "@/lib/utils/combined-queue-storage";
import { createQueueWindow } from "@/lib/utils/practice-day";
import { queueSelectionKey } from "@/lib/utils/queue-date-storage";
import PracticePage from "@/routes/practice";
import config from "../../../oosync.codegen.config.json";
import { expectConsole } from "../../helpers/expected-console";
import { getTestSqlite } from "../../lib/db/sqlite-wasm-test-utils";

let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;
let mobile = false;
const userId = "owner";
const TODAY = "2026-11-16";
const [syncVersion, setSyncVersion] = createSignal(1);
const [staged, setStaged] = createSignal(0);

vi.mock("@/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(),
  getDb: () => db,
  getSqliteInstance: async () => raw,
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: userId }),
    userIdInt: () => userId,
    localDb: () => db,
    practiceListStagedChanged: staged,
    incrementPracticeListStagedChanged: () => {
      setStaged((n) => n + 1);
    },
    repertoireListChanged: () => 0,
    incrementRepertoireListChanged: vi.fn(),
    remoteSyncDownCompletionVersion: syncVersion,
    initialSyncComplete: () => true,
    practiceStartupSync: () => "ready",
    forceSyncDown: vi.fn(),
    forceSyncUp: async () => {},
    syncPracticeScope: vi.fn(),
    suppressNextViewRefresh: vi.fn(),
  }),
}));
vi.mock("@/lib/context/CurrentRepertoireContext", () => ({
  useCurrentRepertoire: () => ({ currentRepertoireId: () => "flute" }),
}));
vi.mock("@/lib/context/CurrentTuneSetContext", () => ({
  useCurrentTuneSet: () => ({
    tuneSetListChanged: () => 0,
    incrementTuneSetListChanged: vi.fn(),
  }),
}));
vi.mock("@/lib/context/OnboardingContext", () => ({
  useOnboarding: () => ({ beginOnboardingAtGenreStep: vi.fn() }),
}));
vi.mock("@/lib/hooks/useStarterRepertoire", () => ({
  useStarterRepertoire: () => ({
    isCreatingStarter: () => false,
    starterError: () => null,
    handleStarterChosen: vi.fn(),
  }),
}));
// No remote client: its shared package also loads the router outside Vite.
vi.mock("@/lib/supabase/client", () => ({ supabase: {} }));
vi.mock("@solidjs/router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/practice", search: "" }),
}));
vi.mock("@/components/ai/AIChatDrawer", () => ({ AIChatDrawer: () => null }));
// The barrel would otherwise load the whole Repertoire toolbar and its router.
vi.mock("@/components/repertoire", () => ({
  RepertoireEmptyState: () => null,
}));
vi.mock("@/components/auth/SyncRecoveryDialog", () => ({
  SyncRecoveryDialog: () => null,
}));
vi.mock("@/components/repertoires/RepertoireEditorDialog", () => ({
  RepertoireEditorDialog: () => null,
}));
vi.mock("@/components/tune-sets/TuneSetFilterDialog", () => ({
  TuneSetFilterDialog: () => null,
}));
vi.mock("@/lib/hooks/useIsMobile", () => ({
  createIsMobile: () => () => mobile,
}));
vi.mock("solid-sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
function Grid(props: Parameters<typeof TunesGridScheduled>[0]) {
  return (
    <ul data-testid="grid">
      <For each={props.practiceListData}>{(row) => <li>{row.title}</li>}</For>
    </ul>
  );
}
vi.mock("@/components/grids", () => ({
  TunesGridScheduled: (props: Parameters<typeof TunesGridScheduled>[0]) => (
    <Grid {...props} />
  ),
}));
vi.mock("@/components/grids/TunesGridScheduled", () => ({
  TunesGridScheduled: (props: Parameters<typeof TunesGridScheduled>[0]) => (
    <Grid {...props} />
  ),
}));

beforeEach(async () => {
  vi.stubEnv("TZ", "UTC");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T12:00:00Z`) });
  localStorage.clear();
  mobile = false;
  raw = (await getTestSqlite()).createDatabase();
  for (const file of config.browserSqlite.migrationFiles) {
    for (const statement of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) raw.exec(statement);
    }
  }
  db = drizzle(raw as never);
  await initializeViews(db);
  const stamp = new Date().toISOString();
  raw.run("INSERT INTO user_profile(id,last_modified_at) VALUES('owner',?)", [
    stamp,
  ]);
  raw.run(
    "INSERT INTO repertoire(repertoire_id,user_ref,name,last_modified_at) VALUES ('flute','owner','Flute',?), ('banjo','owner','Banjo',?)",
    [stamp, stamp]
  );
  raw.run(
    "INSERT INTO tune(id,title,last_modified_at) VALUES('a','Butterfly',?), ('b','Cripple Creek',?)",
    [stamp, stamp]
  );
  for (const g of getBuiltInGoals()) {
    raw.run("DELETE FROM goal WHERE id=?", [g.id]);
    db.insert(goal)
      .values({
        id: g.id,
        name: g.name,
        displayName: g.displayName,
        description: g.description,
        defaultConfig: canonicalJson(g.config),
        lastModifiedAt: stamp,
      })
      .run();
  }
  // Distinct tunes: a combined list counts a shared tune only once.
  db.insert(repertoireTune)
    .values(
      [
        { repertoireRef: "flute", tuneRef: "a" },
        { repertoireRef: "banjo", tuneRef: "b" },
      ].map((membership) => ({
        ...membership,
        goal: "recall",
        scheduled: "2026-11-01T12:00:00Z",
        lastModifiedAt: stamp,
      }))
    )
    .run();
  installSyncTriggers(raw);
});
afterEach(() => {
  cleanup();
  raw.close();
  localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Create a queue the same way the Start button does, at the current test time. */
async function start(timeZone = "UTC") {
  return runGoalQueueCommand(
    db,
    {
      userId,
      repertoireId: "flute",
      practiceDate: new Date(),
      timeZone,
      now: new Date(),
    },
    { kind: "load" },
    () => true
  );
}
/** Entry-owned draft (with legacy transient fields) plus an independent Notes record. */
function addWork(queueEntryId: string) {
  const stamp = new Date().toISOString();
  db.insert(tableTransientData)
    .values({
      userId,
      queueEntryId,
      repertoireId: "flute",
      tuneId: "a",
      recallEval: "good",
      notePrivate: "private draft",
      notePublic: "public draft",
      practiced: stamp,
      goal: "recall",
      technique: "fsrs",
      quality: 3,
      stability: 2.5,
      lastModifiedAt: stamp,
    })
    .run();
  db.insert(note)
    .values({
      id: "panel-note",
      userRef: userId,
      tuneRef: "a",
      repertoireRef: "flute",
      noteText: "Notes panel text",
      lastModifiedAt: stamp,
    })
    .run();
}
/** Every row the preview must not touch, including the sync outbox. */
const snapshot = () =>
  [
    "daily_practice_queue",
    "table_transient_data",
    "note",
    "practice_record",
    "repertoire_tune",
    "sync_push_queue",
  ].map((table) => raw.exec(`SELECT * FROM ${table} ORDER BY rowid`));
const queueDates = () =>
  db
    .select()
    .from(dailyPracticeQueue)
    .all()
    .map((row) => row.queueDate);
/** Apply another device's queue as sync does: without creating outbox entries. */
function pull(date: string) {
  const [row] = db.select().from(dailyPracticeQueue).all();
  suppressSyncTriggers(raw);
  db.insert(dailyPracticeQueue)
    .values({
      ...row,
      ...createQueueWindow(date, "UTC", new Date()),
      id: `remote-${date}`,
      generatedAt: new Date().toISOString(),
    })
    .run();
  enableSyncTriggers(raw);
  setSyncVersion((n) => n + 1);
}

function MobileActions() {
  return <>{useMobileControlBar().mobileContent()}</>;
}
const show = () =>
  render(() => (
    <MobileControlBarProvider>
      <MobileActions />
      <PracticePage />
    </MobileControlBarProvider>
  ));
const rows = () => screen.queryByTestId("grid")?.textContent;
const waitForRows = () => waitFor(() => expect(rows()).toBe("Butterfly"));
const openPicker = () =>
  fireEvent.click(screen.getByTestId("practice-queue-picker"));
const closePicker = () =>
  fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
async function chooseDate(date: string) {
  openPicker();
  fireEvent.input(await screen.findByLabelText("Custom Date"), {
    target: { value: date },
  });
  // The picker stays disabled until its previous selection settles.
  const go = screen.getByRole("button", { name: "Go" });
  await waitFor(() => expect(go.matches(":disabled")).toBe(false));
  fireEvent.click(go);
}
async function preview(date: string) {
  await chooseDate(date);
  await screen.findByTestId("practice-no-queue");
  closePicker();
}
const submit = () =>
  screen.getByTestId<HTMLButtonElement>("submit-evaluations-button");
async function addMore() {
  if (mobile)
    fireEvent.keyDown(screen.getByRole("button", { name: "More options" }), {
      key: "Enter",
    });
  return screen.findByRole<HTMLButtonElement>("button", { name: /Add More/ });
}
const preferred = () => readPreferredQueue(db as never, userId, "flute");
const storedSelection = () =>
  localStorage.getItem(queueSelectionKey(userId, "flute"));

it("does not treat a local Start as an arrival when sync finishes during persistence", async () => {
  show();
  await screen.findByTestId("practice-no-queue");
  await preview(TODAY);
  openPicker();
  // SQLite already contains the new row when the IndexedDB save begins.
  vi.mocked(persistDb).mockImplementationOnce(async () => {
    setSyncVersion((n) => n + 1);
  });
  expectConsole(
    "warn",
    "computations created outside a `createRoot` or `render` will never be disposed"
  );
  fireEvent.click(await screen.findByTestId("practice-start-queue"));
  await waitForRows();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Close dialog" }).matches(":disabled")
    ).toBe(false)
  );
  expect(toast.info).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(queueDates()).toEqual([TODAY]);
});

it("keeps a failed Submit with its original queue through preview and promotion", async () => {
  const {
    rows: [entry],
  } = await start();
  addWork(entry.id);
  show();
  await waitForRows();
  const before = snapshot();
  // The legacy draft lacks the scheduling receipt required for Submit.
  fireEvent.click(submit());
  await screen.findByTestId("practice-submit-error");
  await preview("2026-11-20");
  expect(screen.queryByText("Retry Submit")).toBeNull();
  expect(snapshot()).toEqual(before);
  pull("2026-11-20");
  await waitForRows();
  expect(screen.queryByText("Retry Submit")).toBeNull();
  await chooseDate(TODAY);
  await waitForRows();
  closePicker();
  expect(screen.getByText("Retry Submit")).toBeTruthy();
});

it("explains why Refresh is disabled inside the picker for a missing date", async () => {
  await start();
  show();
  await waitForRows();
  await chooseDate("2026-11-20");
  const refresh = screen.getByRole("button", {
    name: "Refresh Queue",
    description: /open a queue to refresh/i,
  });
  expect(refresh.matches(":disabled")).toBe(true);
});

const instruments = [
  { repertoireId: "flute", label: "Flute" },
  { repertoireId: "banjo", label: "Banjo" },
];
async function showCombined() {
  const { window } = await start();
  saveCombinedSession(userId, {
    queues: instruments.map((instrument) => ({
      ...instrument,
      window,
      unstarted: instrument.repertoireId === "banjo",
    })),
    plan: new Map([["a", "flute"]]),
    preferred: "flute",
    limit: 10,
  });
  const view = show();
  await screen.findByText(/^Instruments ·/);
  await waitForRows();
  return view;
}

it("resumes the combined queue after browsing a missing date until a real single queue opens", async () => {
  const view = await showCombined();
  const before = snapshot();
  await preview("2026-11-20");
  view.unmount();
  show();
  await waitForRows();
  expect(screen.queryByText(/^Instruments ·/)).toBeTruthy();
  expect(snapshot()).toEqual(before);
  await preview("2026-11-20");
  pull("2026-11-20");
  await waitForRows();
  expect(combinedHistory(userId, instruments).active).toBeUndefined();
  expect(preferred().destination?.queueDate).toBe("2026-11-20");
});

it("stops watching a missing date when a saved combined queue is reopened", async () => {
  await showCombined();
  const selection = storedSelection();
  await preview("2026-11-20");
  openPicker();
  fireEvent.click(await screen.findByRole("button", { name: /1 tune.*Banjo/ }));
  await screen.findByText(/^Instruments ·/);
  closePicker();
  pull("2026-11-20");
  await waitForRows();
  expect(storedSelection()).toBe(selection);
  expect(toast.info).not.toHaveBeenCalled();
});

it.each(["desktop", "mobile"])(
  "keeps every record unchanged while previewing on %s, through reload, reconnect and a second device",
  async (layout) => {
    mobile = layout === "mobile";
    const {
      rows: [entry],
    } = await start();
    addWork(entry.id);
    let view = show();
    await waitForRows();
    const before = snapshot();
    // The triggers are live, so an unchanged outbox below is meaningful.
    expect(raw.exec("SELECT * FROM sync_push_queue")).not.toEqual([]);
    const destination = preferred().destination;
    const selection = storedSelection();
    expect(destination?.queueDate).toBe(TODAY);

    await preview("2026-11-20");
    expect(screen.getByTestId("practice-no-queue").textContent).toBe(
      "No practice queue for this date. Choose Select Practice Queue to open or start a queue."
    );
    // No rows means no evaluation or note controls that could own a new rating.
    expect(rows()).toBeUndefined();
    expect(submit().disabled).toBe(true);
    fireEvent.click(submit());
    const add = await addMore();
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    if (mobile) fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    openPicker();
    expect(
      (
        await screen.findByRole<HTMLButtonElement>("button", {
          name: "Refresh Queue",
        })
      ).disabled
    ).toBe(true);
    closePicker();
    // Offline, reconnect and a sync completion that brings nothing for this date.
    globalThis.dispatchEvent(new Event("offline"));
    globalThis.dispatchEvent(new Event("online"));
    setSyncVersion((n) => n + 1);
    await screen.findByTestId("practice-no-queue");
    // Add to Review in Repertoire resolves its destination from these two values.
    expect(storedSelection()).toBe(selection);
    expect(preferred().destination).toEqual(destination);
    expect(snapshot()).toEqual(before);

    // Reload returns to the real queue: preview state is not persisted.
    view.unmount();
    view = show();
    await waitForRows();
    expect(screen.queryByTestId("practice-no-queue")).toBeNull();
    // A second device has the synced rows but none of this device's preferences.
    view.unmount();
    localStorage.clear();
    show();
    await waitForRows();
    expect(preferred().destination).toEqual(destination);
    expect(snapshot()).toEqual(before);
    expect(toast.info).not.toHaveBeenCalled();
  }
);

it("keeps the queue chosen after leaving a preview, and opens a synced arrival without writing", async () => {
  await start();
  show();
  await waitForRows();
  const outbox = () => raw.exec("SELECT * FROM sync_push_queue ORDER BY rowid");
  const before = outbox();

  await preview("2026-11-17");
  openPicker();
  fireEvent.click(await screen.findByTestId("queue-latest-option"));
  await waitForRows();
  closePicker();
  const selection = storedSelection();
  pull("2026-11-17");
  await waitFor(() => expect(preferred().selected?.queueDate).toBe(TODAY));
  expect(storedSelection()).toBe(selection);
  expect(toast.info).not.toHaveBeenCalled();

  await preview("2026-11-18");
  pull("2026-11-18");
  await waitForRows();
  expect(toast.info).toHaveBeenCalledExactlyOnceWith(
    "The practice queue for this date is now available."
  );
  expect(preferred().destination?.queueDate).toBe("2026-11-18");
  expect(outbox()).toEqual(before);
});

it("sends Repertoire Add to Review to the real queue after a preview", async () => {
  await start();
  // Not due, so today's queue does not already hold it.
  db.insert(tune)
    .values({ id: "c", title: "Drowsy Maggie", lastModifiedAt: "2026-11-01" })
    .run();
  db.insert(repertoireTune)
    .values({
      repertoireRef: "flute",
      tuneRef: "c",
      goal: "recall",
      scheduled: "2027-06-01T12:00:00Z",
      lastModifiedAt: "2026-11-01",
    })
    .run();
  const view = show();
  await waitForRows();
  await preview("2026-11-20");
  view.unmount();

  const selected = { flatRows: [{ original: { id: "c" } }] };
  const noop = () => {};
  render(() => (
    <MobileControlBarProvider>
      <RepertoireToolbar
        repertoireId="flute"
        table={
          {
            getSelectedRowModel: () => selected,
            resetRowSelection: noop,
          } as never
        }
        selectedRowsCount={1}
        searchQuery=""
        onSearchChange={noop}
        groupTuneSets={false}
        onGroupTuneSetsChange={noop}
        selectedTypes={[]}
        onTypesChange={noop}
        selectedModes={[]}
        onModesChange={noop}
        selectedGenres={[]}
        onGenresChange={noop}
        availableTypes={[]}
        availableModes={[]}
        availableGenres={[]}
        filterAnyTuneSet={false}
        onAnyTuneSetFilterChange={noop}
        selectedTuneSetIds={[]}
        onTuneSetFilterChange={noop}
      />
    </MobileControlBarProvider>
  ));
  const button = screen.getByTestId("add-to-review-button");
  expect(button.textContent).toContain(`Add to Review · ${TODAY} (UTC)`);
  fireEvent.click(button);
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect(
    db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .map((row) => [row.tuneRef, row.queueDate])
  ).toEqual([
    ["a", TODAY],
    ["c", TODAY],
  ]);
});

it.each([
  ["one repertoire", TODAY, []],
  ["two repertoires", TODAY, ["Banjo"]],
  ["one repertoire after midnight", "2026-11-17", []],
])(
  "starts only the device's day from its preview without reporting a synced arrival (%s)",
  async (_, previewed, extra) => {
    vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
    const {
      rows: [entry],
    } = await start();
    addWork(entry.id);
    vi.setSystemTime(new Date(`${TODAY}T23:59:00Z`));
    show();
    await waitForRows();
    const work = () => [
      raw.exec("SELECT * FROM table_transient_data"),
      raw.exec("SELECT * FROM note"),
      db
        .select()
        .from(dailyPracticeQueue)
        .where(eq(dailyPracticeQueue.id, entry.id))
        .all(),
    ];
    const before = work();

    await preview(previewed);
    if (previewed !== TODAY) {
      vi.setSystemTime(new Date(`${previewed}T00:01:00Z`));
      document.dispatchEvent(new Event("visibilitychange"));
    }
    // Neither previewing nor crossing midnight creates the queue.
    expect(queueDates()).toEqual(["2026-11-15"]);
    openPicker();
    for (const name of extra)
      fireEvent.click(await screen.findByRole("checkbox", { name }));
    // Existing development warning on every Start: the banner's conditional
    // window props are read from the click handler.
    expectConsole(
      "warn",
      "computations created outside a `createRoot` or `render` will never be disposed"
    );
    fireEvent.click(await screen.findByTestId("practice-start-queue"));
    await waitFor(() =>
      expect(queueDates()).toEqual([
        "2026-11-15",
        ...[...extra, "Flute"].map(() => previewed),
      ])
    );
    await waitFor(() =>
      expect(preferred().selected?.queueDate).toBe(previewed)
    );
    expect(toast.info).not.toHaveBeenCalled();
    expect(work()).toEqual(before);
  }
);

it("treats a saved ahead-dated queue after travel as a real queue, and leaves legacy future rows alone", async () => {
  // Created while it was already tomorrow in Sydney; the device then travels west.
  vi.setSystemTime(new Date(`${TODAY}T14:00:00Z`));
  const {
    rows: [ahead],
  } = await start("Australia/Sydney");
  addWork(ahead.id);
  // Shape left by the old picker plus later real work: submitted, completed and drafted.
  raw.run(
    "UPDATE daily_practice_queue SET completed_at=?, displayed_practice_record_id='submitted-event' WHERE id=?",
    [new Date().toISOString(), ahead.id]
  );
  vi.stubEnv("TZ", "America/Los_Angeles");
  const before = snapshot();
  show();
  await waitFor(() =>
    expect(preferred().destination?.queueDate).toBe(ahead.queueDate)
  );
  expect(ahead.queueDate).toBe("2026-11-17");
  expect(screen.queryByTestId("practice-no-queue")).toBeNull();

  await preview("2026-11-20");
  openPicker();
  fireEvent.click(await screen.findByTestId("queue-latest-option"));
  await waitFor(() =>
    expect(screen.queryByTestId("practice-no-queue")).toBeNull()
  );
  // Picking the saved date is a real selection, not a preview.
  closePicker();
  await preview("2026-11-20");
  await chooseDate("2026-11-17");
  await waitFor(() =>
    expect(screen.queryByTestId("practice-no-queue")).toBeNull()
  );
  expect(preferred().destination?.queueDate).toBe("2026-11-17");
  expect(snapshot()).toEqual(before);
});
