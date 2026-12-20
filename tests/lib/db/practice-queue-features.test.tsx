/** Exercise queue editing and combined practice against the real SQLite views, keys and outbox. */
import { readFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { createResource, createSignal, For } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TunesGridScheduled } from "@/components/grids/TunesGridScheduled";
import { persistDb } from "@/lib/db/client-sqlite";
import { initializeViews } from "@/lib/db/init-views";
import { installSyncTriggers } from "@/lib/db/install-triggers";
import {
  dailyPracticeQueue,
  goal,
  practiceRecord,
  repertoireTune,
  tableTransientData,
} from "@/lib/db/schema";
import { getBuiltInGoals } from "@/lib/goals/builtins";
import { canonicalJson } from "@/lib/goals/config";
import { setPracticePin } from "@/lib/goals/practice-pins";
import type { GoalQueueAction } from "@/lib/goals/queue";
import {
  retryGoalQueueSave,
  runGoalQueueCommand,
} from "@/lib/goals/queue-commands";
import { reviewEntryRemoval } from "@/lib/goals/queue-deletion";
import { readQueueWindows } from "@/lib/services/practice-queue";
import { createQueueWindow, type QueueWindow } from "@/lib/utils/practice-day";
import config from "../../../oosync.codegen.config.json";
import { TestPracticeWorkspace } from "../../helpers/practice-workspace";
import { getTestSqlite } from "./sqlite-wasm-test-utils";

let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;
const userId = "owner",
  stamp = "2026-11-16T12:00:00Z";
const [version, increment] = createSignal(0);
vi.mock("@/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(),
  getSqliteInstance: async () => raw,
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    localDb: () => db,
    userIdInt: () => userId,
    practiceListStagedChanged: version,
    incrementPracticeListStagedChanged: () => {
      increment((n) => n + 1);
    },
    repertoireListChanged: version,
    incrementRepertoireListChanged: () => increment((n) => n + 1),
    remoteSyncDownCompletionVersion: () => 0,
    syncPracticeScope: vi.fn(),
    suppressNextViewRefresh: vi.fn(),
  }),
}));
vi.mock("@/lib/hooks/useIsMobile", () => ({
  createIsMobile: () => () => false,
}));
vi.mock("solid-sonner", () => ({ toast: { success: vi.fn() } }));
// Supply only the table shell. Use the actual instrument controls, queue controllers and Submit button.
vi.mock("@/components/grids/TunesGridScheduled", () => ({
  TunesGridScheduled: (props: Parameters<typeof TunesGridScheduled>[0]) => (
    <For each={props.practiceListData}>
      {(row) => (
        <div>
          {row.title}
          {props.renderInstruments?.(row.id)}
          <button
            type="button"
            onClick={() => props.onRecallEvalChange?.(row.id, "good")}
          >
            Rate {row.repertoire_id}
          </button>
        </div>
      )}
    </For>
  ),
}));
const run = (
  action: GoalQueueAction,
  window?: QueueWindow,
  repertoireId = "flute"
) =>
  runGoalQueueCommand(
    db,
    {
      userId,
      repertoireId,
      practiceDate: new Date(stamp),
      timeZone: "UTC",
      now: new Date(stamp),
      window,
    },
    action,
    () => true
  );
const remove = (window: QueueWindow, ids: string[]) =>
  reviewEntryRemoval(db, userId, "flute", window, ids);
beforeEach(async () => {
  localStorage.clear();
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
  raw.run("INSERT INTO user_profile(id,last_modified_at) VALUES('owner',?)", [
    stamp,
  ]);
  raw.run(
    "INSERT INTO repertoire(repertoire_id,user_ref,last_modified_at) VALUES ('flute','owner',?), ('banjo','owner',?)",
    [stamp, stamp]
  );
  raw.run(
    "INSERT INTO tune(id,title,last_modified_at) VALUES('a','Butterfly',?),('b','Kesh',?)",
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
  db.insert(repertoireTune)
    .values(
      ["flute", "banjo"].map((repertoireRef) => ({
        repertoireRef,
        tuneRef: "a",
        goal: "recall",
        scheduled: stamp,
        lastModifiedAt: stamp,
      }))
    )
    .run();
  installSyncTriggers(raw);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  raw.close();
  vi.mocked(persistDb).mockReset();
  localStorage.clear();
});

it("removes a selected draft from only the older same-date queue and keeps text on re-entry", async () => {
  const {
    window,
    rows: [first],
  } = await run({ kind: "load" });
  const sibling = createQueueWindow(
    window.queueDate,
    "Europe/Paris",
    new Date("2026-11-16T14:00:00Z")
  );
  db.insert(dailyPracticeQueue)
    .values({
      ...first,
      ...sibling,
      id: "sibling",
      generatedAt: sibling.createdAt,
    })
    .run();
  db.insert(tableTransientData)
    .values(
      [first.id, "sibling"].map((queueEntryId) => ({
        userId,
        queueEntryId,
        repertoireId: "flute",
        tuneId: "a",
        recallEval: "good",
        purpose: "keep",
        notePrivate: "text",
      }))
    )
    .run();
  const review = remove(window, [first.id]);
  expect(review.ratings).toEqual([first.id]);
  await run(review.action, window);
  expect(db.select().from(tableTransientData).all()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        queueEntryId: first.id,
        recallEval: null,
        notePrivate: "text",
        purpose: "keep",
      }),
      expect.objectContaining({ queueEntryId: "sibling", recallEval: "good" }),
    ])
  );
  expect(readQueueWindows(db, userId, "flute").map((w) => w.rowCount)).toEqual([
    1, 0,
  ]);
  expect(() => remove(window, ["sibling"])).toThrow("changed");
  expect(
    raw.exec("SELECT count(*) FROM sync_push_queue")[0].values[0][0]
  ).toBeGreaterThan(0);
});

it("marks only unrated removals as skipped and increments each entry's own version once", async () => {
  const {
    window,
    rows: [first],
  } = await run({ kind: "load" });
  db.insert(dailyPracticeQueue)
    .values({
      ...first,
      id: "recorded",
      tuneRef: "b",
      outcome: "pass",
      completedAt: stamp,
      orderIndex: first.orderIndex + 1,
      syncVersion: 7,
    })
    .run();
  const review = remove(window, [first.id, "recorded"]);
  await run(review.action, window);
  const rows = db
    .select({
      id: dailyPracticeQueue.id,
      active: dailyPracticeQueue.active,
      outcome: dailyPracticeQueue.outcome,
      syncVersion: dailyPracticeQueue.syncVersion,
    })
    .from(dailyPracticeQueue)
    .orderBy(dailyPracticeQueue.orderIndex)
    .all();
  expect(rows).toEqual([
    {
      id: first.id,
      active: 0,
      outcome: "skip",
      syncVersion: first.syncVersion + 1,
    },
    { id: "recorded", active: 0, outcome: "pass", syncVersion: 8 },
  ]);
});

it("rejects removal when a rating arrives after review", async () => {
  const {
    window,
    rows: [entry],
  } = await run({ kind: "load" });
  const review = remove(window, [entry.id]);
  db.insert(tableTransientData)
    .values({
      userId,
      queueEntryId: entry.id,
      repertoireId: "flute",
      tuneId: "a",
      recallEval: "hard",
    })
    .run();
  await expect(run(review.action, window)).rejects.toThrow("changed");
  expect(db.select().from(dailyPracticeQueue).get()?.active).toBe(1);
});

it("retries only persistence and keeps an empty queue through reload and Add More", async () => {
  const {
    window,
    rows: [entry],
  } = await run({ kind: "load" });
  vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk"));
  await expect(run(remove(window, [entry.id]).action, window)).rejects.toThrow(
    "saving"
  );
  await retryGoalQueueSave(db, userId, () => true);
  expect((await run({ kind: "load" })).rows).toHaveLength(0);
  expect((await run({ kind: "add-more", count: 1 }, window)).rows).toHaveLength(
    0
  );
  const restored = await run({ kind: "manual", tuneIds: ["a"] }, window);
  expect(restored.rows[0].id).toBe(entry.id);
});

it("reserves future pins per repertoire before the normal daily budget", async () => {
  db.insert(repertoireTune)
    .values(
      ["flute", "banjo"].map((repertoireRef) => ({
        repertoireRef,
        tuneRef: "b",
        scheduled: "2028-12-01T00:00:00Z",
        goal: "recall",
        lastModifiedAt: stamp,
      }))
    )
    .run();
  const recall = getBuiltInGoals().find((g) => g.name === "recall")!;
  raw.run(
    "INSERT INTO goal_user_settings(user_id,goal_id,overrides,last_modified_at) VALUES ('owner',?,?,?)",
    [recall.id, canonicalJson({ daily: { minimum: 0, maximum: 1 } }), stamp]
  );
  setPracticePin(userId, "flute", "b", true);
  expect((await run({ kind: "load" })).rows.map((r) => r.tuneRef)).toEqual([
    "b",
  ]);
  expect(
    (await run({ kind: "load" }, undefined, "banjo")).rows.map((r) => r.tuneRef)
  ).toEqual(["a"]);
});

it("submits two ratings for a single visible tune and restores one removed completion without another event", async () => {
  const flute = await run({ kind: "load" });
  const banjo = await run({ kind: "load" }, undefined, "banjo");
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        userId={userId}
        session={{
          queues: [
            {
              repertoireId: "flute",
              initials: "Fl",
              label: "Flute",
              window: flute.window,
            },
            {
              repertoireId: "banjo",
              initials: "Ba",
              label: "Banjo",
              window: banjo.window,
            },
          ],
        }}
        queueReady={ready}
        paused={false}
        onTuneSelect={() => {}}
      />
    );
  });
  fireEvent.click(await screen.findByText("Rate flute"));
  await waitFor(() =>
    expect(instrumentMenu().getAttribute("aria-label")).toContain(
      "Flute · Good · Pending"
    )
  );
  await chooseBanjo();
  fireEvent.click(await screen.findByText("Rate banjo"));
  await waitFor(() => {
    const submit = screen.getByTestId("submit-evaluations-button");
    expect(submit.textContent).toBe("Submit2");
    expect(submit.hasAttribute("disabled")).toBe(false);
  });
  fireEvent.click(screen.getByTestId("submit-evaluations-button"));
  await waitFor(() =>
    expect(instrumentMenu().getAttribute("aria-label")).toContain(
      "Banjo · Good · Submitted"
    )
  );
  await openInstrumentMenu();
  expect(
    await screen.findByRole("menuitemradio", {
      name: /Flute.*Good · Submitted/,
    })
  ).toBeDefined();
  const events = db.select().from(practiceRecord).all();
  expect(events.map((e) => e.repertoireRef).sort()).toEqual(["banjo", "flute"]);
  const schedule = db.select().from(repertoireTune).all();
  await run(remove(flute.window, [flute.rows[0].id]).action, flute.window);
  const restored = await run({ kind: "manual", tuneIds: ["a"] }, flute.window);
  expect(restored.rows[0].displayedPracticeRecordId).toEqual(
    events.find((e) => e.repertoireRef === "flute")?.id
  );
  expect(db.select().from(practiceRecord).all()).toEqual(events);
  expect(db.select().from(repertoireTune).all()).toEqual(schedule);
});

async function openWithEmptyBanjo() {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const flute = await run({ kind: "load" });
  const banjo = await run({ kind: "load" }, undefined, "banjo");
  const { action } = reviewEntryRemoval(db, userId, "banjo", banjo.window, [
    banjo.rows[0].id,
  ]);
  await run(action, banjo.window, "banjo");
  return { flute, banjo };
}
function showQueues({
  flute,
  banjo,
}: Awaited<ReturnType<typeof openWithEmptyBanjo>>) {
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        userId={userId}
        session={{
          queues: [
            {
              repertoireId: "flute",
              initials: "Fl",
              label: "Flute",
              window: flute.window,
            },
            {
              repertoireId: "banjo",
              initials: "Ba",
              label: "Banjo",
              window: banjo.window,
            },
          ],
        }}
        queueReady={ready}
        paused={false}
        onTuneSelect={() => {}}
      />
    );
  });
}
const instrumentMenu = () => screen.getByTestId("practice-instrument-menu");
async function openInstrumentMenu() {
  await waitFor(() =>
    expect(instrumentMenu().hasAttribute("disabled")).toBe(false)
  );
  fireEvent.keyDown(instrumentMenu(), { key: "Enter" });
}
async function chooseBanjo() {
  await openInstrumentMenu();
  fireEvent.keyDown(await screen.findByTestId("instrument-banjo"), {
    key: "Enter",
  });
}

it("adds an unqueued member only on rating and stages the rating for banjo", async () => {
  showQueues(await openWithEmptyBanjo());
  await chooseBanjo();
  const rate = await screen.findByText("Rate banjo");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .filter((r) => r.active)
  ).toHaveLength(1);
  fireEvent.click(rate);
  await waitFor(() =>
    expect(screen.getByTestId("submit-evaluations-button").textContent).toBe(
      "Submit1"
    )
  );
  expect(
    db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .filter((r) => r.active)
      .map((r) => r.repertoireRef)
      .sort()
  ).toEqual(["banjo", "flute"]);
  expect(db.select().from(tableTransientData).all()).toMatchObject([
    { repertoireId: "banjo", tuneId: "a", evaluationId: "good" },
  ]);
  expect(db.select().from(practiceRecord).all()).toHaveLength(0);
});

it("requires confirmation to add a missing repertoire member and leaves its new rating unset", async () => {
  const queues = await openWithEmptyBanjo();
  raw.run("DELETE FROM repertoire_tune WHERE repertoire_ref='banjo'");
  showQueues(queues);
  await chooseBanjo();
  const dialog = await screen.findByRole("dialog", {
    name: /Butterfly · Banjo/,
  });
  fireEvent.click(within(dialog).getByText("Cancel"));
  expect(db.select().from(repertoireTune).all()).toHaveLength(1);
  await chooseBanjo();
  fireEvent.click(await screen.findByText("Add and Practice"));
  await screen.findByText("Rate banjo");
  expect(db.select().from(repertoireTune).all()).toHaveLength(2);
  expect(
    db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .filter((r) => r.active)
  ).toHaveLength(1);
  expect(db.select().from(tableTransientData).all()).toHaveLength(0);
});
