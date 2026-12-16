/** Numeric playback control with a shared validation and reset path for tempo and zoom. */
import { createSignal, Show } from "solid-js";
import { Button } from "@/components/ui/button";

interface AudioPercentageControlProps {
  label: "Tempo" | "Zoom";
  min: number;
  max: number;
  value: number;
  onCommit: (percent: number) => void;
}

export function AudioPercentageControl(props: AudioPercentageControlProps) {
  const id = `audio-player-${props.label.toLowerCase()}`;
  const [invalid, setInvalid] = createSignal(false);
  let input!: HTMLInputElement;

  function commit() {
    // An older recording can open at a higher scale than the new input range.
    // Merely tabbing through its displayed value is not an edit.
    const changed = input.valueAsNumber !== props.value;
    setInvalid(changed && !input.validity.valid);
    if (changed && !invalid()) props.onCommit(input.valueAsNumber);
  }

  function reset(value: number) {
    input.value = String(value);
    setInvalid(false);
  }

  return (
    <div class="min-w-0 text-sm">
      <label for={id} class="mb-1 block font-medium">
        {props.label}{" "}
        <span class="text-muted-foreground font-normal">
          ({props.min}–{props.max}%)
        </span>
      </label>
      <div class="flex items-center gap-1">
        <input
          ref={input}
          id={id}
          type="number"
          required
          min={props.min}
          max={props.max}
          step="1"
          inputMode="numeric"
          value={props.value}
          class="h-9 w-20 sm:w-24 rounded-md border border-muted-foreground bg-background px-2 text-right tabular-nums hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive [@media(any-pointer:coarse)]:min-h-11"
          data-testid={`${id}-input`}
          aria-invalid={invalid()}
          aria-describedby={invalid() ? `${id}-error` : undefined}
          onInput={() => {
            if (invalid()) setInvalid(!input.validity.valid);
          }}
          onChange={commit}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
              if (!invalid()) input.blur();
            } else if (
              event.key === "Escape" &&
              (invalid() || input.valueAsNumber !== props.value)
            ) {
              event.preventDefault();
              reset(props.value);
            }
          }}
        />
        <span aria-hidden="true">%</span>
        <Button
          type="button"
          variant="ghost"
          class="min-w-11 px-1 sm:px-2 [@media(any-pointer:coarse)]:min-h-11"
          aria-label={
            props.label === "Tempo"
              ? "Reset Tempo to 100%"
              : "Fit Waveform to Window"
          }
          data-testid={`${id}-reset`}
          onClick={() => {
            reset(100);
            // Fit is an explicit choice even while a legacy zoom still displays 100 during loading.
            props.onCommit(100);
          }}
        >
          {props.label === "Tempo" ? "Reset" : "Fit"}
        </Button>
      </div>
      <Show when={invalid()}>
        <p role="alert" id={`${id}-error`} class="mt-1 text-destructive">
          Enter a whole number from {props.min} to {props.max}.
        </p>
      </Show>
    </div>
  );
}
