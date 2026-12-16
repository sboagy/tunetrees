/** Whole-number player settings (F1–F3). Keep invalid edits local and let each
 * player decide how to apply a valid value and restore its own default.
 */
import { createEffect, createSignal, Show } from "solid-js";
import { Button } from "@/components/ui/button";

interface PlayerNumberFieldProps {
  id: string;
  label: string;
  min: number;
  max: number;
  unit: "%" | "QPM";
  value: number;
  disabled?: boolean;
  live?: boolean;
  onCommit: (value: number) => void;
  resetLabel: string;
  resetValue: number;
  resetDisabled?: boolean;
  fit?: boolean;
  onReset: () => void;
}

export function PlayerNumberField(props: PlayerNumberFieldProps) {
  const [invalid, setInvalid] = createSignal(false);
  let input!: HTMLInputElement;

  createEffect(() => {
    input.value = String(props.value);
    setInvalid(false);
  });

  function commit() {
    // A legacy recording can open above the zoom range. Tabbing through the
    // unchanged value must leave it intact.
    const changed = input.valueAsNumber !== props.value;
    setInvalid(changed && !input.validity.valid);
    if (changed && !invalid() && !props.live)
      props.onCommit(input.valueAsNumber);
  }

  function reset(value: number) {
    input.value = String(value);
    setInvalid(false);
  }

  return (
    <div class="row-span-2 grid min-w-0 grid-rows-subgrid text-sm">
      <div class="self-end">
        <label
          for={props.id}
          class="mb-1 flex flex-col items-baseline gap-x-1 font-medium @[22rem]:flex-row"
        >
          {props.label}{" "}
          <span class="text-xs font-normal whitespace-nowrap text-muted-foreground">
            {props.min}–{props.max}
            {props.unit === "QPM" ? " QPM" : "%"}
          </span>
        </label>
        <div class="flex items-center gap-1">
          <input
            ref={input}
            id={props.id}
            type="number"
            required
            min={props.min}
            max={props.max}
            step="1"
            inputMode="numeric"
            disabled={props.disabled}
            class="h-[var(--control-height)] min-w-0 flex-1 [appearance:textfield] rounded-md border border-muted-foreground bg-background px-2 text-right tabular-nums hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-invalid:border-destructive [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            data-testid={`${props.id}-input`}
            aria-invalid={invalid()}
            aria-describedby={invalid() ? `${props.id}-error` : undefined}
            onInput={() => {
              if (invalid()) setInvalid(!input.validity.valid);
              if (props.live && input.validity.valid)
                props.onCommit(input.valueAsNumber);
            }}
            onChange={commit}
            onBlur={commit}
            on:keydown={(event) => {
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
                event.stopPropagation();
                reset(props.value);
              }
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-[var(--control-height)] w-11 shrink-0 px-0"
            aria-label={props.resetLabel}
            disabled={props.disabled || (props.resetDisabled && !invalid())}
            data-testid={`${props.id}-reset`}
            onClick={() => {
              reset(props.resetValue);
              props.onReset();
            }}
          >
            {props.fit ? "Fit" : "Reset"}
          </Button>
        </div>
      </div>
      <Show when={invalid()}>
        <p
          role="alert"
          id={`${props.id}-error`}
          data-testid={`${props.id}-error`}
          class="mt-1 text-destructive"
        >
          Enter a whole number from {props.min} to {props.max}.
        </p>
      </Show>
    </div>
  );
}
