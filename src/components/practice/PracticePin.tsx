/** Practice and Repertoire share the same per-device pin toggle. */
import { Pin } from "lucide-solid";
import { createMemo, createSignal, Show } from "solid-js";
import { toast } from "solid-sonner";
import {
  readPracticePins,
  setPracticePin,
} from "../../lib/goals/practice-pins";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

const [version, refresh] = createSignal(0);

export function PracticePin(props: {
  userId: string;
  repertoireId: string;
  tuneId: string;
  title: string;
  disabled?: boolean;
}) {
  const pinned = createMemo(() => {
    version();
    try {
      return readPracticePins(props.userId, props.repertoireId).has(
        props.tuneId
      );
    } catch {
      return undefined;
    }
  });
  const [error, setError] = createSignal(false);
  function toggle() {
    const next = !pinned();
    try {
      setPracticePin(props.userId, props.repertoireId, props.tuneId, next);
      refresh((v) => v + 1);
      setError(false);
      toast.success(
        next
          ? "Pinned for new queues on this device."
          : "Unpinned. Existing queues are unchanged."
      );
    } catch {
      setError(true);
    }
  }
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          type="button"
          aria-label={`Pin ${props.title} for New Practice Queues`}
          aria-pressed={pinned()}
          data-testid={`practice-pin-${props.tuneId}`}
          disabled={props.disabled || pinned() === undefined}
          class="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-primary disabled:opacity-50"
          onClick={(e) => {
            e.stopPropagation();
            toggle();
          }}
          onDblClick={(e) => e.stopPropagation()}
        >
          <Pin
            aria-hidden="true"
            class="size-4"
            fill={pinned() ? "currentColor" : "none"}
          />
        </TooltipTrigger>
        <TooltipContent>
          {pinned() ? "Unpin" : "Pin"} for new queues in this repertoire on this
          device
        </TooltipContent>
      </Tooltip>
      <Show when={error() || pinned() === undefined}>
        <span role="alert">Check device storage and retry.</span>
      </Show>
    </>
  );
}
