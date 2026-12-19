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

const progress = {
  checking: "Checking local changes…",
  resetting: "Resetting the local database…",
  opening: "Opening the new database…",
  downloading: "Downloading your data…",
};

const failure = {
  checking:
    "Reset stopped before erasing any data. Check your saved changes before trying again.",
  resetting:
    "The local database could not be replaced. Reopen TuneTrees before making more changes.",
  opening:
    "Local data was cleared, but the download couldn’t start. Reopen TuneTrees to reconnect.",
  downloading:
    "Local data was cleared. The download is incomplete. Choose Force Full Sync Down to retry.",
};
type Phase = keyof typeof progress;
export type ReportResetProgress = (phase: Exclude<Phase, "checking">) => void;

// The original Practice help button can disappear when the new database opens.
function focusDatabaseStatus() {
  document.getElementById("database-status-button")?.focus();
}

export function createLocalResetStatus(account: Accessor<string | undefined>) {
  const [phase, setPhase] = createSignal<Phase>();
  const [failedPhase, setFailedPhase] = createSignal<Phase>();
  const error = () => {
    const step = failedPhase();
    return step && failure[step];
  };
  function downloadComplete() {
    if (failedPhase() === "downloading") setFailedPhase(undefined);
  }
  function clear() {
    setPhase(undefined);
    setFailedPhase(undefined);
  }
  // A late completion must not show a result to a different signed-in user.
  createEffect(on(createMemo(account), clear, { defer: true }));
  onCleanup(clear);

  async function track(
    owner: string,
    run: (report: ReportResetProgress) => Promise<void>
  ) {
    const active = () => !!phase() && account() === owner;
    setFailedPhase(undefined);
    setPhase("checking");
    try {
      await run((step) => {
        if (active()) setPhase(step);
      });
      if (active()) toast.success("Local database restored");
    } catch (cause) {
      const step = phase();
      if (step && active()) {
        if (cause instanceof ResetReviewChangedError) {
          toast.warning(cause.message);
        } else {
          setFailedPhase(step);
          toast.error(failure[step]);
        }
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

  return { track, phase, error, downloadComplete };
}

export function LocalResetStatus(props: {
  status: ReturnType<typeof createLocalResetStatus>;
}) {
  return (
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
  );
}
