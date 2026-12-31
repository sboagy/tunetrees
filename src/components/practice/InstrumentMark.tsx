/** Truncate the preferred name in the row while keeping the full name in the menu. */
import type { Instrument } from "../../lib/goals/combined-queue";

export function InstrumentMark(props: { item: Instrument }) {
  return (
    <span aria-hidden="true" title={props.item.label} class="min-w-0 truncate">
      {props.item.shortName ?? props.item.label}
    </span>
  );
}
