/** Bind the normal practice list, draft and Submit controllers to a fixed repertoire/window. */
import { sql } from "drizzle-orm";
import { createMemo, type Resource } from "solid-js";
import { useAuth } from "../../lib/auth/AuthContext";
import type { ITuneOverview } from "../../lib/db/view-types";
import type { InstrumentQueue } from "../../lib/goals/combined-queue";
import { readGoalRepertoireSnapshot } from "../../lib/goals/resolve";
import { normalizePracticeTimestamp } from "../../lib/utils/practice-history";
import { usePracticeEvaluations } from "./usePracticeEvaluations";
import { usePracticeListData } from "./usePracticeListData";
import { usePracticeSubmit } from "./usePracticeSubmit";

export function useInstrumentQueue(
  queue: InstrumentQueue,
  owner: string,
  queueReady: Resource<true>,
  current: () => boolean,
  blocked: () => boolean
) {
  const {
    localDb,
    incrementPracticeListStagedChanged,
    practiceListStagedChanged,
    repertoireListChanged,
    remoteSyncDownCompletionVersion,
    suppressNextViewRefresh,
    syncPracticeScope,
  } = useAuth();
  const userId = () => (current() ? owner : null);
  const windowStart = () =>
    normalizePracticeTimestamp(queue.window.windowStartUtc);
  const base = {
    localDb,
    userId,
    currentRepertoireId: () => queue.repertoireId,
    getUserId: async () => userId(),
    incrementPracticeListStagedChanged,
  };
  const list = usePracticeListData({
    ...base,
    queueReady,
    windowStart,
    practiceListStagedChanged,
    showSubmitted: () => true,
    selectedTuneIds: () => undefined,
  });
  const settingsVersion = () =>
    `${repertoireListChanged()}:${remoteSyncDownCompletionVersion()}`;
  const members = createMemo(() => {
    settingsVersion();
    practiceListStagedChanged();
    const db = localDb();
    if (!db || !current()) return;
    try {
      const snapshot = readGoalRepertoireSnapshot(
        db,
        owner,
        queue.repertoireId
      );
      const assignments = new Map(
        snapshot.members.map((m) => [m.assignment.tuneRef, m.assignment])
      );
      return { snapshot, assignments };
    } catch {
      return undefined;
    }
  });
  function definition(id: string) {
    const info = members(),
      assignment = info?.assignments.get(id);
    return assignment && info
      ? info.snapshot.resolveAssignment(assignment)
      : undefined;
  }
  const ratings = usePracticeEvaluations({
    ...base,
    windowStart,
    settingsVersion,
    unqueuedDefinition: definition,
    practiceListData: list.practiceRows,
    filteredPracticeList: list.filteredPracticeList,
    isSubmitting: blocked,
    suppressNextViewRefresh,
  });
  const submit = usePracticeSubmit({
    ...base,
    evaluationsCount: ratings.evaluationsCount,
    selectedWindow: () => queue.window,
    destination: () => queue.window,
    captureQueueSelection: () => current,
    isStaging: ratings.isStaging,
    hasEvaluationErrors: ratings.hasEvaluationErrors,
    onSubmittingChange: () => {},
    prepareClearEvaluations: ratings.prepareClearEvaluations,
    syncPracticeScope,
  });
  const byTune = createMemo(
    () => new Map(list.practiceRows().map((row) => [row.id, row]))
  );
  function inspect(id: string) {
    const db = localDb();
    if (!db || !current() || !members()?.assignments.has(id)) return;
    return db.get<ITuneOverview>(sql`SELECT * FROM practice_list_staged
      WHERE user_ref=${owner} AND repertoire_id=${queue.repertoireId} AND id=${id}
        AND deleted=0 AND repertoire_deleted=0`);
  }
  return {
    ...queue,
    ratings,
    list,
    submit,
    byTune,
    members,
    inspect,
    definition,
  };
}
