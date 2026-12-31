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
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { persistDb } from "@/lib/db/client-sqlite";
import { initializeViews } from "@/lib/db/init-views";
import { getPracticeList } from "@/lib/db/queries/practice";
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
import {
  retryGoalQueueSave,
  runGoalQueueCommand,
} from "@/lib/goals/queue-commands";
import * as layout from "@/lib/hooks/useIsMobile";
import {
  combinedHistory,
  saveCombinedSession,
} from "@/lib/utils/combined-queue-storage";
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

it("appends combined Add More picks in their ranked order in the individual queue", async () => {
  add("Kept", ["f"]);
  const session = await start(1);
  add("A future", ["f"], "2026-12-01T12:00:00Z");
  add("B overdue", ["f"]);
  add("C today", ["f"], thursday);
  const { plan } = await addMore(session, 4);
  expect([...plan.keys()]).toEqual([
    "Kept",
    "C today",
    "B overdue",
    "A future",
  ]);
  expect(
    entries()
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((row) => row.tuneRef)
  ).toEqual([...plan.keys()]);
  const reopened = await getPracticeList(
    db,
    owner,
    "f",
    7,
    session.queues[0].window.windowStartUtc
  );
  expect(reopened.map((row) => row.id)).toEqual([...plan.keys()]);
  expect(
    entries().find((row) => row.tuneRef === "A future")?.selectionReason
  ).toBe("future_topup");
});

it("keeps only the instruments written before a combined Add More save failed", async () => {
  add("Kept", ["b"]);
  const session = await start(1);
  add("Flute", ["f"], thursday);
  add("Banjo", ["b"], thursday);
  add("Harp", ["h"], thursday);
  const partial = vi.fn();
  vi.mocked(persistDb)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("disk full"));
  await expect(
    buildCombinedQueue(db, {
      ...queueOptions(4),
      date: new Date(thursday),
      instruments: session.queues,
      operation: "more",
      keep: session.plan,
      onMoreSaveFailure: partial,
    })
  ).rejects.toThrow(/saving it failed/);
  await retryGoalQueueSave(db, owner, () => true);
  expect(partial).toHaveBeenCalledWith(
    expect.objectContaining({
      plan: new Map([
        ["Kept", "b"],
        ["Flute", "f"],
        ["Banjo", "b"],
      ]),
    })
  );
  expect(
    entries()
      .map((row) => row.tuneRef)
      .sort()
  ).toEqual(["Banjo", "Flute", "Kept"]);
});

it("restores the combined Add More list on desktop after a save-only retry across midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  vi.setSystemTime(new Date(2026, 10, 19, 12));
  vi.spyOn(layout, "createIsMobile").mockReturnValue(() => false);
  add("Kept", ["b"]);
  const session = await start(1, "b");
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={session}
        userId={owner}
        queueReady={ready}
        paused={false}
        onSave={(snapshot) => saveCombinedSession(owner, snapshot)}
        onTuneSelect={vi.fn()}
      />
    );
  });
  const button = await screen.findByRole("button", { name: "Add More" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
  }
  add("Thursday", ["f"], new Date().toISOString());
  add("Friday", ["b"], new Date(2026, 10, 20, 12).toISOString());
  vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk full"));
  fireEvent.click(button);
  const count = await screen.findByRole("spinbutton", { name: "Count" });
  fireEvent.input(count, { target: { value: "1" } });
  fireEvent.submit(count.closest("form")!);
  const retry = await screen.findByRole("button", { name: "Retry Saving" });
  const before = entries();
  expect(before.map((row) => row.tuneRef).sort()).toEqual(["Kept", "Thursday"]);
  vi.setSystemTime(new Date(2026, 10, 20, 12));
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByText("Retry Saving")).toBeNull());
  expect(entries()).toEqual(before);
  await waitFor(() =>
    expect([
      ...combinedHistory(owner, instruments).entries[0].session.plan,
    ]).toEqual([
      ["Kept", "b"],
      ["Thursday", "f"],
    ])
  );
  await screen.findByText("0 of 2 tunes practiced · 0 evaluations submitted");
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

// Add More on Thursday to combined lists whose saved queues are from Monday.
const thursday = "2026-11-19T12:00:00Z";
function addMore(session: Awaited<ReturnType<typeof start>>, limit: number) {
  return buildCombinedQueue(db, {
    ...queueOptions(limit),
    date: new Date(thursday),
    instruments: session.queues,
    operation: "more",
    keep: session.plan,
  });
}
function practice(id: string, repertoireRef: string, practiced = thursday) {
  db.insert(practiceRecord)
    .values({
      id: `${repertoireRef}-${id}`,
      repertoireRef,
      tuneRef: id,
      practiced,
      due: "2026-12-01T12:00:00Z",
      lastModifiedAt: practiced,
    })
    .run();
}
it.each([
  {
    source: "individual Add More",
    action: { kind: "add-more", count: 1 },
    pinned: false,
  },
  { source: "a pin on Refresh", action: { kind: "refresh" }, pinned: true },
] as const)(
  "does not mistake $source for Add to Review after practice on another instrument",
  async ({ action, pinned }) => {
    add("Kept", ["f"]);
    const session = await start(1);
    add("Shared", ["b", "f"], "2026-12-01T12:00:00Z");
    practice("Shared", "f");
    setPracticePin(owner, "b", "Shared", pinned);
    const now = new Date("2026-11-19T13:00:00Z");
    await runGoalQueueCommand(
      db,
      {
        userId: owner,
        repertoireId: "b",
        practiceDate: now,
        now,
        timeZone: "UTC",
        window: session.queues[1].window,
      },
      action,
      () => true
    );
    expect(
      entries().find((row) => row.tuneRef === "Shared")?.repertoireRef
    ).toBe("b");
    add("Other", ["b"], thursday);
    expect([...(await addMore(session, 5)).plan.keys()]).toEqual([
      "Kept",
      "Other",
    ]);
  }
);

it("ranks combined Add More for today and saves to each retained queue", async () => {
  add("Kept", ["f"]);
  const session = await start(1);
  const before = entries();
  add("Flute future", ["f"], "2026-11-25T12:00:00Z");
  add("Banjo today", ["b"], thursday);
  add("Flute today", ["f"], thursday);
  const more = await addMore(session, 3);
  expect([...more.plan]).toEqual([
    ["Kept", "f"],
    ["Flute today", "f"],
    ["Banjo today", "b"],
  ]);
  expect(entries().find((e) => e.tuneRef === "Kept")).toEqual(before[0]);
  expect(new Set(entries().map((e) => e.queueDate))).toEqual(
    new Set(["2026-11-16"])
  );
});
it("skips a pinned tune in combined Add More when another instrument played it today", async () => {
  add("Kept", ["f"]);
  const session = await start(1);
  add("Shared", ["f", "b"], thursday);
  add("Pinned", ["b"], "2028-01-01T12:00:00Z");
  add("Due", ["b"], thursday);
  practice("Shared", "f");
  setPracticePin(owner, "b", "Shared", true);
  setPracticePin(owner, "b", "Pinned", true);
  expect([...(await addMore(session, 9)).plan.keys()]).toEqual([
    "Kept",
    "Pinned",
    "Due",
  ]);
});
it("spends combined Add More on unplayed tunes instead of hidden completed entries", async () => {
  add("One", ["f"]);
  add("Two", ["f"]);
  await start(2);
  const session = await start(1);
  const [shown] = session.plan.keys();
  raw.run("UPDATE daily_practice_queue SET completed_at=? WHERE tune_ref<>?", [
    stamp,
    shown,
  ]);
  add("Three", ["b"], thursday);
  expect([...(await addMore(session, 2)).plan.keys()]).toEqual([
    shown,
    "Three",
  ]);
});
it("does not bring a removed tune back under another instrument", async () => {
  add("Shared", ["f", "b"]);
  const session = await start(1);
  raw.run("UPDATE daily_practice_queue SET active=0, outcome='skip'");
  session.plan.clear();
  add("Other", ["b"], thursday);
  expect([...(await addMore(session, 5)).plan]).toEqual([["Other", "b"]]);
});
it("keeps a pending rating visible in combined Add More after practice today", async () => {
  add("One", ["f"]);
  add("Two", ["f"]);
  await start(2);
  const session = await start(1);
  const hidden = entries().find((e) => !session.plan.has(e.tuneRef))!;
  practice(hidden.tuneRef, "f");
  db.insert(tableTransientData)
    .values({
      userId: owner,
      queueEntryId: hidden.id,
      repertoireId: "f",
      tuneId: hidden.tuneRef,
      recallEval: "good",
    })
    .run();
  expect((await addMore(session, 2)).plan.has(hidden.tuneRef)).toBe(true);
});
it("skips an automatic entry in combined Add More when another instrument played it today", async () => {
  add("Kept", ["f"]);
  add("Shared", ["b", "f"]);
  await start(2);
  const session = await start(1);
  practice("Shared", "f");
  add("Due", ["b"], thursday);
  expect([...(await addMore(session, 9)).plan.keys()]).toEqual(["Kept", "Due"]);
});
it.each(["f", "b"])(
  "keeps an Add to Review choice on %s available after flute practice today",
  async (repertoireId) => {
    add("Kept", ["f"]);
    const session = await start(1);
    add("Shared", ["f", "b"], thursday);
    add("Due", ["b"], thursday);
    practice("Shared", "f");
    await runGoalQueueCommand(
      db,
      {
        userId: owner,
        repertoireId,
        practiceDate: new Date(thursday),
        timeZone: "UTC",
        window: session.queues.find((q) => q.repertoireId === repertoireId)
          ?.window,
        now: new Date("2026-11-19T13:00:00Z"),
      },
      { kind: "manual", tuneIds: ["Shared"] },
      () => true
    );
    const { plan } = await addMore(
      {
        ...session,
        queues: session.queues.map((q) => ({
          ...q,
          unstarted: q.unstarted && q.repertoireId !== repertoireId,
        })),
      },
      9
    );
    expect(plan.get("Shared")).toBe(repertoireId);
    expect(plan.has("Due")).toBe(true);
  }
);
it("does not treat an earlier Add to Review choice as an override of later practice", async () => {
  add("Kept", ["f"]);
  add("Shared", ["f", "b"], "2028-01-01T12:00:00Z");
  const session = await start(1);
  await runGoalQueueCommand(
    db,
    {
      userId: owner,
      repertoireId: "f",
      practiceDate: new Date(thursday),
      timeZone: "UTC",
      window: session.queues[0].window,
      now: new Date("2026-11-19T11:00:00Z"),
    },
    { kind: "manual", tuneIds: ["Shared"] },
    () => true
  );
  practice("Shared", "b");
  expect([...(await addMore(session, 9)).plan.keys()]).toEqual(["Kept"]);
});
it("adds only unplayed tunes through the combined toolbar and still offers Practice Again", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  vi.setSystemTime(new Date(stamp));
  add("Bells", ["b", "f"]);
  await display();
  const rateBells = async () => {
    await waitFor(() =>
      expect(
        screen.getByTestId("recall-eval-Bells").hasAttribute("disabled")
      ).toBe(false)
    );
    fireEvent.keyDown(screen.getByTestId("recall-eval-Bells"), {
      key: "Enter",
    });
    fireEvent.keyDown(await screen.findByTestId("recall-eval-option-good"), {
      key: "Enter",
    });
    await waitFor(() => {
      const submit = screen.getByTestId("submit-evaluations-button");
      expect(submit.textContent).toBe("Submit1");
      expect(submit.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(screen.getByTestId("submit-evaluations-button"));
  };
  await rateBells();
  await screen.findByText("1 of 1 tunes practiced · 1 evaluation submitted");
  add("Due", ["f"]);

  // jsdom has no modal dialogs.
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  });
  fireEvent.keyDown(screen.getByTestId("practice-columns-button"), {
    key: "Enter",
  });
  fireEvent.click(await screen.findByText("Add More"));
  fireEvent.submit(
    await waitFor(() => {
      const form = document.querySelector("dialog[open] form");
      expect(form).not.toBeNull();
      return form as HTMLFormElement;
    })
  );
  await screen.findByText("1 of 2 tunes practiced · 1 evaluation submitted");
  expect(
    entries().map((e) => [e.repertoireRef, e.tuneRef, !!e.completedAt])
  ).toEqual([
    ["b", "Bells", true],
    ["f", "Due", false],
  ]);

  vi.setSystemTime(new Date("2026-11-16T13:00:00Z"));
  fireEvent.keyDown(await screen.findByTestId("practice-again-Bells"), {
    key: "Enter",
  });
  fireEvent.keyDown(await screen.findByTestId("practice-again-action"), {
    key: "Enter",
  });
  await rateBells();
  await waitFor(() =>
    expect(db.select().from(practiceRecord).all()).toHaveLength(2)
  );
  expect(entries()).toHaveLength(2);
});
