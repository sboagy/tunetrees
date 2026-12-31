import { describe, expect, it } from "vitest";
import type { PracticeRecord } from "../db/types";
import { getBuiltInGoals } from "./builtins";
import { calculateGoalPractice, type GoalPracticeInput } from "./calculate";
import { canonicalJson } from "./config";
import { effectiveFsrsMaximum } from "./fsrs";
import { readPracticeState } from "./practice-state";

function options(name = "recall"): GoalPracticeInput {
  const goal = getBuiltInGoals().find((entry) => entry.name === name);
  if (!goal) throw new Error("Missing goal fixture");
  return {
    repertoireId: "repertoire",
    tuneId: "tune",
    goalId: goal.id,
    goalLabel: goal.displayName,
    config: goal.config,
    evaluationId: goal.config.evaluations[2].id,
    practiced: new Date("2026-11-16T12:00:00.987Z"),
    goalTuneCount: 100,
    predecessor: null,
    legacyGoalId: getBuiltInGoals()[0].id,
  };
}
function legacy(status = 2): PracticeRecord {
  return {
    id: "event",
    repertoireRef: "repertoire",
    tuneRef: "tune",
    practiced: "2026-11-11T12:00:00.000Z",
    due: "2026-11-14T12:00:00.000Z",
    quality: 3,
    stability: 12,
    difficulty: 5,
    state: status,
    repetitions: 10,
    lapses: 2,
    elapsedDays: 3,
    interval: 3,
    step: null,
    easiness: null,
    backupPracticed: null,
    goal: "recall",
    technique: null,
    goalId: null,
    evaluationId: null,
    evaluationSnapshot: null,
    schedulerId: null,
    schedulerVersion: null,
    schedulerState: null,
    intervalDays: null,
    syncVersion: 1,
    lastModifiedAt: "2026-11-11T12:00:00.000Z",
    deviceId: null,
  };
}
describe("goal-selected calculations with JSON state", () => {
  it.each([1, 3])(
    "caps Easy graduation from legacy state %i",
    async (status) => {
      const input = options();
      input.predecessor = legacy(status);
      input.evaluationId = input.config.evaluations[3].id;
      const result = await calculateGoalPractice(input);
      // The deprecated API returned 36 days here despite the 30-day maximum.
      expect(result.intervalDays).toBe(30);
      expect(result.due).toBe("2026-12-16T12:00:00.000Z");
      expect(JSON.parse(result.schedulerState).scheduledDays).toBe(30);
    }
  );
  it("continues equivalently from normalized legacy and matching JSON despite stale columns", async () => {
    const input = { ...options(), predecessor: legacy() };
    const decoded = readPracticeState(input.predecessor, input.legacyGoalId);
    if (decoded.kind !== "fsrs6") throw new Error("Expected legacy FSRS");
    const fromLegacy = await calculateGoalPractice(input);
    const fromJson = await calculateGoalPractice({
      ...input,
      predecessor: {
        ...legacy(),
        goalId: input.goalId,
        schedulerId: "builtin:fsrs6",
        schedulerVersion: 1,
        schedulerState: canonicalJson(decoded.state),
        stability: 999,
        repetitions: 999,
      },
    });
    expect(fromJson.schedulerState).toBe(fromLegacy.schedulerState);
    expect(fromJson.due).toBe(fromLegacy.due);
  });
  it.each([{}, { allowSameDayReviews: false }])(
    "preserves the next-day floor with %j",
    async (setting) => {
      const input = options();
      if (input.config.scheduler.id !== "builtin:fsrs6")
        throw new Error("Expected FSRS");
      input.config.scheduler = { ...input.config.scheduler, ...setting };
      const result = await calculateGoalPractice(input);
      expect(result.due).toBe("2026-11-17T13:00:00.000Z");
      expect(result.intervalDays).toBe(25 / 24);
      expect(JSON.parse(result.schedulerState).learningSteps).toBe(1);
    }
  );
  it("persists learning progress across same-day reviews", async () => {
    const input = options();
    if (input.config.scheduler.id !== "builtin:fsrs6")
      throw new Error("Expected FSRS");
    input.config.scheduler.allowSameDayReviews = true;
    const first = await calculateGoalPractice(input); // Good advances to the second learning step.
    expect(first.due).toBe("2026-11-16T12:10:00.000Z");
    expect(JSON.parse(first.schedulerState).learningSteps).toBe(1);
    const second = await calculateGoalPractice({
      ...input,
      practiced: new Date(first.due),
      predecessor: { ...legacy(), ...first },
    });
    expect(JSON.parse(second.schedulerState).status).toBe(2); // Graduates instead of repeating step zero.
    expect(second.continued).toBe(true);
  });
  it("never runs hidden FSRS or invents numeric ratings for ladder choices", async () => {
    const input = options("fluency");
    const result = await calculateGoalPractice({
      ...input,
      predecessor: legacy(),
    });
    expect(JSON.parse(result.schedulerState)).toMatchObject({
      version: 1,
      ladderIndex: 0,
    });
    expect(result.compatibility).toMatchObject({
      stability: null,
      difficulty: null,
      quality: null,
      repetitions: null,
    });
    expect(result.continued).toBe(false);
  });
  it("starts fresh on Recall after a submitted Fluency event", async () => {
    const fluent = await calculateGoalPractice(options("fluency"));
    const fresh = await calculateGoalPractice(options());
    const result = await calculateGoalPractice({
      ...options(),
      predecessor: { ...legacy(), ...fluent },
    });
    expect(result.schedulerState).toBe(fresh.schedulerState);
    expect(result.continued).toBe(false);
  });
  it("starts fresh between two goals using FSRS", async () => {
    const first = await calculateGoalPractice(options());
    const result = await calculateGoalPractice({
      ...options(),
      goalId: "custom-fsrs",
      predecessor: { ...legacy(), ...first },
    });
    expect(result.continued).toBe(false);
  });
  it("explains a fresh start when legacy Recall used a custom plugin", async () => {
    const result = await calculateGoalPractice({
      ...options(),
      predecessor: { ...legacy(), technique: "custom-plugin" },
    });
    expect(result.continued).toBe(false);
    expect(result.limitations).toEqual([
      "Legacy scheduler state cannot be inferred",
    ]);
  });
  it("does not fall back to typed FSRS fields for corrupt JSON", async () => {
    await expect(
      calculateGoalPractice({
        ...options(),
        predecessor: {
          ...legacy(),
          goalId: options().goalId,
          schedulerId: "builtin:fsrs6",
          schedulerVersion: 1,
          schedulerState: "{}",
        },
      })
    ).rejects.toThrow(/version/);
  });
  it("retains fractional times and snapshots the evaluation meaning", async () => {
    const input = options("initial_learn");
    input.evaluationId = "cannot_play";
    const result = await calculateGoalPractice(input);
    expect(result.intervalDays).toBe(0.1);
    expect(result.due).toBe("2026-11-16T14:24:00.000Z");
    input.config.evaluations[0].label = "Renamed";
    expect(JSON.parse(result.evaluationSnapshot).choiceLabel).toBe(
      "Incomplete"
    );
  });
  it("rejects an unknown choice instead of mapping it to Good", async () => {
    await expect(
      calculateGoalPractice({ ...options(), evaluationId: "missing" })
    ).rejects.toThrow(/valid/);
  });
  it("uses the explicit FSRS cap for Unlimited", () => {
    const input = options();
    input.config.daily.maximum = 0;
    expect(effectiveFsrsMaximum(input.config, 1)).toBe(36500);
  });
  it("uses the smaller explicit cap", () => {
    const input = options();
    if (input.config.scheduler.id !== "builtin:fsrs6")
      throw new Error("Expected FSRS");
    input.config.scheduler.maximumIntervalDays = 5;
    expect(effectiveFsrsMaximum(input.config, 100)).toBe(5);
  });
  it.each([
    [1, 15],
    [100, 30],
    [500, 120],
  ])("caps the population %i at %i days", (population, cap) => {
    expect(effectiveFsrsMaximum(options().config, population)).toBe(cap);
  });
});

describe("per-tune FSRS fuzz identity", () => {
  const tunes = Array.from({ length: 40 }, (_, index) => `tune-${index}`);
  // Every tune has the same memory state and review count.
  function review(tuneId: string, fuzz = true) {
    const input = { ...options(), tuneId, predecessor: legacy() };
    if (input.config.scheduler.id !== "builtin:fsrs6")
      throw new Error("Expected FSRS");
    input.config.scheduler.fuzz = fuzz;
    return input;
  }
  const firstReview = (tuneId: string, evaluationId = "easy") => ({
    ...review(tuneId),
    evaluationId,
    predecessor: null,
  });
  const capped = (tuneId: string) => ({
    ...review(tuneId),
    goalTuneCount: 50,
    predecessor: { ...legacy(), stability: 100 },
  });
  const scheduleAll = (input: (tuneId: string) => GoalPracticeInput) =>
    Promise.all(tunes.map((tune) => calculateGoalPractice(input(tune))));

  it.each([
    ["first review", firstReview, 6, 10],
    ["later review", review, 22, 28],
    ["capped review", capped, 9, 15],
  ])(
    "repeats and spreads each %s within its bounds",
    async (_label, input, minimum, maximum) => {
      const results = await scheduleAll(input);
      expect(await scheduleAll(input)).toEqual(results);
      const days = results.map(
        (result) => JSON.parse(result.schedulerState).scheduledDays
      );
      expect(new Set(days).size).toBeGreaterThan(1);
      expect(Math.min(...days)).toBeGreaterThanOrEqual(minimum);
      expect(Math.max(...days)).toBeLessThanOrEqual(maximum);
    }
  );
  it("derives the same dates from the same persisted keys everywhere", async () => {
    // Fixed expectations: a reload or another device must reproduce them.
    expect((await calculateGoalPractice(review("tune-0"))).due).toBe(
      "2026-12-14T12:00:00.000Z"
    );
    expect((await calculateGoalPractice(review("tune-2"))).due).toBe(
      "2026-12-13T12:00:00.000Z"
    );
  });
  it("seeds the same tune separately in each repertoire", async () => {
    const results = await scheduleAll((repertoireId) => ({
      ...review("tune"),
      repertoireId,
    }));
    expect(new Set(results.map((result) => result.due)).size).toBeGreaterThan(
      1
    );
  });
  it("ignores tune identity when fuzz is off", async () => {
    const results = await scheduleAll((tune) => review(tune, false));
    expect(new Set(results.map((result) => result.due))).toEqual(
      new Set(["2026-12-11T12:00:00.000Z"])
    );
  });
  // The next-day minimum alone could hide a fuzzed learning step.
  it.each([
    ["with the next-day minimum", false, "2026-11-17T13:00:00.000Z"],
    ["with same-day reviews", true, "2026-11-16T12:10:00.000Z"],
  ])("does not fuzz learning steps %s", async (_label, sameDay, due) => {
    const results = await scheduleAll((tune) => {
      const input = firstReview(tune, "good");
      if (input.config.scheduler.id !== "builtin:fsrs6")
        throw new Error("Expected FSRS");
      input.config.scheduler.allowSameDayReviews = sameDay;
      return input;
    });
    expect(new Set(results.map((result) => result.due))).toEqual(
      new Set([due])
    );
    for (const result of results)
      expect(JSON.parse(result.schedulerState)).toMatchObject({
        learningSteps: 1,
        scheduledDays: 0,
        status: 1,
      });
  });
});
