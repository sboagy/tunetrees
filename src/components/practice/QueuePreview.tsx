import { For, Match, Switch } from "solid-js";
import type { ITuneOverview } from "../grids/types";

type PreviewRow = Pick<
  ITuneOverview,
  "title" | "completed_at" | "has_staged" | "recall_eval"
>;
export interface QueuePreviewData {
  rows: readonly PreviewRow[];
  loading: boolean;
  failed: boolean;
  missing: boolean;
}

function progress(row: PreviewRow) {
  if (row.recall_eval && Number(row.has_staged) === 1) return "Unsubmitted";
  return row.completed_at ? "Submitted" : "To play";
}

/** Use the selected queue's full list, independent of grid and tune-set filters. */
export function QueuePreview(props: { data: QueuePreviewData }) {
  return (
    <Switch>
      <Match when={props.data.failed}>
        <p role="alert">Could not load the tunes. Select the queue to retry.</p>
      </Match>
      <Match when={props.data.loading}>
        <p>Loading tunes…</p>
      </Match>
      <Match when={!props.data.rows.length}>
        <p>0 tunes</p>
      </Match>
      <Match when={props.data.rows.length}>
        <ol
          aria-label="Tunes in this queue"
          class="max-h-40 sm:max-h-64 overflow-y-auto divide-y rounded-md border px-3"
        >
          <For each={props.data.rows}>
            {(row) => (
              <li class="flex items-baseline justify-between gap-2 py-1.5">
                <span class="wrap-anywhere min-w-0">
                  {row.title || "Untitled tune"}
                </span>
                <span class="text-xs shrink-0 text-muted-foreground">
                  {progress(row)}
                </span>
              </li>
            )}
          </For>
        </ol>
      </Match>
    </Switch>
  );
}
