/** Account-scoped reset feedback that survives the confirmation and database handoff. */
import { LoaderCircle } from "lucide-solid";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { toast } from "solid-sonner";
import { ResetReviewChangedError } from "@/lib/sync/reset-review";
import { Button } from "../ui/button";

const progress = {
  checking: "Checking local changes…",
  resetting: "Resetting the local database…",
  downloading: "Downloading your data…",
};

type Phase = keyof typeof progress;
export type ReportResetProgress = (phase: Exclude<Phase, "checking">) => void;

// The original Practice help button can disappear when the new database opens.
function focusDatabaseStatus() {
  document.getElementById("database-status-button")?.focus();
}

export function createLocalResetStatus(account: Accessor<string | undefined>) {
  const [phase, setPhase] = createSignal<Phase>();
  const [error, setError] = createSignal("");
  function clear() {
    setPhase(undefined);
    setError("");
  }
  // A late completion must not show a result to a different signed-in user.
  createEffect(on(createMemo(account), clear, { defer: true }));
  onCleanup(clear);

  async function track(
    owner: string,
    run: (report: ReportResetProgress) => Promise<void>
  ) {
    const active = () => !!phase() && account() === owner;
    setError("");
    setPhase("checking");
    try {
      await run((step) => {
        if (active()) setPhase(step);
      });
      if (active()) toast.success("Local database restored");
    } catch (cause) {
      if (active()) {
        setError(
          cause instanceof ResetReviewChangedError
            ? cause.message
            : "Couldn’t finish restoring the local database. Check your connection and Database Status before trying again."
        );
      }
      throw cause;
    } finally {
      const restoreFocus = active();
      setPhase(undefined);
      if (restoreFocus && document.activeElement === document.body) {
        focusDatabaseStatus();
      }
    }
  }

  return { track, phase, error, clear };
}

export function LocalResetStatus(props: {
  status: ReturnType<typeof createLocalResetStatus>;
}) {
  return (
    <>
      <Show when={props.status.phase()}>
        {(phase) => (
          <output
            data-testid="local-reset-progress"
            class="fixed inset-0 z-40 flex cursor-wait items-center justify-center gap-2 bg-background/90 p-4 text-sm font-medium text-foreground"
          >
            <LoaderCircle
              aria-hidden="true"
              class="size-5 shrink-0 motion-safe:animate-spin"
            />
            {progress[phase()]}
          </output>
        )}
      </Show>
      <Show when={props.status.error()}>
        <div class="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-h-[calc(100dvh-2rem)] max-w-lg flex-wrap items-center justify-end gap-3 overflow-y-auto rounded-lg border bg-background p-4 text-sm text-foreground shadow-lg">
          <p role="alert" class="min-w-44 flex-1">
            {props.status.error()}
          </p>
          <Button
            variant="outline"
            class="min-h-11"
            onClick={() => {
              props.status.clear();
              focusDatabaseStatus();
            }}
          >
            Close
          </Button>
        </div>
      </Show>
    </>
  );
}
