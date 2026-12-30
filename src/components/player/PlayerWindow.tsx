/** Shared resizable player surface (L2, R1). The enclosing dialog owns dismissal and focus. */
import { Maximize2, Minimize2, X } from "lucide-solid";
import { createSignal, type JSX, Show } from "solid-js";
import { PlayerHelp } from "@/components/audio/PlayerHelp";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface PlayerWindowProps {
  player: "audio" | "rhythm" | "youtube";
  title: string;
  class?: string;
  onClose?: () => void;
  closeRef?: (button: HTMLButtonElement) => void;
  children: JSX.Element;
}

export function PlayerWindow(props: PlayerWindowProps) {
  const [expanded, setExpanded] = createSignal(false);
  const name = {
    audio: "Audio Player",
    rhythm: "Rhythm Player",
    youtube: "YouTube Practice Player",
  }[props.player];
  const recording = props.player !== "rhythm";
  const id = `${props.player}-player`;

  return (
    <div
      data-testid={`${id}-window`}
      class={cn(
        "relative flex flex-col overflow-auto rounded-lg border border-border bg-background text-foreground shadow-lg",
        props.onClose
          ? "h-[48rem] w-[64rem] max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] sm:min-h-[min(22rem,100dvh-2rem)] sm:min-w-[min(32rem,100vw-2rem)] max-sm:h-dvh! max-sm:w-screen!"
          : "h-full min-h-0",
        props.class
      )}
      classList={{
        "sm:resize": Boolean(props.onClose) && !expanded(),
        "h-dvh! w-screen!": expanded(),
      }}
    >
      <header
        classList={{ "max-sm:py-1": recording }}
        class="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-3 sm:px-4"
      >
        <h2 class="min-w-0" data-testid={`${id}-title`}>
          <span class="block text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            {name}
            <span class="sr-only">: </span>
          </span>
          <span
            class="block truncate text-lg font-semibold"
            title={props.title}
          >
            {props.title}
          </span>
        </h2>
        <Show when={props.onClose}>
          <div class="flex shrink-0 items-center gap-1 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              class="hidden min-h-11 gap-1 px-2 sm:inline-flex"
              data-testid={`${id}-expand-button`}
              onClick={() => setExpanded((value) => !value)}
            >
              <Show
                when={expanded()}
                fallback={<Maximize2 aria-hidden="true" class="size-4" />}
              >
                <Minimize2 aria-hidden="true" class="size-4" />
              </Show>
              {expanded() ? "Restore" : "Expand"}
            </Button>
            <Show when={recording}>
              <PlayerHelp video={props.player === "youtube"} />
            </Show>
            <Button
              type="button"
              variant="ghost"
              class="min-h-11 gap-1 px-2"
              aria-label={`Close ${name}`}
              onClick={() => props.onClose?.()}
              ref={props.closeRef}
              data-testid={`${id}-close-button`}
            >
              Close <X aria-hidden="true" class="size-4" />
            </Button>
          </div>
        </Show>
      </header>
      <div
        classList={{ "max-sm:p-2": recording }}
        class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 sm:p-4 [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible"
      >
        {props.children}
      </div>
    </div>
  );
}

/** The waveform and score each get a framed canvas with a status line below. */
export function PlayerDisplay(props: {
  children: JSX.Element;
  status: JSX.Element;
  class?: string;
}) {
  return (
    <div
      class={cn(
        "flex shrink-0 flex-col rounded-lg border border-border bg-background",
        props.class
      )}
    >
      <div class="relative flex min-h-0 flex-1 flex-col p-3">
        {props.children}
      </div>
      <div class="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-2 text-sm tabular-nums text-muted-foreground">
        {props.status}
      </div>
    </div>
  );
}
