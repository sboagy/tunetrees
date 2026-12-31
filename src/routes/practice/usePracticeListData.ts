/** Load rows for the selected queue and distinguish cached display data from a completed read. */
import {
  type Accessor,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type Resource,
} from "solid-js";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { filterRowsBySelectedTuneIds } from "@/lib/tune-sets/filter";
import type { ITuneOverview } from "../../components/grids/types";

export interface PracticeListDataProps {
  localDb: Accessor<SqliteDatabase | null>;
  userId: Accessor<string | null>;
  currentRepertoireId: Accessor<string | null>;
  practiceListStagedChanged: Accessor<number>;
  queueReady: Resource<true>;
  windowStart: Accessor<string | null>;
  showSubmitted: Accessor<boolean>;
  selectedTuneIds: Accessor<string[] | undefined>;
}

export interface PracticeListDataState {
  settled: Accessor<boolean>;
  practiceRows: Accessor<ITuneOverview[]>;
  filteredPracticeList: Accessor<ITuneOverview[]>;
  isQueueCompleted: Accessor<boolean>;
  practiceListLoading: Accessor<boolean>;
  practiceListError: Accessor<unknown>;
}

export function usePracticeListData(
  props: PracticeListDataProps
): PracticeListDataState {
  // Identity changes invalidate retained resource rows, even if a later reset
  // returns to the same repertoire or database reference.
  const generation = createMemo(() => ({
    db: props.localDb(),
    userId: props.userId(),
    repertoireId: props.currentRepertoireId(),
    windowStartUtc: props.windowStart(),
  }));
  const [practiceListData] = createResource(
    () => {
      const db = props.localDb();
      const resolvedUserId = props.userId();
      const repertoireId = props.currentRepertoireId();
      const version = props.practiceListStagedChanged();
      const initialized =
        props.queueReady.state === "ready" ||
        props.queueReady.state === "refreshing";
      const isQueueLoading = props.queueReady.loading;
      const windowStartUtc = props.windowStart();

      console.log(
        `[PracticePage] practiceListData deps: db=${!!db}, userId=${resolvedUserId}, repertoire=${repertoireId}, version=${version}, queueInit=${initialized}, queueLoading=${isQueueLoading}, window=${windowStartUtc}`
      );

      return windowStartUtc &&
        db &&
        resolvedUserId &&
        repertoireId &&
        initialized
        ? {
            generation: generation(),
            db,
            userId: resolvedUserId,
            repertoireId,
            version,
            queueReady: initialized,
            windowStartUtc,
          }
        : null;
    },
    async (params) => {
      if (!params) return undefined;
      const { getPracticeList } = await import("../../lib/db/queries/practice");
      console.log(
        `[PracticePage] Fetching practice list for repertoire ${params.repertoireId} (queueReady=${params.queueReady})`
      );
      const rows = await getPracticeList(
        params.db,
        params.userId,
        params.repertoireId,
        7,
        params.windowStartUtc
      );
      return { generation: params.generation, rows };
    }
  );

  const currentData = createMemo(() => {
    // Reading .latest on a rejected Solid resource throws into the tab boundary.
    if (practiceListData.error || props.queueReady.error) return undefined;
    const data = practiceListData.latest;
    return data?.generation === generation() ? data : undefined;
  });
  const practiceRows = createMemo<ITuneOverview[]>(
    () => currentData()?.rows ?? []
  );

  const [isQueueCompleted, setIsQueueCompleted] = createSignal(false);
  createEffect(() => {
    const data = practiceRows();
    if (!data || data.length === 0) {
      setIsQueueCompleted(false);
      return;
    }

    setIsQueueCompleted(data.every((tune) => !!tune.completed_at));
  });

  const filteredPracticeList = createMemo<ITuneOverview[]>(() => {
    const data = filterRowsBySelectedTuneIds(
      practiceRows(),
      props.selectedTuneIds()
    );
    const shouldShow = props.showSubmitted();

    console.log(
      `[PracticePage] Filtering practice list: ${data.length} total, showSubmitted=${shouldShow}`
    );

    const filtered = shouldShow
      ? data
      : data.filter(
          (tune) =>
            !tune.completed_at ||
            (!!tune.recall_eval && Number(tune.has_staged) === 1)
        );

    console.log(`[PracticePage] After filtering: ${filtered.length} tunes`);
    return filtered;
  });

  const practiceListLoading = createMemo(() => {
    const hasCachedRows = currentData() != null;
    return (
      (practiceListData.loading || props.queueReady.loading) && !hasCachedRows
    );
  });

  const practiceListError = createMemo(() => {
    return (
      practiceListData.error ||
      (props.queueReady.error
        ? "Practice queue failed to initialize."
        : undefined)
    );
  });

  return {
    settled: () => practiceListData.state === "ready" && !!currentData(),
    practiceRows,
    filteredPracticeList,
    isQueueCompleted,
    practiceListLoading,
    practiceListError,
  };
}
