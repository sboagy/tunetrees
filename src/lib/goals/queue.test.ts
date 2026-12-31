/** Exercise goal-based queue allocation, persistence, recovery and exact-window deletion in SQLite. */
import { readFileSync } from "node:fs";
import {
  createSqliteWasmDatabase,
  initSqliteWasm,
} from "@oosync/runtime/sqlite-wasm-adapter";
import { drizzle } from "drizzle-orm/sql-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import codegenConfig from "../../../oosync.codegen.config.json";
import { expectSqliteTriggerFailure } from "../../../tests/helpers/expected-console";
import { persistDb } from "../db/client-sqlite";
import {
  dailyPracticeQueue,
  goal,
  goalUserSettings,
  note,
  practiceRecord,
  repertoireTune,
  tableTransientData,
  tune,
} from "../db/schema";
import {
  readPreferredQueue,
  readQueueWindows,
  sameQueueDestination,
} from "../services/practice-queue";
import { createQueueWindow, type QueueWindow } from "../utils/practice-day";
import {
  readEmptyWindows,
  readSelection,
  saveSelection,
} from "../utils/queue-date-storage";
import { getBuiltInGoals } from "./builtins";
import { canonicalJson, type DailyGoalSettings } from "./config";
import {
  type GoalQueueAction,
  GoalQueuePersistenceError,
  persistGoalQueueResult,
  updateGoalPracticeQueue,
} from "./queue";
import { retryGoalQueueSave, runGoalQueueCommand } from "./queue-commands";
import { reviewQueueDeletion } from "./queue-deletion";
import { queueNoticeText } from "./queue-feedback";

vi.mock("../db/client-sqlite", () => ({ persistDb: vi.fn() }));
let raw: ReturnType<typeof createSqliteWasmDatabase>;
let db: ReturnType<typeof drizzle>;
const stamp = "2026-11-16T12:00:00Z";
const recall = getBuiltInGoals()[0];
const fluency = getBuiltInGoals().find((row) => row.name === "fluency")!;
const request = {
  userId: "owner",
  repertoireId: "rep",
  practiceDate: new Date(stamp),
  timeZone: "UTC",
  now: new Date(stamp),
};
const run = (action: GoalQueueAction = { kind: "load" }) =>
  updateGoalPracticeQueue(db, request, action);
function add(id: string, due: string | null = stamp, definition = recall) {
  db.insert(tune).values({ id, lastModifiedAt: stamp }).run();
  db.insert(repertoireTune)
    .values({
      repertoireRef: "rep",
      tuneRef: id,
      goalId: definition.id,
      goal: definition.name,
      scheduled: due,
      lastModifiedAt: stamp,
    })
    .run();
}
function settings(
  definition: typeof recall,
  daily: Partial<DailyGoalSettings>
) {
  db.insert(goalUserSettings)
    .values({
      userId: "owner",
      goalId: definition.id,
      overrides: canonicalJson({ daily }),
      lastModifiedAt: stamp,
    })
    .onConflictDoUpdate({
      target: [goalUserSettings.userId, goalUserSettings.goalId],
      set: { overrides: canonicalJson({ daily }) },
    })
    .run();
}
function queue(
  id: string,
  extras: Partial<typeof dailyPracticeQueue.$inferInsert> = {}
) {
  db.insert(dailyPracticeQueue)
    .values({
      id: `q-${id}`,
      userRef: "owner",
      repertoireRef: "rep",
      tuneRef: id,
      windowStartUtc: "2026-11-16 00:00:00",
      windowEndUtc: "2026-11-17 00:00:00",
      bucket: 1,
      orderIndex: 0,
      generatedAt: stamp,
      snapshotCoalescedTs: stamp,
      lastModifiedAt: stamp,
      ...extras,
    })
    .run();
}
function history(
  id: string,
  due: string,
  practiced = "2026-11-15T12:00:00Z",
  recordId = `event-${id}`
) {
  db.insert(practiceRecord)
    .values({
      id: recordId,
      repertoireRef: "rep",
      tuneRef: id,
      practiced,
      due,
      lastModifiedAt: practiced,
    })
    .run();
}
function ids(result: Awaited<ReturnType<typeof run>>) {
  return result.rows.map((row) => row.tuneRef);
}

beforeEach(async () => {
  raw = createSqliteWasmDatabase(await initSqliteWasm());
  for (const file of codegenConfig.browserSqlite.migrationFiles) {
    for (const statement of readFileSync(file.slice(1), "utf8").split(
      "--> statement-breakpoint"
    )) {
      if (statement.trim()) raw.exec(statement);
    }
  }
  db = drizzle(raw as never);
  raw.run(
    "INSERT INTO user_profile (id,last_modified_at) VALUES ('owner',?), ('other',?)",
    [stamp, stamp]
  );
  raw.run(
    "INSERT INTO repertoire (repertoire_id,user_ref,last_modified_at) VALUES ('rep','owner',?),('foreign','other',?)",
    [stamp, stamp]
  );
  for (const row of getBuiltInGoals()) {
    raw.run("DELETE FROM goal WHERE id = ?", [row.id]);
    db.insert(goal)
      .values({
        id: row.id,
        name: row.name,
        displayName: row.displayName,
        description: row.description,
        defaultConfig: canonicalJson(row.config),
        lastModifiedAt: stamp,
      })
      .run();
  }
});
afterEach(() => {
  raw.close();
  vi.mocked(persistDb).mockReset();
});

describe("goal-aware daily queue", () => {
  it("limits each goal independently without a combined trim", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    settings(fluency, { maximum: 2 });
    add("recall-a");
    add("recall-b");
    add("fluency-a", stamp, fluency);
    add("fluency-b", stamp, fluency);
    add("fluency-c", stamp, fluency);
    expect(ids(await run())).toEqual(["recall-a", "fluency-a", "fluency-b"]);
  });
  it("selects old backlog before introducing new work and never tops up to maximum", async () => {
    settings(recall, { minimum: 3, maximum: 10 });
    for (let i = 0; i < 6; i++) add(`old-${i}`, "2026-01-01T00:00:00Z");
    add("new", null);
    expect(ids(await run())).toEqual([
      "old-0",
      "old-1",
      "old-2",
      "old-3",
      "old-4",
      "old-5",
    ]);
  });
  it("fills only the minimum with unscheduled then nearest future tunes", async () => {
    settings(recall, { minimum: 3, maximum: 10 });
    add("due");
    add("new", null);
    add("far", "2027-01-01T00:00:00Z");
    add("near", "2026-11-17T00:00:00Z");
    const result = await run();
    expect(ids(result)).toEqual(["due", "new", "near"]);
    expect(result.rows.map((row) => [row.bucket, row.selectionReason])).toEqual(
      [
        [1, "due_today"],
        [3, "unscheduled_topup"],
        [1, "future_topup"],
      ]
    );
  });
  it("minimum zero permits due work but not unscheduled introductions", async () => {
    add("due", stamp, fluency);
    add("new", null, fluency);
    expect(ids(await run())).toEqual(["due"]);
  });
  it("honors Unlimited and the persisted automatic-new preference", async () => {
    settings(recall, { minimum: 3, maximum: 0, autoNew: false });
    add("new", null);
    add("future", "2027-01-01T00:00:00Z");
    expect(ids(await run())).toEqual(["future"]);
    const refreshed = await run({ kind: "refresh" });
    expect(refreshed.shortfalls).toEqual([{ goalId: recall.id, missing: 2 }]);
    expect(queueNoticeText(refreshed)).toContain(
      "2 more eligible tunes are needed"
    );
  });
  it("does not cap Unlimited due work at the minimum", async () => {
    settings(recall, { minimum: 0, maximum: 0 });
    for (let i = 0; i < 12; i++) add(`due-${i}`);
    expect((await run()).rows).toHaveLength(12);
  });
  it("uses per-goal delinquency and normalized offsets/sub-day boundaries", async () => {
    settings(recall, { minimum: 0, maximum: 10, delinquencyDays: 1 });
    settings(fluency, { maximum: 10, delinquencyDays: 7 });
    add("r-old", "2026-11-14T12:00:00Z");
    add("f-recent", "2026-11-14T12:00:00Z", fluency);
    add("today", "2026-11-17T00:30:00+01:00");
    const result = await run();
    expect(ids(result)).toEqual(["today", "f-recent", "r-old"]);
    expect(result.rows.map((row) => row.selectionReason)).toEqual([
      "due_today",
      "recent_overdue",
      "old_overdue",
    ]);
  });
  it("falls back to latest history due, never an older overdue event", async () => {
    settings(recall, { minimum: 0 });
    add("tune", null);
    history(
      "tune",
      "2026-01-01T00:00:00Z",
      "2026-11-15T12:00:00.000001Z",
      "old"
    );
    history(
      "tune",
      "2027-01-01T00:00:00Z",
      "2026-11-15T12:00:00.000002Z",
      "latest"
    );
    expect(ids(await run())).toEqual([]);
  });
  it("explicit schedule overrides a future history due", async () => {
    settings(recall, { minimum: 0 });
    add("tune");
    history("tune", "2027-01-01T00:00:00Z");
    expect(ids(await run())).toEqual(["tune"]);
  });
  it("does not automatically expose a tune twice in one day", async () => {
    add("tune");
    history("tune", "2026-11-16T18:00:00Z", stamp);
    expect(ids(await run())).toEqual([]);
  });
  it("surfaces Recall fallback without losing an unavailable-goal tune", async () => {
    add("tune");
    raw.run("UPDATE repertoire_tune SET goal_id = NULL, goal = 'missing'");
    const result = await run();
    expect(result.rows[0].allocationGoalId).toBe(recall.id);
    expect(result.notices).toEqual([
      { tuneId: "tune", message: "Assigned goal is unavailable; using Recall" },
    ]);
  });
  it("rejects cross-owner repertoires and manual nonmembers atomically", async () => {
    add("tune");
    await expect(
      updateGoalPracticeQueue(db, { ...request, repertoireId: "foreign" })
    ).rejects.toThrow(/unavailable/);
    await expect(
      run({ kind: "manual", tuneIds: ["tune", "missing"] })
    ).rejects.toThrow(/not active/);
    expect(db.select().from(dailyPracticeQueue).all()).toEqual([]);
  });
  it("freezes legacy allocation once and preserves completion/displayed event metadata", async () => {
    add("tune");
    queue("tune", {
      completedAt: stamp,
      displayedPracticeRecordId: "historical",
      exposuresCompleted: 2,
    });
    const first = await run();
    raw.run("UPDATE repertoire_tune SET goal_id = ?, goal = 'fluency'", [
      fluency.id,
    ]);
    const second = await run();
    expect(second.rows).toEqual(first.rows);
    expect(second.rows[0]).toMatchObject({
      allocationGoalId: recall.id,
      selectionReason: null,
      displayedPracticeRecordId: "historical",
      exposuresCompleted: 2,
    });
  });
  it("Refresh preserves completed and note-only drafts even above a reduced maximum", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("done");
    add("draft");
    add("extra");
    queue("done", {
      completedAt: stamp,
      displayedPracticeRecordId: "event",
      orderIndex: 0,
      allocationGoalId: recall.id,
    });
    queue("draft", { orderIndex: 1, allocationGoalId: recall.id });
    db.insert(tableTransientData)
      .values({
        queueEntryId: "q-draft",
        userId: "owner",
        repertoireId: "rep",
        tuneId: "draft",
        notePrivate: "Keep this",
      })
      .run();
    const before = db.select().from(dailyPracticeQueue).all();
    expect((await run({ kind: "refresh" })).rows).toEqual(before);
    expect(db.select().from(tableTransientData).get()?.notePrivate).toBe(
      "Keep this"
    );
  });
  it.each<GoalQueueAction>([
    { kind: "load" },
    { kind: "refresh" },
    { kind: "add-more", count: 1 },
    { kind: "manual", tuneIds: ["tune"] },
  ])(
    "allows $kind when the same tune has a draft in an older queue",
    async (action) => {
      add("tune");
      queue("tune", {
        windowStartUtc: "2026-11-12T00:00:00",
        windowEndUtc: "2026-11-13T00:00:00",
      });
      db.insert(tableTransientData)
        .values({
          queueEntryId: "q-tune",
          userId: "owner",
          repertoireId: "rep",
          tuneId: "tune",
          recallEval: "good",
        })
        .run();
      const original = db.select().from(tableTransientData).all();
      const result = await run(action);
      expect(ids(result)).toEqual(["tune"]);
      expect(result.rows[0].id).not.toBe("q-tune");
      expect(db.select().from(tableTransientData).all()).toEqual(original);
    }
  );
  it("a retained allocation counts against its original goal after a goal change", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("done", stamp, fluency);
    add("recall-other");
    add("fluency-other", stamp, fluency);
    queue("done", { completedAt: stamp, allocationGoalId: recall.id });
    expect(ids(await run({ kind: "refresh" }))).toEqual([
      "done",
      "fluency-other",
    ]);
  });
  it("Refresh deactivates unselected rows and reuses IDs without deleting history", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("a");
    add("b");
    queue("b");
    expect(ids(await run({ kind: "refresh" }))).toEqual(["a"]);
    const inactive = db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .find((row) => row.tuneRef === "b");
    expect(inactive?.active).toBe(0);
    const result = await run({ kind: "manual", tuneIds: ["b"] });
    expect(result.rows.find((row) => row.tuneRef === "b")?.id).toBe("q-b");
    expect(db.select().from(dailyPracticeQueue).all()).toHaveLength(2);
  });
  it("manual additions are explicit limit exceptions and preserve actual due snapshots", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("a");
    add("b", "2027-01-01T00:00:00Z");
    await run();
    const result = await run({ kind: "manual", tuneIds: ["b", "b"] });
    expect(ids(result)).toEqual(["a", "b"]);
    expect(result.rows[1]).toMatchObject({
      selectionReason: "manual",
      scheduledSnapshot: "2027-01-01T00:00:00Z",
      allocationGoalId: recall.id,
    });
  });
  it("add-more shares category priority and does not select existing or practiced tunes", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("a");
    add("recent", "2026-11-15T00:00:00Z");
    add("old", "2025-01-01T00:00:00Z");
    add("practiced");
    history("practiced", stamp, stamp);
    await run();
    const result = await run({ kind: "add-more", count: 2 });
    expect(ids(result)).toEqual(["a", "recent", "old"]);
    expect(result.rows.slice(1).map((row) => row.selectionReason)).toEqual([
      "recent_overdue",
      "old_overdue",
    ]);
  });
  it("manual additions honor a selected older queue rather than the latest window", async () => {
    add("a");
    add("b");
    add("new");
    queue("a", {
      windowStartUtc: "2026-11-14T00:00:00Z",
      windowEndUtc: "2026-11-15T00:00:00Z",
    });
    queue("b");
    const result = await run({
      kind: "manual",
      tuneIds: ["new"],
      windowStart: "2026-11-14 00:00:00",
    });
    expect(ids(result)).toEqual(["a", "new"]);
    expect(result.rows[1].windowStartUtc).toBe("2026-11-14T00:00:00Z");
  });
  it("bad timestamps do not destroy a queue on Refresh", async () => {
    add("tune", "not-a-date");
    queue("tune");
    const before = db.select().from(dailyPracticeQueue).all();
    await expect(run({ kind: "refresh" })).rejects.toThrow(/timestamp/);
    expect(db.select().from(dailyPracticeQueue).all()).toEqual(before);
  });
  it("a later insert failure rolls back legacy attribution and all earlier inserts", async () => {
    expectSqliteTriggerFailure('insert into "daily_practice_queue"');
    add("existing");
    add("a");
    add("z");
    queue("existing");
    raw.exec(
      "CREATE TRIGGER fail_queue BEFORE INSERT ON daily_practice_queue WHEN NEW.tune_ref = 'z' BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
    );
    const before = db.select().from(dailyPracticeQueue).all();
    await expect(run({ kind: "manual", tuneIds: ["a", "z"] })).rejects.toThrow(
      /test failure/
    );
    expect(db.select().from(dailyPracticeQueue).all()).toEqual(before);
  });
  it("manual retries persist an in-memory success without inserting duplicates", async () => {
    add("tune");
    vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk full"));
    await expect(run({ kind: "manual", tuneIds: ["tune"] })).rejects.toThrow(
      /saving it failed/
    );
    const before = db.select().from(dailyPracticeQueue).all();
    expect((await run({ kind: "manual", tuneIds: ["tune"] })).rows).toEqual(
      before
    );
    expect(persistDb).toHaveBeenCalledTimes(2);
  });
});

describe("queue persistence and window safeguards", () => {
  it("retries add-more persistence from its receipt without selecting another tune", async () => {
    settings(recall, { minimum: 0, maximum: 1 });
    add("a");
    add("b");
    add("c");
    await run();
    vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk full"));
    const error = await run({ kind: "add-more", count: 1 }).catch(
      (failure: unknown) => failure
    );
    expect(error).toBeInstanceOf(GoalQueuePersistenceError);
    if (!(error instanceof GoalQueuePersistenceError))
      throw new Error("Missing persistence receipt");
    const result = await persistGoalQueueResult(error.result);
    expect(ids(result)).toEqual(["a", "b"]);
    expect(db.select().from(dailyPracticeQueue).all()).toHaveLength(2);
  });
  it("does not reset an inactive completed row through manual addition", async () => {
    add("done");
    queue("done", {
      active: 0,
      completedAt: stamp,
      displayedPracticeRecordId: "event",
    });
    const before = db.select().from(dailyPracticeQueue).all();
    await expect(run({ kind: "manual", tuneIds: ["done"] })).rejects.toThrow(
      /Practice again/
    );
    expect(db.select().from(dailyPracticeQueue).all()).toEqual(before);
  });
  it("does not merge conflicting equivalent-window rows silently", async () => {
    add("tune");
    queue("tune");
    queue("tune", { id: "duplicate", windowStartUtc: "2026-11-16T00:00:00Z" });
    await expect(run()).rejects.toThrow(/Duplicate queue/);
    expect(
      db
        .select()
        .from(dailyPracticeQueue)
        .all()
        .every((row) => row.allocationGoalId === null)
    ).toBe(true);
  });
  it("uses the local practice-day boundary, including its exclusive end", async () => {
    settings(recall, { minimum: 0 });
    add("before", "2026-11-16T04:59:59.999999Z");
    add("start", "2026-11-16T05:00:00Z");
    add("end", "2026-11-17T05:00:00Z");
    const result = await updateGoalPracticeQueue(db, {
      ...request,
      timeZone: "America/New_York",
    });
    expect(ids(result)).toEqual(["start", "before"]);
    expect(result.rows.map((row) => row.selectionReason)).toEqual([
      "due_today",
      "recent_overdue",
    ]);
  });
});

describe("empty-day additions", () => {
  it("starts the first queue from Add to Review when both destination reads are empty", async () => {
    add("tune");
    const target = () =>
      readPreferredQueue(db, request.userId, request.repertoireId).destination;
    const displayed = target();
    const atClick = target();
    expect(displayed).toBeUndefined();
    expect(sameQueueDestination(displayed, atClick)).toBe(true);
    const result = await runGoalQueueCommand(
      db,
      { ...request, window: atClick },
      { kind: "manual", tuneIds: ["tune"] },
      () => true
    );
    expect(result.addedTuneIds).toEqual(["tune"]);
    expect(db.select().from(dailyPracticeQueue).all()).toHaveLength(1);
  });
  it.each(["add-more", "manual"] as const)(
    "%s targets the requested empty day rather than yesterday",
    async (kind) => {
      settings(recall, { minimum: 0 });
      add("future", "2027-01-01T00:00:00Z");
      queue("historical", {
        windowStartUtc: "2026-11-15T00:00:00Z",
        windowEndUtc: "2026-11-16T00:00:00Z",
      });
      expect(ids(await run())).toEqual([]);
      const actions = {
        "add-more": { kind: "add-more", count: 1 },
        manual: { kind: "manual", tuneIds: ["future"] },
      } satisfies Record<string, GoalQueueAction>;
      const result = await run(actions[kind]);
      expect(ids(result)).toEqual(["future"]);
      expect(result.rows[0].windowStartUtc).toBe("2026-11-16T00:00:00");
    }
  );
  it("rejects an explicitly selected missing old window instead of redirecting", async () => {
    add("tune");
    queue("tune");
    const before = db.select().from(dailyPracticeQueue).all();
    await expect(
      run({ kind: "add-more", count: 1, windowStart: "2026-11-14T00:00:00Z" })
    ).rejects.toThrow(/window is unavailable/);
    expect(db.select().from(dailyPracticeQueue).all()).toEqual(before);
  });
  it("permits an explicitly selected empty current day", async () => {
    add("tune");
    const result = await run({
      kind: "manual",
      tuneIds: ["tune"],
      windowStart: "2026-11-16T00:00:00Z",
    });
    expect(ids(result)).toEqual(["tune"]);
  });
});

it("keeps frozen row identities when a saved daily maximum is lowered", async () => {
  add("a");
  add("b");
  add("c");
  const original = await run();
  settings(recall, { minimum: 0, maximum: 1 });
  expect((await run()).rows).toEqual(original.rows);
  expect((await run({ kind: "refresh" })).rows).toHaveLength(1);
});

it("loads an existing UTC window with fractional seconds without replacing completed rows", async () => {
  add("done");
  queue("done", {
    windowStartUtc: "2026-11-16 00:00:00.000Z",
    windowEndUtc: "2026-11-17 00:00:00.000Z",
    completedAt: stamp,
    displayedPracticeRecordId: "event",
  });
  const result = await updateGoalPracticeQueue(db, {
    ...request,
    timeZone: "UTC",
  });
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({
    id: "q-done",
    completedAt: stamp,
    displayedPracticeRecordId: "event",
  });
  expect(db.select().from(dailyPracticeQueue).all()).toHaveLength(1);
});

it("adds to the selected historical window with fractional UTC timestamps", async () => {
  add("existing");
  add("extra", "2026-11-13T12:00:00Z");
  queue("existing", {
    windowStartUtc: "2026-11-14 00:00:00.000Z",
    windowEndUtc: "2026-11-15 00:00:00.000Z",
  });
  const result = await run({
    kind: "add-more",
    count: 1,
    windowStart: "2026-11-14T00:00:00",
  });
  expect(ids(result)).toEqual(["existing", "extra"]);
  expect(result.rows.map((row) => row.windowStartUtc)).toEqual([
    "2026-11-14 00:00:00.000Z",
    "2026-11-14 00:00:00.000Z",
  ]);
});

describe("creation metadata and same-date sibling allocation", () => {
  const paris = {
    queueDate: "2026-11-16 00:00:00",
    queueTimeZone: "Europe/Paris",
    windowStartUtc: "2026-11-15T23:00:00",
    windowEndUtc: "2026-11-16T23:00:00",
    tzOffsetMinutesSnapshot: 60,
    generatedAt: "2026-11-16T08:00:00Z",
  };
  it.each([
    { kind: "refresh" },
    { kind: "add-more", count: 8 },
    { kind: "manual", tuneIds: ["active", "done", "draft", "free"] },
  ] as const)("reserves known sibling entries for $kind", async (action) => {
    for (const id of ["target", "active", "done", "draft", "free"]) add(id);
    queue("target", {
      generatedAt: "2026-11-16T09:00:00Z",
      queueDate: "2026-11-16",
    });
    queue("active", paris);
    queue("done", { ...paris, active: 0, completedAt: stamp });
    queue("draft", { ...paris, active: 0 });
    db.insert(tableTransientData)
      .values({
        queueEntryId: "q-draft",
        userId: "owner",
        repertoireId: "rep",
        tuneId: "draft",
        notePrivate: "keep",
      })
      .run();
    const result = await run(action);
    expect(result.rows.map((r) => r.tuneRef).sort()).toEqual([
      "free",
      "target",
    ]);
    expect(result.window.queueTimeZone).toBeNull();
    expect(db.select().from(tableTransientData).get()?.notePrivate).toBe(
      "keep"
    );
  });
  it("inherits a Paris window when adding from another zone and preserves insert-only fields on reactivation", async () => {
    for (const id of ["anchor", "revived", "new"]) add(id);
    queue("anchor", paris);
    queue("revived", {
      ...paris,
      active: 0,
      queueDate: "2026-11-15",
      queueTimeZone: null,
      tzOffsetMinutesSnapshot: null,
      generatedAt: "2026-11-16T09:00:00Z",
    });
    const result = await run({ kind: "manual", tuneIds: ["new", "revived"] });
    expect(result.rows.find((r) => r.tuneRef === "new")).toMatchObject({
      ...paris,
      queueDate: "2026-11-16",
    });
    expect(result.rows.find((r) => r.tuneRef === "revived")).toMatchObject({
      id: "q-revived",
      active: 1,
      queueDate: "2026-11-15",
      queueTimeZone: null,
      tzOffsetMinutesSnapshot: null,
      generatedAt: "2026-11-16T09:00:00Z",
    });
  });
});

it("counts a Monday Boston practice in Tuesday's Paris window without changing the Boston entry", async () => {
  const monday = "2026-01-13T00:30:00.000001Z";
  const paris = {
    ...request,
    practiceDate: new Date("2026-01-13T12:00:00Z"),
    timeZone: "Europe/Paris",
  };
  const due = "2026-01-13T18:00:00Z";
  settings(recall, { minimum: 0 });
  for (const [id, practiced] of [
    ["boston", monday],
    ["before", "2026-01-12T22:59:59.999999Z"],
    ["start", "2026-01-12T23:00:00.000000Z"],
    ["last", "2026-01-13T22:59:59.999999Z"],
    ["end", "2026-01-13T23:00:00.000000Z"],
  ]) {
    add(id, due);
    history(id, due, practiced);
  }
  queue("boston", {
    queueDate: "2026-01-12",
    queueTimeZone: "America/New_York",
    windowStartUtc: "2026-01-12T05:00:00",
    windowEndUtc: "2026-01-13T05:00:00",
    completedAt: monday,
    displayedPracticeRecordId: "event-boston",
  });
  const tuesday = await updateGoalPracticeQueue(db, paris);
  expect(ids(tuesday).sort()).toEqual(["before", "end"]);
  expect(tuesday.window.queueDate).toBe("2026-01-13");
  expect(
    db
      .select()
      .from(dailyPracticeQueue)
      .all()
      .find((r) => r.id === "q-boston")
  ).toMatchObject({
    completedAt: monday,
    displayedPracticeRecordId: "event-boston",
  });
});

it.each(["Pacific/Kiritimati", "Pacific/Auckland"])(
  "keeps both transition labels when legacy midnight precedes local today in %s",
  async (timeZone) => {
    add("legacy");
    add("eligible");
    queue("legacy", { queueDate: "2026-11-16", queueTimeZone: null });
    const next = await updateGoalPracticeQueue(db, { ...request, timeZone });
    expect(next.window).toMatchObject({
      queueDate: "2026-11-17",
      queueTimeZone: timeZone,
    });
    const reopened = await updateGoalPracticeQueue(db, {
      ...request,
      timeZone,
    });
    expect(reopened.window.windowStartUtc).toBe(next.window.windowStartUtc);
    expect(
      db
        .select()
        .from(dailyPracticeQueue)
        .all()
        .find((r) => r.id === "q-legacy")
    ).toMatchObject({
      queueDate: "2026-11-16",
      queueTimeZone: null,
      windowStartUtc: "2026-11-16 00:00:00",
    });
  }
);

describe("whole-queue deletion", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());
  const windows = () => readQueueWindows(db, "owner", "rep");
  function review(target = windows()[0]) {
    const { action, ratings } = reviewQueueDeletion(db, "owner", "rep", target);
    return {
      ratings,
      proceed: () =>
        runGoalQueueCommand(
          db,
          { ...request, window: target },
          action,
          () => true
        ),
    };
  }
  function rate(entryId: string) {
    db.insert(tableTransientData)
      .values({
        queueEntryId: entryId,
        userId: "owner",
        repertoireId: "rep",
        tuneId: "a",
        recallEval: "again",
      })
      .run();
  }

  it("deletes the older duplicate and only its drafts, preserving history, notes and schedules", async () => {
    add("a");
    add("b");
    history("b", stamp);
    db.insert(note)
      .values({
        id: "saved",
        userRef: "owner",
        tuneRef: "a",
        noteText: "Bow lightly",
        lastModifiedAt: stamp,
      })
      .run();
    queue("a");
    queue("b", { completedAt: stamp });
    queue("a", {
      id: "sibling",
      windowStartUtc: "2026-11-16T05:00:00Z",
      windowEndUtc: "2026-11-17T05:00:00Z",
      queueTimeZone: "America/New_York",
      generatedAt: "2026-11-16T15:00:00Z",
    });
    rate("q-a");
    rate("sibling");
    const [latest, older] = windows();
    expect(latest.queueDate).toBe(older.queueDate);
    saveSelection("owner", "rep", older, true);
    const retained = () => [
      db.select().from(note).all(),
      db.select().from(practiceRecord).all(),
      db.select().from(repertoireTune).all(),
    ];
    const before = retained();
    const deletion = review(older);
    expect(deletion.ratings).toBe(1);
    await deletion.proceed();
    expect(windows()).toEqual([latest]);
    expect(readSelection("owner", "rep")).toBeNull();
    expect(readPreferredQueue(db, "owner", "rep").selected).toEqual(latest);
    expect(
      db
        .select()
        .from(tableTransientData)
        .all()
        .map((d) => d.queueEntryId)
    ).toEqual(["sibling"]);
    expect(retained()).toEqual(before);
  });
  it("rejects a new draft after confirmation without mutating anything", async () => {
    add("a");
    queue("a");
    const deletion = review();
    rate("q-a");
    await expect(deletion.proceed()).rejects.toThrow("queue changed");
    expect(windows()).toHaveLength(1);
    expect(db.select().from(tableTransientData).all()).toHaveLength(1);
  });
  it("retries durability without recreating an empty marker and permits an explicit restart", async () => {
    add("a");
    queue("a");
    rate("q-a");
    vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk"));
    const message =
      "Your queue was removed, but the change couldn't be saved. Choose Retry Saving.";
    await expect(review().proceed()).rejects.toThrow(message);
    vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk"));
    await expect(retryGoalQueueSave(db, "owner", () => true)).rejects.toThrow(
      message
    );
    await retryGoalQueueSave(db, "owner", () => true);
    expect(windows()).toEqual([]);
    expect(readEmptyWindows("owner", "rep")).toEqual([]);
    expect(ids(await run())).toEqual(["a"]);
    expect(db.select().from(tableTransientData).all()).toEqual([]);
  });
  it.each(["receipt", "same command"] as const)(
    "keeps the surviving queue after a failed deletion save and retry via %s",
    async (retry) => {
      add("a");
      queue("a");
      queue("a", {
        id: "earlier",
        windowStartUtc: "2026-11-15 00:00:00",
        windowEndUtc: "2026-11-16 00:00:00",
        generatedAt: "2026-11-15T12:00:00Z",
      });
      const [target, survivor] = windows();
      saveSelection("owner", "rep", target, true);
      const deletion = review(target);
      vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk"));
      await expect(deletion.proceed()).rejects.toThrow("Choose Retry Saving.");
      const retries = {
        receipt: () => retryGoalQueueSave(db, "owner", () => true),
        "same command": deletion.proceed,
      };
      await retries[retry]();
      expect(readEmptyWindows("owner", "rep")).toEqual([]);
      expect(readSelection("owner", "rep")).toBeNull();
      expect(windows()).toEqual([survivor]);
      expect(readPreferredQueue(db, "owner", "rep").selected).toEqual(survivor);
    }
  );
  it("keeps an empty marker when storage refuses removal and allows a retry", async () => {
    localStorage.setItem(
      "TT_EMPTY_QUEUE_WINDOW:owner:rep",
      "2026-11-14T12:00:00Z"
    );
    saveSelection("owner", "rep", windows()[0], true);
    const original = readSelection("owner", "rep");
    const deletion = review();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
    try {
      await expect(deletion.proceed()).rejects.toThrow("Check browser storage");
      expect(windows()).toHaveLength(1);
      expect(readSelection("owner", "rep")).toEqual(original);
    } finally {
      write.mockRestore();
    }
    await deletion.proceed();
    expect(windows()).toEqual([]);
    expect(readSelection("owner", "rep")).toBeNull();
    expect(persistDb).not.toHaveBeenCalled();
  });

  it("rejects replay of an old confirmation after restarting and rating again", async () => {
    add("a");
    queue("a");
    const deletion = review();
    await deletion.proceed();
    await run();
    rate("q-a");
    await expect(deletion.proceed()).rejects.toThrow("queue changed");
    expect(windows()).toHaveLength(1);
    expect(db.select().from(tableTransientData).all()).toHaveLength(1);
  });

  it("removes a marker-only queue without reviving the legacy fallback or losing another selection", async () => {
    add("a");
    queue("a");
    const [current] = windows();
    saveSelection("owner", "rep", current, true);
    localStorage.setItem(
      "TT_EMPTY_QUEUE_WINDOW:owner:rep",
      "2026-11-14T12:00:00Z"
    );
    const target = windows()[1];
    expect(target.rowCount).toBe(0);
    await review(target).proceed();
    expect(windows()).toEqual([current]);
    expect(readSelection("owner", "rep")?.manual).toBe(true);
  });
});

describe("Add More candidates follow device today", () => {
  const monday = createQueueWindow("2026-11-16", "UTC", new Date(stamp));
  const thursday = "2026-11-19T12:00:00Z";
  const on = (window: QueueWindow, now: string, timeZone = "UTC") => ({
    ...request,
    window,
    timeZone,
    practiceDate: new Date(now),
    now: new Date(now),
  });
  const addMore = (
    window: QueueWindow,
    count: number,
    now = thursday,
    timeZone = "UTC"
  ) =>
    runGoalQueueCommand(
      db,
      on(window, now, timeZone),
      { kind: "add-more", count },
      () => true
    );
  /** Start a queue holding one tune, before the other candidates exist. */
  async function retain(window = monday, now = stamp) {
    settings(recall, { minimum: 0, maximum: 1, delinquencyDays: 1 });
    add("kept", window.windowStartUtc);
    return updateGoalPracticeQueue(db, on(window, now));
  }
  beforeEach(() => localStorage.clear());

  it("ranks today's due work first and leaves the retained queue unchanged", async () => {
    const before = await retain();
    expect(ids(before)).toEqual(["kept"]);
    add("future", "2026-11-21T12:00:00Z");
    add("new", null);
    // Due inside Monday's window, so this would lead if Monday still ranked it.
    add("old", "2026-11-16T18:00:00Z");
    add("recent", "2026-11-18T12:00:00Z");
    add("today", "2026-11-19T18:00:00Z");
    const result = await addMore(monday, 5);
    expect(ids(result)).toEqual([
      "kept",
      "today",
      "recent",
      "old",
      "new",
      "future",
    ]);
    expect(result.rows[0]).toEqual(before.rows[0]);
    expect(result.rows.map((row) => row.orderIndex)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    for (const row of result.rows)
      expect(row).toMatchObject({
        queueDate: "2026-11-16",
        queueTimeZone: "UTC",
        windowStartUtc: monday.windowStartUtc,
        windowEndUtc: monday.windowEndUtc,
        generatedAt: monday.createdAt,
      });
    expect(
      (await updateGoalPracticeQueue(db, on(monday, thursday))).rows
    ).toEqual(result.rows);
  });
  it("measures each goal's overdue limit from today and respects automatic-new", async () => {
    await retain();
    settings(recall, {
      minimum: 0,
      maximum: 1,
      delinquencyDays: 1,
      autoNew: false,
    });
    settings(fluency, { maximum: 1, delinquencyDays: 7 });
    add("new", null);
    add("recall-old", "2026-11-17T12:00:00Z");
    add("fluency-recent", "2026-11-17T12:00:00Z", fluency);
    expect(ids(await addMore(monday, 5))).toEqual([
      "kept",
      "fluency-recent",
      "recall-old",
    ]);
  });
  it("tops up an empty retained queue with today's due work", async () => {
    await runGoalQueueCommand(
      db,
      on(monday, stamp),
      { kind: "load" },
      () => true
    );
    add("new", null);
    add("today", thursday);
    const result = await addMore(monday, 1);
    expect(ids(result)).toEqual(["today"]);
    expect(result.rows[0].windowStartUtc).toBe(monday.windowStartUtc);
  });
  it("skips tunes practiced today, but not one last practiced on the queue's day", async () => {
    await retain();
    add("today", null);
    history("today", "2026-11-19T18:00:00Z", "2026-11-19T08:00:00Z");
    add("monday", null);
    history("monday", "2026-11-19T18:00:00Z", "2026-11-16T08:00:00Z");
    expect(ids(await addMore(monday, 5))).toEqual(["kept", "monday"]);
    const manual = await runGoalQueueCommand(
      db,
      on(monday, thursday),
      { kind: "manual", tuneIds: ["today"] },
      () => true
    );
    expect(ids(manual)).toEqual(["kept", "monday", "today"]);
  });
  it("still skips completed, removed, drafted and same-date sibling tunes that are due today", async () => {
    await retain();
    const inMonday = { ...monday, generatedAt: monday.createdAt };
    for (const id of ["done", "removed", "draft", "sibling", "free"])
      add(id, thursday);
    queue("done", { ...inMonday, completedAt: stamp, active: 0 });
    queue("removed", { ...inMonday, active: 0, outcome: "skip" });
    queue("draft", { ...inMonday, active: 0 });
    queue("sibling", {
      ...createQueueWindow("2026-11-16", "Europe/Paris", new Date(stamp)),
      generatedAt: "2026-11-16T08:00:00Z",
    });
    db.insert(tableTransientData)
      .values({
        queueEntryId: "q-draft",
        userId: "owner",
        repertoireId: "rep",
        tuneId: "draft",
        recallEval: "good",
      })
      .run();
    const drafts = db.select().from(tableTransientData).all();
    expect((await addMore(monday, 5)).addedTuneIds).toEqual(["free"]);
    expect(db.select().from(tableTransientData).all()).toEqual(drafts);
    expect(
      db
        .select()
        .from(dailyPracticeQueue)
        .all()
        .find((r) => r.id === "q-done")
    ).toMatchObject({ active: 0, completedAt: stamp });
  });
  it("keeps Refresh on the queue's own day", async () => {
    await retain();
    add("today", thursday);
    const result = await runGoalQueueCommand(
      db,
      on(monday, thursday),
      { kind: "refresh" },
      () => true
    );
    expect(ids(result)).toEqual(["kept"]);
  });
  it("ranks for the device's day in a queue that is ahead after travel", async () => {
    const sydney = createQueueWindow(
      "2026-11-17",
      "Australia/Sydney",
      new Date("2026-11-16T14:00:00Z")
    );
    await retain(sydney, "2026-11-16T14:00:00Z");
    // Monday in Los Angeles runs from 08:00Z Monday to 08:00Z Tuesday.
    add("tomorrow", "2026-11-17T10:00:00Z");
    add("today", "2026-11-16T10:00:00Z");
    add("practiced", "2026-11-16T10:00:00Z");
    history("practiced", "2026-11-18T00:00:00Z", "2026-11-16T09:00:00Z");
    const result = await addMore(
      sydney,
      5,
      "2026-11-16T20:00:00Z",
      "America/Los_Angeles"
    );
    expect(ids(result)).toEqual(["kept", "today", "tomorrow"]);
    expect(result.rows[1]).toMatchObject({
      queueDate: "2026-11-17",
      queueTimeZone: "Australia/Sydney",
      windowStartUtc: sydney.windowStartUtc,
    });
  });
  it.each([
    {
      day: "23-hour spring day",
      zone: "America/New_York",
      now: "2026-03-08T16:00:00Z",
      eve: "2026-03-08T04:59:59Z",
      start: "2026-03-08T05:00:00Z",
      last: "2026-03-09T03:59:59Z",
      end: "2026-03-09T04:00:00Z",
    },
    {
      day: "25-hour autumn day",
      zone: "America/New_York",
      now: "2026-11-01T17:00:00Z",
      eve: "2026-11-01T03:59:59Z",
      start: "2026-11-01T04:00:00Z",
      last: "2026-11-02T04:59:59Z",
      end: "2026-11-02T05:00:00Z",
    },
    {
      day: "day ahead of UTC",
      zone: "Asia/Tokyo",
      now: "2026-11-19T01:00:00Z",
      eve: "2026-11-18T14:59:59Z",
      start: "2026-11-18T15:00:00Z",
      last: "2026-11-19T14:59:59Z",
      end: "2026-11-19T15:00:00Z",
    },
  ])(
    "uses local midnight for a $day",
    async ({ zone, now, eve, start, last, end }) => {
      const retained = createQueueWindow("2026-01-05", "UTC", new Date(stamp));
      await retain(retained, "2026-01-05T12:00:00Z");
      add("tomorrow", end);
      add("new", null);
      add("overdue", eve);
      add("played-last-night", last);
      history("played-last-night", last, eve);
      add("played-at-midnight", last);
      history("played-at-midnight", last, start);
      add("played-late", last);
      history("played-late", last, last);
      expect((await addMore(retained, 9, now, zone)).addedTuneIds).toEqual([
        "played-last-night",
        "overdue",
        "new",
        "tomorrow",
      ]);
    }
  );
  it("retries only the save when the day changes after a failed Add More", async () => {
    await retain();
    add("today", thursday);
    add("friday", "2026-11-20T12:00:00Z");
    vi.mocked(persistDb).mockRejectedValueOnce(new Error("disk full"));
    await expect(addMore(monday, 1)).rejects.toThrow(/saving it failed/);
    const before = db.select().from(dailyPracticeQueue).all();
    const retried = await addMore(monday, 1, "2026-11-20T12:00:00Z");
    expect(retried.addedTuneIds).toEqual(["today"]);
    expect(db.select().from(dailyPracticeQueue).all()).toEqual(before);
  });
});
