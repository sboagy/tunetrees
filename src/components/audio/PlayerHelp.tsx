/** Keep help in the native player dialog's top layer and isolate playback shortcuts. */
import { CircleHelp, X } from "lucide-solid";
import { createSignal, Show } from "solid-js";
import { Button } from "@/components/ui/button";

export function PlayerHelp(props: { video: boolean }) {
  let dialog!: HTMLDialogElement;
  let trigger!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        class="group relative min-h-11 min-w-11 shrink-0 gap-1 px-2"
        data-testid="recording-player-help-button"
        aria-label="Help with marks and loops"
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-controls="player-help"
        onClick={() => {
          dialog.showModal();
          setOpen(true);
        }}
      >
        <CircleHelp aria-hidden="true" class="size-5" />
        <span class="hidden min-[360px]:inline">Help</span>
        <span
          aria-hidden="true"
          class="pointer-events-none absolute right-0 top-full z-10 hidden whitespace-nowrap rounded bg-foreground px-2 py-1 text-xs text-background group-hover:block group-focus-visible:block"
        >
          Help with marks and loops
        </span>
      </Button>
      <dialog
        ref={dialog}
        id="player-help"
        aria-labelledby="player-help-title"
        class="m-auto max-h-[85dvh] w-[min(26rem,92vw)] overflow-auto rounded-lg border border-border bg-background p-4 text-sm text-foreground shadow-lg backdrop:bg-black/50"
        on:keydown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.stopPropagation();
          event.preventDefault();
          dialog.close();
        }}
        onClose={() => {
          setOpen(false);
          trigger.focus();
        }}
      >
        <header class="flex items-center justify-between">
          <h3 id="player-help-title" class="text-lg font-semibold">
            Marks and loops
          </h3>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            class="size-11"
            aria-label="Close player help"
            onClick={() => dialog.close()}
          >
            <X aria-hidden="true" class="size-5" />
          </Button>
        </header>
        <p class="mb-3">
          Tap a mark to jump to it. To repeat a passage as you listen, tap Set A
          at the start, then Set B and Loop at the end.
        </p>
        <details class="border-t open:pb-2">
          <summary class="min-h-11 cursor-pointer py-3 font-medium">
            How do I mark the tune?
          </summary>
          Add a beat (B), measure (M), or section (S) at the current position.
          Drag the Start flag to choose where to begin playback.
        </details>
        <details class="border-t open:pb-2">
          <summary class="min-h-11 cursor-pointer py-3 font-medium">
            How do I adjust a loop?
          </summary>
          Add Loop Region creates a passage at the current position or between
          selected marks. Drag either edge to resize it. If the Start flag
          overlaps an edge, drag below the flag. Turn on Loop for one saved
          passage at a time.
        </details>
        <details class="border-t open:pb-2">
          <summary class="min-h-11 cursor-pointer py-3 font-medium">
            How do I select several marks?
          </summary>
          Shift-click or drag across rows to select several marks. Clear drops
          the selection without deleting anything.
        </details>
        <Show when={props.video}>
          <p class="mt-2 text-muted-foreground">
            Mini Player keeps the video playing beside the timeline. Choose
            Restore Video to return to the previous size. Video settings and
            marks are stored only in this browser.
          </p>
        </Show>
      </dialog>
    </>
  );
}
