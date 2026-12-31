/** Shared transport, numeric settings and per-player options (A2, F1, R1, R3).
 * The two players supply transport state, secondary options and numeric fields.
 * The fields share the toolbar grid rows so messages stay below the control line.
 */
import {
  ChevronDown,
  EllipsisVertical,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-solid";
import { createSignal, type JSX, Show } from "solid-js";
import { Button } from "@/components/ui/button";

interface PlayerToolbarProps {
  player: "audio" | "rhythm";
  playing: boolean;
  paused: boolean;
  loading?: boolean;
  canPlay: boolean;
  canRestart: boolean;
  canStop: boolean;
  onPlayPause: () => void;
  onRestart: () => void;
  onStop: () => void;
  settings: JSX.Element;
  summary: JSX.Element;
  children: JSX.Element;
}

export function PlayerToolbar(props: PlayerToolbarProps) {
  const id = `${props.player}-player`;
  const playLabel = () => {
    if (props.playing) return "Pause";
    return props.paused ? "Resume" : "Play";
  };
  const [expanded, setExpanded] = createSignal(false);
  let more!: HTMLButtonElement;
  const shortcutClass = "sr-only @[18rem]:not-sr-only";
  const iconClass = "hidden size-4 shrink-0 @[26rem]:block";
  const buttonClass =
    "h-[var(--control-height)] min-w-11 gap-1 px-1 whitespace-nowrap @[26rem]:px-2";
  // Native bubbling lets an edited number consume Escape before the disclosure
  // handles it, and the disclosure before the enclosing dialog.
  return (
    <fieldset
      aria-label="Playback controls"
      classList={{
        "recording-toolbar": props.player === "audio",
        "is-condensed": !expanded(),
      }}
      class="grid min-w-0 shrink-0 grid-cols-[1fr_auto] items-end gap-x-1 rounded-lg border border-border bg-muted/50 p-2 text-sm [--control-height:2rem] [@media(any-pointer:coarse)]:[--control-height:2.75rem] @[26rem]:gap-x-2 @[43rem]:grid-cols-[1fr_17rem_auto] @[61rem]:grid-cols-[auto_1fr_17rem] @[61rem]:gap-x-3"
      on:keydown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !expanded() ||
          !more.offsetWidth
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
        more.focus();
      }}
      data-testid={`${id}-toolbar`}
    >
      <div class="transport-buttons col-start-1 row-start-1 flex items-end gap-1 @[26rem]:gap-2">
        <Button
          type="button"
          size="sm"
          class={`${buttonClass} min-w-16 @[18rem]:min-w-20 @[26rem]:min-w-25 dark:text-background`}
          data-testid={`${id}-play-toggle`}
          aria-label={
            props.player === "audio" ? `${playLabel()} (,)` : undefined
          }
          onClick={props.onPlayPause}
          disabled={!props.canPlay}
        >
          <Show
            when={!props.loading}
            fallback={
              <LoaderCircle
                aria-hidden="true"
                class={`${iconClass} motion-safe:animate-spin`}
              />
            }
          >
            <Show
              when={props.playing}
              fallback={<Play aria-hidden="true" class={iconClass} />}
            >
              <Pause aria-hidden="true" class={iconClass} />
            </Show>
          </Show>
          <span class="transport-label">
            {playLabel()} <span class={shortcutClass}>(,)</span>
          </span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class={`${buttonClass} border-muted-foreground`}
          data-testid={`${id}-restart-button`}
          aria-label={props.player === "audio" ? "Restart (.)" : undefined}
          onClick={props.onRestart}
          disabled={!props.canRestart}
        >
          <RotateCcw aria-hidden="true" class={iconClass} />
          <span class="transport-label">
            Restart <span class={shortcutClass}>(.)</span>
          </span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class={`${buttonClass} border-muted-foreground`}
          data-testid={`${id}-stop-button`}
          aria-label={props.player === "audio" ? "Stop (/)" : undefined}
          onClick={props.onStop}
          disabled={!props.canStop}
        >
          <Square aria-hidden="true" class={iconClass} />
          <span class="transport-label">
            Stop <span class={shortcutClass}>(/)</span>
          </span>
        </Button>
      </div>
      <Button
        ref={more}
        type="button"
        size="sm"
        variant="ghost"
        class="playback-more col-start-2 row-start-1 h-[var(--control-height)] min-w-11 gap-1 px-0 @[26rem]:px-1 @[43rem]:col-start-3 @[61rem]:hidden"
        data-testid={`${id}-overflow-button`}
        aria-label="More playback options"
        aria-expanded={expanded()}
        aria-controls={`${id}-options`}
        aria-describedby={expanded() ? undefined : `${id}-summary`}
        onClick={() => setExpanded(!expanded())}
      >
        <EllipsisVertical
          aria-hidden="true"
          class="hidden size-4 shrink-0 @[19rem]:block"
        />
        More
        <ChevronDown
          aria-hidden="true"
          class="size-4 shrink-0"
          classList={{ "rotate-180": expanded() }}
        />
      </Button>
      {/* Keep controls mounted across container breakpoints so resizing preserves
          selections and focus. Form fields use a disclosure, not menu-item keys. */}
      <div
        id={`${id}-options`}
        class="col-span-full row-start-4 mt-2 flex-wrap items-end gap-x-3 gap-y-2 @[61rem]:flex-nowrap border-t border-border pt-2 @[61rem]:col-span-1 @[61rem]:col-start-2 @[61rem]:row-start-1 @[61rem]:mt-0 @[61rem]:flex @[61rem]:justify-center @[61rem]:border-0 @[61rem]:pt-0"
        classList={{ hidden: !expanded(), flex: expanded() }}
        onFocusIn={() => setExpanded(true)}
      >
        {props.children}
      </div>
      <div class="playback-settings col-span-full row-start-2 row-span-2 mt-2 grid min-w-0 grid-cols-2 grid-rows-subgrid self-stretch gap-x-2 @[43rem]:col-span-1 @[43rem]:col-start-2 @[43rem]:row-start-1 @[43rem]:mt-0 @[61rem]:col-start-3">
        {props.settings}
      </div>
      <Show when={!expanded()}>
        <div
          id={`${id}-summary`}
          class="playback-summary col-span-full row-start-4 mt-2 text-xs tabular-nums text-muted-foreground @[61rem]:hidden"
        >
          {props.summary}
        </div>
      </Show>
    </fieldset>
  );
}

export function PlayerToggle(props: {
  id: string;
  checked: boolean;
  disabled: boolean;
  inline?: boolean;
  ariaLabel?: string;
  onChange: (checked: boolean) => void;
  children: JSX.Element;
}) {
  return (
    <label
      class="flex w-fit shrink-0 cursor-pointer font-medium has-disabled:cursor-not-allowed has-disabled:opacity-60"
      classList={{
        "flex-col gap-1": !props.inline,
        "min-h-8 items-center gap-2 justify-self-center text-sm [@media(any-pointer:coarse)]:min-h-11":
          props.inline,
      }}
    >
      {props.children}
      <span class="flex h-[var(--control-height)] items-center gap-2">
        <input
          type="checkbox"
          role="switch"
          aria-checked={props.checked}
          aria-label={props.ariaLabel}
          class="h-4 w-7 cursor-pointer appearance-none rounded-full bg-muted-foreground p-0.5 before:block before:size-3 before:rounded-full before:bg-background checked:bg-primary checked:before:translate-x-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed"
          checked={props.checked}
          disabled={props.disabled}
          data-testid={props.id}
          onChange={(event) => props.onChange(event.currentTarget.checked)}
        />
        <Show when={!props.inline}>
          <span aria-hidden="true" class="text-sm font-normal">
            {props.checked ? "On" : "Off"}
          </span>
        </Show>
      </span>
    </label>
  );
}
