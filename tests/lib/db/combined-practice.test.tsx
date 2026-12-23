/** Exercise combined allocation and switching through the desktop and stacked grids and local SQLite. */
import { readFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { drizzle } from "drizzle-orm/sql-js";
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import { createResource, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeViews } from "@/lib/db/init-views";
import {
  dailyPracticeQueue,
  goal,
  practiceRecord,
  repertoireTune,
  tableTransientData,
  tune,
} from "@/lib/db/schema";
import type { RepertoireWithSummary } from "@/lib/db/types";
import { getBuiltInGoals } from "@/lib/goals/builtins";
import {
  buildCombinedQueue,
  practiceInstruments,
} from "@/lib/goals/combined-queue";
import { canonicalJson } from "@/lib/goals/config";
import { setPracticePin } from "@/lib/goals/practice-pins";
import config from "../../../oosync.codegen.config.json";
import { TestPracticeWorkspace } from "../../helpers/practice-workspace";
import { getTestSqlite } from "./sqlite-wasm-test-utils";

const owner = "player",
  stamp = "2026-11-16T12:00:00Z";
const instruments = practiceInstruments(
  ["Irish Flute", "Irish Tenor Banjo", "Harmonica"].map(
    (instrumentName, i) =>
      ({
        instrumentName,
        repertoireId: ["f", "b", "h"][i],
      }) as RepertoireWithSummary
  )
);
let raw: SqliteRawDatabase;
let db: ReturnType<typeof drizzle>;
const [revision, setRevision] = createSignal(0);
const refresh = () => setRevision((v) => v + 1);
vi.mock("@/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(),
  getSqliteInstance: async () => raw,
}));
vi.mock("@/lib/hooks/useIsMobile", () => ({
  createIsMobile: () => () => true,
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    userIdInt: () => owner,
    localDb: () => db,
    practiceListStagedChanged: revision,
    incrementPracticeListStagedChanged: refresh,
    repertoireListChanged: revision,
    incrementRepertoireListChanged: refresh,
    remoteSyncDownCompletionVersion: () => 0,
    syncPracticeScope: vi.fn(),
    suppressNextViewRefresh: vi.fn(),
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({
    currentTuneId: () => null,
    setCurrentTuneId: vi.fn(),
  }),
}));
vi.mock("@/components/layout/SidebarResizeContext", () => ({
  useSidebarResize: () => ({ handlers: () => null }),
}));
vi.mock("@/components/rhythm/RhythmDialog", () => ({
  RhythmDialog: () => null,
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ openUserSettings: vi.fn() }),
}));
vi.mock("solid-sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
beforeEach(async () => {
  localStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  raw = (await getTestSqlite()).createDatabase();
  for (const file of config.browserSqlite.migrationFiles) {
    for (const sql of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (sql.trim()) raw.exec(sql);
    }
  }
  db = drizzle(raw as never);
  await initializeViews(db);
  raw.run("INSERT INTO user_profile(id,last_modified_at) VALUES (?,?)", [
    owner,
    stamp,
  ]);
  for (const r of instruments)
    raw.run(
      "INSERT INTO repertoire(repertoire_id,user_ref,last_modified_at) VALUES(?,?,?)",
      [r.repertoireId, owner, stamp]
    );
  for (const g of getBuiltInGoals()) {
    db.insert(goal)
      .values({
        id: g.id,
        name: g.name,
        displayName: g.displayName,
        description: g.description,
        defaultConfig: canonicalJson(g.config),
        lastModifiedAt: stamp,
      })
      .onConflictDoNothing()
      .run();
  }
});
afterEach(() => {
  cleanup();
  raw.close();
  localStorage.clear();
  vi.restoreAllMocks();
});
function add(id: string, repertoires: string[], scheduled = stamp) {
  db.insert(tune).values({ id, title: id, lastModifiedAt: stamp }).run();
  for (const repertoireRef of repertoires) {
    db.insert(repertoireTune)
      .values({
        repertoireRef,
        tuneRef: id,
        goal: "recall",
        scheduled,
        lastModifiedAt: stamp,
      })
      .run();
  }
}
const queueOptions = (limit: number, preferred = "f") => ({
  userId: owner,
  instruments,
  date: new Date(stamp),
  zone: "UTC",
  current: () => true,
  limit,
  preferred,
});
const start = (limit: number, preferred = "f") =>
  buildCombinedQueue(db, queueOptions(limit, preferred));
const entries = () => db.select().from(dailyPracticeQueue).all();
async function display() {
  const session = await start(1, "b");
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={session}
        userId={owner}
        queueReady={ready}
        paused={false}
        onTuneSelect={vi.fn()}
      />
    );
  });
  await waitFor(() =>
    expect(
      screen.getByTestId("practice-instrument-select").hasAttribute("disabled")
    ).toBe(false)
  );
}
it("gives the small repertoire a turn, counts overlaps once and reopens without extra entries", async () => {
  expect(instruments.map((i) => i.label)).toEqual([
    "Irish Flute",
    "Irish Tenor Banjo",
    "Harmonica",
  ]);
  for (let i = 0; i < 14; i++) add(`shared${i}`, ["f", "b"]);
  add("onlyHarp", ["h"]);
  const session = await start(10, "b");
  expect(session.plan.size).toBe(10);
  expect(session.plan.get("shared0")).toBe("b");
  expect(session.plan.get("onlyHarp")).toBe("h");
  expect(entries()).toHaveLength(10);
  expect(new Set(entries().map((e) => e.tuneRef)).size).toBe(10);
  const stored = entries();
  expect((await start(3)).plan.size).toBe(3);
  expect(entries()).toEqual(stored);
});
it("includes a future pin before allocating the remaining due tunes", async () => {
  add("later", ["f"], "2028-01-01T12:00:00Z");
  add("due", ["b"]);
  setPracticePin(owner, "f", "later", true);
  expect([...(await start(1, "b")).plan]).toEqual([["later", "f"]]);
});
it("switches and changes goals without creating a secondary entry, then counts a secondary submission once", async () => {
  add("Bells", ["b", "f"]);
  await display();
  expect(entries().map((r) => r.repertoireRef)).toEqual(["b"]);
  fireEvent.change(screen.getByTestId("practice-instrument-select"), {
    target: { value: "f" },
  });
  expect(screen.getByTestId("practice-instrument-select")).toHaveProperty(
    "value",
    "f"
  );
  expect(screen.queryByText(/Choose a Recall rating/)).toBeNull();
  expect(entries()).toHaveLength(1);
  fireEvent.keyDown(await screen.findByText("Recall"), { key: "Enter" });
  fireEvent.keyDown(await screen.findByTestId("goal-option-fluency"), {
    key: "Enter",
  });
  await screen.findByText("Fluency");
  await waitFor(() =>
    expect(
      screen.getByTestId("recall-eval-Bells").hasAttribute("disabled")
    ).toBe(false)
  );
  expect(entries()).toHaveLength(1);
  fireEvent.keyDown(screen.getByTestId("recall-eval-Bells"), { key: "Enter" });
  fireEvent.keyDown(await screen.findByTestId("recall-eval-option-fluent"), {
    key: "Enter",
  });
  await waitFor(() =>
    expect(screen.getByTestId("submit-evaluations-button").textContent).toBe(
      "Submit1"
    )
  );
  expect(entries()).toHaveLength(2);
  expect(db.select().from(tableTransientData).all()).toMatchObject([
    { repertoireId: "f", evaluationId: "fluent" },
  ]);
  fireEvent.click(screen.getByTestId("submit-evaluations-button"));
  await screen.findByText("1 of 1 tunes practiced · 1 evaluation submitted");
  expect(
    entries().find((e) => e.repertoireRef === "b")?.completedAt
  ).toBeNull();
  expect(
    db
      .select()
      .from(practiceRecord)
      .all()
      .map((e) => e.repertoireRef)
  ).toEqual(["f"]);
});

it("keeps desktop dropdown focus and sort positions stable when switching instruments", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1100, 600)
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1100);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1100);
  localStorage.setItem(
    "table-state:player:scheduled:f",
    JSON.stringify({ viewMode: "grid", sorting: [{ id: "goal", desc: false }] })
  );
  add("Bells", ["b", "f"]);
  add("Kesh", ["b", "f"]);
  raw.run(
    "UPDATE repertoire_tune SET goal='fluency' WHERE repertoire_ref='f' AND tune_ref='Kesh'"
  );
  const session = await start(2, "b");
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={session}
        userId={owner}
        queueReady={ready}
        paused={false}
        onTuneSelect={vi.fn()}
      />
    );
  });
  const triggers = () => screen.getAllByTestId("practice-instrument-menu");
  await waitFor(() => expect(triggers()).toHaveLength(2));
  const before = triggers();
  const kesh = screen.getByRole("button", {
    name: /Instrument for Kesh · Irish Tenor Banjo/,
  });
  kesh.focus();
  fireEvent.keyDown(kesh, { key: "Enter" });
  const flute = await screen.findByRole("menuitemradio", {
    name: /Irish Flute.*Not scheduled/,
  });
  fireEvent.keyDown(flute, { key: "Enter" });
  expect(kesh.getAttribute("aria-label")).toContain(
    "Instrument for Kesh · Irish Flute"
  );
  expect(triggers()[0]).toBe(before[0]);
  expect(triggers()[1]).toBe(before[1]);
  await waitFor(() => expect(document.activeElement).toBe(kesh));
  expect(entries()).toHaveLength(2);
});
it("adds distinct tunes across repertoires while retaining the original list", async () => {
  for (const id of ["One", "Two", "Three", "Four"]) add(id, ["f", "b"]);
  const initial = await start(2);
  const more = await buildCombinedQueue(db, {
    ...queueOptions(4),
    instruments: initial.queues,
    operation: "more",
    keep: initial.plan,
  });
  expect([...more.plan].slice(0, 2)).toEqual([...initial.plan]);
  expect(more.plan.size).toBe(4);
  expect(entries()).toHaveLength(4);
});
it("puts due work ahead of future top-ups even when the preferred repertoire has no due tunes", async () => {
  add("Flute later", ["f"], "2028-01-01T12:00:00Z");
  add("Banjo today", ["b"]);
  expect([...(await start(1)).plan]).toEqual([["Banjo today", "b"]]);
});

it("keeps every pending rating visible above the limit, without counting a note as a rating", async () => {
  for (const id of ["One", "Two", "Three"]) add(id, ["f"]);
  await start(3);
  db.insert(tableTransientData)
    .values(
      entries().map((e) => ({
        userId: owner,
        queueEntryId: e.id,
        repertoireId: e.repertoireRef,
        tuneId: e.tuneRef,
        notePrivate: "My note",
        recallEval: e.tuneRef === "Three" ? null : "good",
      }))
    )
    .run();
  expect([...(await start(1)).plan.keys()].sort()).toEqual(["One", "Two"]);
  expect(db.select().from(tableTransientData).all()).toHaveLength(3);
});

it("confirms new membership and waits until rating to insert an extra entry", async () => {
  add("Bells", ["b"]);
  await display();
  fireEvent.change(screen.getByTestId("practice-instrument-select"), {
    target: { value: "h" },
  });
  expect(await screen.findByText("Add and Practice")).toBeDefined();
  expect(db.select().from(repertoireTune).all()).toHaveLength(1);
  fireEvent.click(screen.getByText("Add and Practice"));
  await waitFor(() =>
    expect(screen.getByTestId("practice-instrument-select")).toHaveProperty(
      "value",
      "h"
    )
  );
  expect(db.select().from(repertoireTune).all()).toHaveLength(2);
  expect(entries()).toHaveLength(1);
  fireEvent.keyDown(screen.getByTestId("recall-eval-Bells"), { key: "Enter" });
  fireEvent.keyDown(await screen.findByTestId("recall-eval-option-good"), {
    key: "Enter",
  });
  await waitFor(() =>
    expect(screen.getByTestId("submit-evaluations-button").textContent).toBe(
      "Submit1"
    )
  );
  expect(entries()).toHaveLength(2);
  expect(db.select().from(tableTransientData).all()).toMatchObject([
    { repertoireId: "h", evaluationId: "good" },
  ]);
});
