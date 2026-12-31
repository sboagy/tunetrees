/** Display one row per tune while each repertoire retains its own queue, ratings and Submit recovery. */

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  type Resource,
  Show,
  untrack,
} from "solid-js";
import { toast } from "solid-sonner";
import { TunesGridScheduled } from "../../components/grids/TunesGridScheduled";
import type { ITuneOverview } from "../../components/grids/types";
import { AddTunesDialog } from "../../components/practice/AddTunesDialog";
import { FlashcardView } from "../../components/practice/FlashcardView";
import {
  InstrumentChoices,
  type InstrumentState,
} from "../../components/practice/InstrumentChoices";
import {
  type CombinedPracticeControls,
  PracticeControlBanner,
  type PracticeControlBannerProps,
} from "../../components/practice/PracticeControlBanner";
import { PracticeSubmitRecovery } from "../../components/practice/PracticeSubmitRecovery";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { useAuth } from "../../lib/auth/AuthContext";
import { addTunesToRepertoireBulk } from "../../lib/db/queries/repertoires";
import { updateRepertoireTuneFields } from "../../lib/db/queries/tune-user-data";
import {
  buildCombinedQueue,
  checkDestination,
  defaultCombinedLimit,
  type TunePlan,
} from "../../lib/goals/combined-queue";
import { readGoalCommitItems } from "../../lib/goals/commit";
import {
  hasPendingGoalQueueSave,
  retryGoalQueueSave,
  runGoalQueueCommand,
} from "../../lib/goals/queue-commands";
import { readGoalRepertoireSnapshot } from "../../lib/goals/resolve";
import { stageGoalPracticeEvaluation } from "../../lib/goals/staging";
import { filterRowsBySelectedTuneIds } from "../../lib/tune-sets/filter";
import {
  type CombinedSession,
  readShortName,
  saveShortName,
} from "../../lib/utils/combined-queue-storage";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { deviceTimeZone } from "../../lib/utils/practice-day";
import { useInstrumentQueue } from "./useInstrumentQueue";

type Channel = ReturnType<typeof useInstrumentQueue>;
type Addition = {
  queue: Channel;
  row: ITuneOverview;
};

type Session = Pick<CombinedSession, "queues"> & Partial<CombinedSession>;
interface WorkspaceProps extends PracticeControlBannerProps {
  session?: Session;
  onSave?: (session: CombinedSession) => void;
  userId: string;
  queueReady: Resource<true>;
  paused: boolean;
  onTuneSelect: (tune: ITuneOverview) => void;
  selectedTuneIds?: string[];
  onTableReady?: (
    table: NonNullable<PracticeControlBannerProps["table"]>
  ) => void;
}

/** The picker and toolbar outlive both grids. Only the combined queue controllers
 * are recreated when the selected combination changes. */
export function PracticeWorkspace(props: WorkspaceProps) {
  const [controls, bind] = createSignal<CombinedPracticeControls>();
  return (
    <>
      <PracticeControlBanner {...props} combined={controls()} />
      <Show when={props.session} keyed>
        {(session) => (
          <CombinedPractice {...session} workspace={props} bind={bind} />
        )}
      </Show>
    </>
  );
}

function CombinedPractice(
  props: Session & {
    workspace: WorkspaceProps;
    bind: (controls?: CombinedPracticeControls) => void;
  }
) {
  const workspace = props.workspace;
  const {
    localDb,
    userIdInt,
    user,
    incrementPracticeListStagedChanged: refresh,
    incrementRepertoireListChanged,
  } = useAuth();
  const owner = workspace.userId,
    db = localDb()!;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const current = () =>
    !disposed && db === localDb() && (userIdInt() ?? user()?.id) === owner;
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal("");
  const [addition, setAddition] = createSignal<Addition>();
  const [adding, setAdding] = createSignal(false);
  const [activeIds, setActiveIds] = createSignal<TunePlan>(
    props.choices ?? new Map()
  );
  const blocked = () => workspace.paused || busy() || !current();
  const queues = props.queues.map((q) =>
    useInstrumentQueue(q, owner, workspace.queueReady, current, blocked)
  );
  const [plan, setPlan] = createSignal(props.plan);
  const [limit, setLimit] = createSignal(props.limit ?? defaultCombinedLimit);
  const [announcement, announce] = createSignal("");
  const loading = () => queues.some((q) => q.list.practiceListLoading());
  const failed = () =>
    queues.some((q) => q.list.practiceListError() || !q.members());
  const staging = () => queues.some((q) => q.ratings.isStaging());
  const errors = () => queues.some((q) => q.ratings.hasEvaluationErrors());
  const disabled = () => blocked() || loading() || failed() || staging();
  const count = () =>
    queues.reduce((n, q) => n + q.ratings.evaluationsCount(), 0);
  const sources = createMemo(() =>
    queues.map((q) => ({
      ...q,
      rows: q.list.practiceRows(),
      removed: q.ratings.forgetRemoved,
    }))
  );
  const find = (rep: string) => queues.find((q) => q.repertoireId === rep);
  // The plan fixes presentation order. A staged rating arriving after Start must
  // remain reviewable even when its tune was outside the original selection.
  const visiblePlan = createMemo(() => {
    const saved = plan();
    const visible: TunePlan = new Map();
    for (const [id, rep] of saved ?? []) {
      const source = find(rep)?.byTune().has(id)
        ? rep
        : queues.find((q) => q.byTune().has(id))?.repertoireId;
      if (source) visible.set(id, source);
    }
    for (const q of queues) {
      for (const row of q.list.practiceRows()) {
        if (
          !visible.has(row.id) &&
          (!saved ||
            (row.has_staged && row.recall_eval) ||
            q.ratings.evaluations()[row.id])
        )
          visible.set(row.id, q.repertoireId);
      }
    }
    return visible;
  });
  // Wait for all list reads before persisting the result of Add More or removal.
  createEffect(() => {
    if (
      !workspace.onSave ||
      !current() ||
      busy() ||
      failed() ||
      workspace.queueReady.state !== "ready" ||
      queues.some((q) => !q.list.settled())
    )
      return;
    const snapshot = {
      queues,
      plan: visiblePlan(),
      choices: activeIds(),
      limit: limit(),
      preferred: props.preferred ?? queues[0].repertoireId,
    };
    untrack(() => workspace.onSave?.(snapshot));
  });
  const active = (id: string) => {
    const chosen = find(activeIds().get(id) ?? "");
    if (
      chosen &&
      (chosen.byTune().has(id) || chosen.members()?.assignments.has(id))
    )
      return chosen;
    return find(visiblePlan().get(id) ?? "") ?? queues[0];
  };
  const rows = createMemo(() => {
    const result: ITuneOverview[] = [];
    for (const [id, rep] of visiblePlan()) {
      const q = active(id);
      const row =
        q.byTune().get(id) ?? q.inspect(id) ?? find(rep)?.byTune().get(id);
      if (row) result.push(row);
    }
    return result;
  });
  const byId = createMemo(() => new Map(rows().map((row) => [row.id, row])));
  const progress = createMemo(() => {
    const completed = new Set<string>();
    let submitted = 0;
    for (const q of queues)
      for (const row of q.list.practiceRows()) {
        if (visiblePlan().has(row.id) && row.completed_at) {
          completed.add(row.id);
          submitted++;
        }
      }
    const pending = count() ? ` · ${count()} pending` : "";
    return `${completed.size} of ${visiblePlan().size} tunes practiced · ${submitted} evaluation${submitted === 1 ? "" : "s"} submitted${pending}`;
  });
  const overrides = createMemo(() => {
    const values: Record<string, string> = {};
    for (const row of rows()) {
      const evaluation = active(row.id).ratings.evaluations()[row.id];
      if (evaluation !== undefined) values[row.id] = evaluation;
    }
    return values;
  });
  const state = (id: string, queue: Channel): InstrumentState => {
    if (!queue.byTune().has(id))
      return queue.members()?.assignments.has(id)
        ? "Available"
        : "Add to repertoire";
    if (queue.ratings.evaluations()[id]) return "Set";
    return queue.ratings.getEvaluationModel(id).completed
      ? "Submitted"
      : "Not set";
  };
  const activate = (id: string, q: Channel) =>
    setActiveIds((prev) => new Map(prev).set(id, q.repertoireId));
  function choose(id: string, rep: string) {
    const queue = find(rep),
      row = byId().get(id);
    if (!queue || !row || disabled()) return;
    setProblem("");
    if (queue.byTune().has(id) || queue.members()?.assignments.has(id)) {
      activate(id, queue);
      announce(`${row.title} · ${queue.label} selected`);
      return;
    }
    setAddition({ queue, row });
  }
  function report(error: unknown) {
    if (current())
      setProblem(
        error instanceof Error
          ? error.message
          : "Practice changed. Review the queues and try again."
      );
  }
  async function join({ queue, row }: Addition) {
    if (disabled()) return;
    setBusy(true);
    try {
      await addTunesToRepertoireBulk(db, queue.repertoireId, [row.id], owner);
      if (!current()) return;
      incrementRepertoireListChanged();
      activate(row.id, queue);
      toast.success(
        `${row.title} added to ${queue.label}. Choose a rating when ready.`
      );
    } catch (error) {
      report(error);
    } finally {
      setAddition(undefined);
      if (current()) refresh();
      setBusy(false);
    }
  }
  async function rate(id: string, evaluationId: string) {
    const queue = active(id),
      row = byId().get(id);
    if (!row || blocked()) return;
    if (queue.byTune().has(id))
      return queue.ratings.handleRecallEvalChange(id, evaluationId);
    if (!evaluationId || disabled()) return;
    const repertoireId = queue.repertoireId;
    setBusy(true);
    setProblem("");
    try {
      const definition = JSON.stringify(queue.definition(id));
      const checkGoal = () => {
        const snapshot = readGoalRepertoireSnapshot(db, owner, repertoireId);
        const assignment = snapshot.members.find(
          (m) => m.assignment.tuneRef === row.id
        )?.assignment;
        if (
          !assignment ||
          JSON.stringify(snapshot.resolveAssignment(assignment)) !== definition
        )
          throw new Error(
            "The goal changed. Review the new choices before rating this tune."
          );
      };
      const valid = () => current() && !workspace.paused;
      const result = await runGoalQueueCommand(
        db,
        {
          userId: owner,
          repertoireId,
          window: queue.window,
          practiceDate: new Date(),
        },
        { kind: "manual", tuneIds: [row.id] },
        () => {
          if (!valid()) return false;
          checkDestination(db, owner, queue);
          checkGoal();
          return true;
        }
      );
      if (!valid()) return;
      const entry = result.rows.find((r) => r.tuneRef === row.id);
      if (!entry)
        throw new Error(
          "This tune may be in another queue for this date. Check the saved queues."
        );
      queue.unstarted = false;
      if (!entry.completedAt && result.addedTuneIds.includes(row.id)) {
        checkGoal();
        if (
          readGoalCommitItems(db, {
            userId: owner,
            repertoireId,
            windowStart: queue.window.windowStartUtc,
          }).some((item) => item.queueRowId === entry.id)
        )
          throw new Error(
            "A rating arrived for this entry. Review it before replacing it."
          );
        const result = await stageGoalPracticeEvaluation(
          db,
          {
            userId: owner,
            repertoireId,
            tuneId: row.id,
            queueEntryId: entry.id,
            evaluationId,
            practiced: new Date(),
          },
          valid
        );
        if (result.status !== "staged")
          throw new Error(
            "The queue changed. Review the tune and choose its rating again."
          );
      } else
        throw new Error(
          "An entry already exists. Review it before rating again."
        );
      announce(`${row.title} · ${queue.label} rating set`);
    } catch (error) {
      report(error);
    } finally {
      if (current()) refresh();
      setBusy(false);
    }
  }

  // Capture all participating drafts before the first asynchronous commit.
  // A subsequent queue must never silently submit a newly arrived rating.
  async function submit() {
    if (disabled() || errors()) return;
    setBusy(true);
    setProblem("");
    let done = 0;
    const capture = (q: Channel) => {
      const items = readGoalCommitItems(db, {
        userId: owner,
        repertoireId: q.repertoireId,
        windowStart: q.window.windowStartUtc,
      });
      if (items.some((item) => !visiblePlan().has(item.draft.tuneId)))
        throw new Error(
          "A rating arrived outside this list. Reopen the combined queue before submitting."
        );
      return JSON.stringify(items);
    };
    try {
      const batches = queues
        .filter(
          (q) => q.ratings.evaluationsCount() || q.submit.hasUnsavedSubmission()
        )
        .map((q) => ({ q, snapshot: capture(q) }));
      for (const { q, snapshot } of batches) {
        if (!current() || workspace.paused) return;
        if (capture(q) !== snapshot)
          throw new Error(
            `${q.label} changed. Review the current ratings before submitting.`
          );
        await q.submit.handleSubmitEvaluations();
        if (!current()) return;
        if (q.submit.submitError()) {
          setProblem(
            `${done} of ${batches.length} queues submitted. Review ${q.label} before retrying.`
          );
          return;
        }
        done++;
      }
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  async function updateSchedule(id: string, scheduled: string | null) {
    if (disabled()) return;
    setBusy(true);
    try {
      await updateRepertoireTuneFields(db, active(id).repertoireId, id, {
        scheduled,
      });
      if (current()) refresh();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  async function changeQueue(count?: number) {
    if (disabled() || errors()) return;
    setAdding(false);
    setBusy(true);
    setProblem("");
    try {
      const prior = visiblePlan();
      const more = count !== undefined;
      const target = more ? prior.size + count : limit();
      const keep = more
        ? prior
        : new Map(
            [...prior].filter(([id]) =>
              queues.some(
                (q) =>
                  q.byTune().get(id)?.completed_at ||
                  q.ratings.evaluations()[id]
              )
            )
          );
      for (const q of queues) checkDestination(db, owner, q);
      const showPlan = (result: Pick<CombinedSession, "queues" | "plan">) => {
        for (const q of result.queues)
          find(q.repertoireId)!.unstarted = q.unstarted;
        setPlan(result.plan);
        setLimit(target);
      };
      const result = await buildCombinedQueue(db, {
        userId: owner,
        instruments: queues,
        date: getPracticeDate(),
        zone: deviceTimeZone(),
        current: () => current() && !workspace.paused,
        limit: target,
        preferred: props.preferred,
        operation: more ? "more" : "refresh",
        keep,
        onMoreSaveFailure: showPlan,
      });
      if (!current()) return;
      showPlan(result);
      toast.success(
        more
          ? `${result.plan.size - prior.size} tunes added.`
          : "Combined queue refreshed."
      );
    } catch (error) {
      report(error);
      if (count === undefined) throw error;
    } finally {
      if (current()) refresh();
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      await retryGoalQueueSave(db, owner, current);
      setProblem("");
      refresh();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }
  const names = queues.map(({ label, repertoireId }) => {
    const [value, setValue] = createSignal(readShortName(owner, repertoireId));
    return {
      label,
      repertoireId,
      value,
      get shortName() {
        return value().trim() || label;
      },
      edit(name: string) {
        setValue(name);
        saveShortName(owner, repertoireId, name);
      },
    };
  });
  const renderInstrument = (id: string) => (
    <InstrumentChoices
      options={names}
      active={active(id).repertoireId}
      title={byId().get(id)?.title ?? "Tune"}
      disabled={disabled()}
      state={(rep) => state(id, find(rep)!)}
      rating={(rep) => {
        const q = find(rep)!;
        if (!q.byTune().has(id)) return;
        const model = q.ratings.getEvaluationModel(id);
        const value = q.ratings.evaluations()[id];
        return model.completed
          ? model.submittedLabel
          : model.choices.find((c) => c.id === value)?.label;
      }}
      select={(rep) => choose(id, rep)}
    />
  );

  // A tune counts once. Show a pending rating even if another instrument is complete.
  const status = createMemo(
    () =>
      new Map(
        rows().map((row) => {
          const rating = queues
            .map((q) => q.ratings.evaluations()[row.id])
            .find(Boolean);
          const completed = queues
            .map((q) => q.byTune().get(row.id)?.completed_at)
            .find(Boolean);
          return [
            row.id,
            {
              title: row.title,
              completed_at: completed,
              has_staged: rating ? 1 : 0,
              recall_eval: rating ?? null,
            },
          ] as const;
        })
      )
  );
  const filtered = createMemo(() =>
    filterRowsBySelectedTuneIds(rows(), workspace.selectedTuneIds).filter(
      (row) => {
        const state = status().get(row.id);
        return (
          workspace.showSubmitted !== false ||
          !state?.completed_at ||
          !!state.has_staged
        );
      }
    )
  );
  const retrySubmit = () => queues.some((q) => q.submit.hasUnsavedSubmission());
  onMount(() =>
    props.bind({
      date: queues[0].window.queueDate,
      get preview() {
        return {
          rows: [...status().values()],
          loading: loading(),
          failed: failed(),
          missing: false,
        };
      },
      get ratings() {
        return count();
      },
      get unrated() {
        return [...status().values()].filter(
          (row) => !row.completed_at && !row.has_staged
        ).length;
      },
      get blocked() {
        return disabled() || errors();
      },
      get navigationLocked() {
        return busy() || staging() || errors() || retrySubmit();
      },
      get retrySubmit() {
        return retrySubmit();
      },
      submit,
      add: () => setAdding(true),
      refresh: () => changeQueue(),
    })
  );
  onCleanup(() => props.bind(undefined));
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <output class="sr-only">{announcement()}</output>
      <details class="max-h-[35dvh] overflow-y-auto border-b border-border px-3 py-1 text-sm">
        <summary class="cursor-pointer truncate py-1">
          Instruments · {names.map((q) => q.shortName).join(", ")}
        </summary>
        <p>+ Add to repertoire · ● Pending · ✓ Submitted</p>
        <p>
          Choose an instrument in the dropdown to change the goal, rating or pin
          for that repertoire. Submit a rating on any one instrument to complete
          the tune. Additional ratings are optional.
        </p>
        <fieldset class="my-2 flex flex-wrap gap-x-4 gap-y-2">
          <legend class="mb-1 font-medium">Short Names · This device</legend>
          <For each={names}>
            {(item) => (
              <label class="flex min-w-0 flex-col gap-1">
                <span class="wrap-anywhere">{item.label}</span>
                <input
                  type="text"
                  aria-label={`Short name for ${item.label}`}
                  placeholder={item.label}
                  value={item.value()}
                  class="min-h-11 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm"
                  onInput={(event) => item.edit(event.currentTarget.value)}
                />
              </label>
            )}
          </For>
        </fieldset>
        <p class="mb-2 text-muted-foreground">
          Changes save automatically. Leave a field blank to use the full name.
        </p>
      </details>
      <Show when={workspace.paused}>
        <p role="alert">
          Practice changes are paused. Select a single repertoire queue for sync
          help.
        </p>
      </Show>
      <Show when={failed()}>
        <p role="alert">
          Could not load every queue. Reopen the list in the queue picker to
          retry.
        </p>
      </Show>
      <Show when={errors()}>
        <p role="alert">Review failed ratings before submitting.</p>
      </Show>
      <Show when={problem()}>
        <div role="alert">
          {problem()}
          <Show when={hasPendingGoalQueueSave(db, owner)}>
            <Button variant="outline" onClick={() => void save()}>
              Retry Saving
            </Button>
          </Show>
        </div>
      </Show>
      <For each={queues}>
        {(q) => (
          <Show when={q.submit.submitError()}>
            <div role="alert">
              {q.label} · {q.submit.submitError()}
              <Show when={q.submit.recovery()} keyed>
                {(issue) => (
                  <PracticeSubmitRecovery
                    recovery={issue}
                    pending={disabled()}
                    onClearNotes={q.submit.clearReviewedNotes}
                  />
                )}
              </Show>
            </div>
          </Show>
        )}
      </For>
      <div class="min-h-0 flex-1">
        <Show when={workspace.flashcardMode}>
          <FlashcardView
            fullQueue={rows}
            tunes={filtered}
            fieldVisibility={workspace.flashcardFieldVisibility}
            evaluations={overrides()}
            renderInstrument={renderInstrument}
            getEvaluationModel={(id) =>
              active(id).ratings.getEvaluationModel(id)
            }
            onRecallEvalChange={(id, value) => void rate(id, value)}
            onPracticeAgain={(id) => active(id).ratings.practiceAgain(id)}
            onRetryEvaluation={(id) =>
              void active(id).ratings.retryEvaluation(id)
            }
            localDb={localDb}
            userId={owner}
          />
        </Show>
        <Show when={!workspace.flashcardMode}>
          <TunesGridScheduled
            tablePurpose="scheduled"
            userId={owner}
            repertoireId={queues[0].repertoireId}
            practiceListData={filtered()}
            onTableInstanceChange={workspace.onTableReady}
            selectionScope={JSON.stringify([
              owner,
              queues.map((q) => [q.repertoireId, q.window.windowStartUtc]),
              workspace.selectedTuneSetId,
              workspace.showSubmitted,
            ])}
            progress={progress()}
            isLoading={loading()}
            onTuneSelect={workspace.onTuneSelect}
            evaluations={overrides()}
            getEvaluationModel={(id) =>
              active(id).ratings.getEvaluationModel(id)
            }
            onRecallEvalChange={(id, value) => void rate(id, value)}
            onPracticeAgain={(id) => active(id).ratings.practiceAgain(id)}
            onRetryEvaluation={(id) =>
              void active(id).ratings.retryEvaluation(id)
            }
            onGoalChange={(id, goal) =>
              void active(id).ratings.handleGoalChange(id, goal)
            }
            onScheduledChange={(id, date) => void updateSchedule(id, date)}
            activeRepertoire={(id) => active(id).repertoireId}
            renderInstruments={renderInstrument}
            removal={{
              queues: sources(),
              capture: () => current,
              pending: setBusy,
              refresh,
              blocked:
                disabled() || errors()
                  ? "Finish pending practice changes first."
                  : undefined,
            }}
          />
        </Show>
      </div>
      <AddTunesDialog
        isOpen={adding()}
        destination={queues[0].window}
        onClose={() => setAdding(false)}
        onConfirm={(count) => void changeQueue(count)}
      />
      <Show when={addition()} keyed>
        {(item) => (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open && !busy()) setAddition(undefined);
            }}
          >
            <AlertDialogContent
              class="w-[calc(100vw-2rem)] max-w-md"
              onPointerDownOutside={(e) => e.preventDefault()}
            >
              <AlertDialogTitle>
                {item.row.title} · {item.queue.label}
              </AlertDialogTitle>
              <AlertDialogDescription>
                Add this tune to the repertoire? You can change the goal and
                rate it in the grid. A queue entry is created when you rate it.
              </AlertDialogDescription>
              <Button
                disabled={busy()}
                variant="outline"
                onClick={() => setAddition(undefined)}
              >
                Cancel
              </Button>
              <Button disabled={disabled()} onClick={() => void join(item)}>
                Add and Practice
              </Button>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </Show>
    </div>
  );
}
