import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ITuneOverview } from "@/components/grids/types";
import { usePracticeEvaluations } from "@/routes/practice/usePracticeEvaluations";

const { clearStagedEvaluationMock, stagePracticeEvaluationMock } = vi.hoisted(
  () => ({
    clearStagedEvaluationMock: vi.fn(),
    stagePracticeEvaluationMock: vi.fn(),
  })
);

vi.mock("solid-sonner", () => ({
  toast: {
    error: vi.fn(),
  },
}));

vi.mock("@/lib/goals/staging", () => ({
  clearGoalPracticeEvaluation: clearStagedEvaluationMock,
  stageGoalPracticeEvaluation: stagePracticeEvaluationMock,
}));

vi.mock("@/lib/goals/practice-session", () => ({
  readPracticeSession: () =>
    new Map([["tune-1", { queue: { id: "entry-1" } }]]),
}));

function makeTune(overrides: Partial<ITuneOverview> = {}): ITuneOverview {
  return {
    id: "tune-1",
    title: "Banish Misfortune",
    type: null,
    structure: null,
    mode: null,
    incipit: null,
    genre: null,
    composer: null,
    artist: null,
    id_foreign: null,
    primary_origin: null,
    release_year: null,
    private_for: null,
    deleted: 0,
    user_ref: "user-1",
    repertoire_id: "rep-1",
    instrument: null,
    learned: null,
    scheduled: 1,
    repertoire_deleted: null,
    latest_state: null,
    latest_practiced: null,
    latest_quality: null,
    latest_easiness: null,
    latest_difficulty: null,
    latest_stability: null,
    latest_interval: null,
    latest_step: null,
    latest_repetitions: null,
    latest_due: null,
    latest_backup_practiced: null,
    latest_goal: null,
    latest_technique: null,
    goal: "recall",
    purpose: null,
    note_private: null,
    note_public: null,
    recall_eval: null,
    bucket: 1,
    order_index: 0,
    completed_at: null,
    tags: null,
    notes: null,
    favorite_url: null,
    has_override: 0,
    has_staged: 0,
    ...overrides,
  };
}

describe("usePracticeEvaluations", () => {
  afterEach(() => {
    clearStagedEvaluationMock.mockReset();
    stagePracticeEvaluationMock.mockReset();
  });

  it("counts optimistic evaluations before the practice list refreshes", async () => {
    stagePracticeEvaluationMock.mockResolvedValue({ status: "staged" });

    const tune = makeTune();
    const [practiceListData] = createSignal<ITuneOverview[]>([tune]);
    const [filteredPracticeList] = createSignal<ITuneOverview[]>([tune]);

    const db = {
      select: () => ({
        from: () => ({ where: () => ({ get: () => ({ goal: "recall" }) }) }),
      }),
    };
    const state = createRoot((dispose) => {
      const hook = usePracticeEvaluations({
        localDb: () => db as never,
        getUserId: async () => "user-1",
        currentRepertoireId: () => "rep-1",
        practiceListData,
        filteredPracticeList,
        userId: () => "user-1",
        windowStart: () => "2026-11-18T00:00:00Z",
        incrementPracticeListStagedChanged: () => undefined,
        suppressNextViewRefresh: () => undefined,
      });

      return { ...hook, dispose };
    });

    expect(state.evaluationsCount()).toBe(0);

    await state.handleRecallEvalChange(tune.id, "good");

    expect(stagePracticeEvaluationMock).toHaveBeenCalledOnce();
    expect(state.evaluations()[tune.id]).toBe("good");
    expect(state.evaluationsCount()).toBe(1);

    state.dispose();
  });

  it("delegates current goal resolution to the goal staging boundary", async () => {
    stagePracticeEvaluationMock.mockResolvedValue({ status: "staged" });
    const tune = makeTune({ goal: "fluency" });
    // A goal change has reached SQLite, but the overview has not refreshed.
    const db = {
      select: () => ({
        from: () => ({ where: () => ({ get: () => ({ goal: null }) }) }),
      }),
    };
    const state = createRoot((dispose) => ({
      ...usePracticeEvaluations({
        localDb: () => db as never,
        getUserId: async () => "user-1",
        currentRepertoireId: () => "rep-1",
        practiceListData: () => [tune],
        filteredPracticeList: () => [tune],
        userId: () => "user-1",
        windowStart: () => "2026-11-18T00:00:00Z",
        incrementPracticeListStagedChanged: () => undefined,
        suppressNextViewRefresh: () => undefined,
      }),
      dispose,
    }));

    await state.handleRecallEvalChange(tune.id, "good");

    expect(stagePracticeEvaluationMock).toHaveBeenCalledWith(
      db,
      {
        userId: "user-1",
        repertoireId: "rep-1",
        tuneId: tune.id,
        queueEntryId: "entry-1",
        evaluationId: "good",
        practiced: expect.any(Date),
      },
      expect.any(Function)
    );
    state.dispose();
  });

  it("lets a local clear override stale staged rows until the list catches up", async () => {
    clearStagedEvaluationMock.mockResolvedValue(undefined);

    const stagedTune = makeTune({
      has_staged: 1,
      recall_eval: "good",
    });
    const [practiceListData] = createSignal<ITuneOverview[]>([stagedTune]);
    const [filteredPracticeList] = createSignal<ITuneOverview[]>([stagedTune]);

    const db = {
      select: () => ({
        from: () => ({ where: () => ({ get: () => ({ goal: "recall" }) }) }),
      }),
    };
    const state = createRoot((dispose) => {
      const hook = usePracticeEvaluations({
        localDb: () => db as never,
        getUserId: async () => "user-1",
        currentRepertoireId: () => "rep-1",
        practiceListData,
        filteredPracticeList,
        userId: () => "user-1",
        windowStart: () => "2026-11-18T00:00:00Z",
        incrementPracticeListStagedChanged: () => undefined,
        suppressNextViewRefresh: () => undefined,
      });

      return { ...hook, dispose };
    });

    await Promise.resolve();

    expect(state.evaluationsCount()).toBe(1);

    await state.handleRecallEvalChange(stagedTune.id, "");

    expect(state.evaluations()[stagedTune.id]).toBe("");
    expect(state.evaluationsCount()).toBe(0);

    state.dispose();
  });
});
