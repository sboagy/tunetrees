/** One compact instrument control per tune. Both menus use the same order,
 * repertoire identity, rating labels and explicit membership action. */
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { Check, ChevronDown, Plus } from "lucide-solid";
import { For, Show } from "solid-js";
import type { Instrument } from "../../lib/goals/combined-queue";
import { InstrumentMark } from "./InstrumentMark";

export type InstrumentState =
  | "Add to repertoire"
  | "Available"
  | "Not set"
  | "Set"
  | "Submitted";
const symbols: Record<InstrumentState, string> = {
  "Add to repertoire": "+",
  Available: "",
  "Not set": "",
  Set: "●",
  Submitted: "✓",
};
const itemClass =
  "flex min-h-11 items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none cursor-pointer data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground";
export function InstrumentChoices(props: {
  options: Instrument[];
  active: string;
  state: (id: string) => InstrumentState;
  rating: (id: string) => string | undefined;
  select: (id: string) => void;
  disabled: boolean;
  title: string;
}) {
  const current = () =>
    props.options.find((item) => item.repertoireId === props.active);
  const detail = (id: string) => {
    const state = props.state(id);
    if (state === "Add to repertoire") return state;
    if (state === "Available") return "Not scheduled";
    if (state === "Not set") return "Not rated";
    const label = props.rating(id);
    if (state === "Submitted")
      return label ? `${label} · Submitted` : "Submitted";
    return label ? `${label} · Pending` : "Pending";
  };
  const name = (item: Instrument) =>
    `${item.label} · ${detail(item.repertoireId)}`;
  const caption = () => (
    <>
      <Show when={current()}>{(item) => <InstrumentMark item={item()} />}</Show>
      <span aria-hidden="true" class="ml-auto shrink-0">
        {symbols[props.state(props.active)]}
      </span>
      <ChevronDown aria-hidden="true" class="size-4 shrink-0" />
    </>
  );
  const control =
    "min-w-0 h-11 items-center gap-1 rounded-md border border-input bg-background px-1.5 text-sm font-medium";
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenu.Trigger
          class={`${control} hidden md:flex w-full hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50`}
          data-testid="practice-instrument-menu"
          aria-label={`Instrument for ${props.title} · ${current()?.label} · ${detail(props.active)}`}
          disabled={props.disabled}
          onClick={(e) => e.stopPropagation()}
          onDblClick={(e) => e.stopPropagation()}
        >
          {caption()}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="z-50 min-w-64 max-w-[min(26rem,calc(100vw-1rem))] max-h-[min(28rem,80dvh)] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md">
            <DropdownMenu.RadioGroup
              aria-label={`Instrument for ${props.title}`}
              value={props.active}
              onChange={(id) => props.select(id)}
            >
              <For each={props.options}>
                {(item) => {
                  const id = item.repertoireId;
                  return (
                    <Show
                      when={props.state(id) !== "Add to repertoire"}
                      fallback={
                        <DropdownMenu.Item
                          data-testid={`instrument-${id}`}
                          class={itemClass}
                          disabled={props.disabled}
                          aria-haspopup="dialog"
                          onSelect={() => props.select(id)}
                        >
                          <Plus class="size-4 shrink-0" aria-hidden="true" />
                          <span class="min-w-0 break-words">{item.label}</span>
                          <span class="ml-auto text-xs text-muted-foreground">
                            Add to repertoire
                          </span>
                        </DropdownMenu.Item>
                      }
                    >
                      <DropdownMenu.RadioItem
                        closeOnSelect
                        value={id}
                        class={itemClass}
                        data-testid={`instrument-${id}`}
                        disabled={props.disabled}
                      >
                        <span class="size-4 shrink-0">
                          <Show when={id === props.active}>
                            <Check class="size-4" aria-hidden="true" />
                          </Show>
                        </span>
                        <span class="min-w-0 break-words">{item.label}</span>
                        <span class="ml-auto text-right text-xs text-muted-foreground">
                          {detail(id)}
                        </span>
                      </DropdownMenu.RadioItem>
                    </Show>
                  );
                }}
              </For>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
      <label
        class={`${control} relative inline-flex w-28 max-w-full focus-within:ring-2 focus-within:ring-ring md:hidden`}
      >
        {caption()}
        <select
          class="absolute inset-0 size-full opacity-0"
          disabled={props.disabled}
          aria-label={`Instrument for ${props.title}`}
          data-testid="practice-instrument-select"
          value={props.active}
          onDblClick={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            const id = e.currentTarget.value;
            e.currentTarget.value = props.active;
            props.select(id);
          }}
        >
          <For each={props.options}>
            {(item) => <option value={item.repertoireId}>{name(item)}</option>}
          </For>
        </select>
      </label>
    </>
  );
}
