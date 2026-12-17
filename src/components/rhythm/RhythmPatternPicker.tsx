/** Selects a rhythm pattern and opens the create or edit dialog below the score. */
import { Plus, SquarePen } from "lucide-solid";
import { type Component, For, Show } from "solid-js";
import type {
  RhythmPatternCandidate,
  RhythmPatternCandidateScope,
} from "@/lib/services/rhythm-service/RhythmService";
import { Button } from "../ui/button";

export interface RhythmPatternPickerProps {
  value: string | null;
  candidates: RhythmPatternCandidate[];
  canManageCustomPatterns: boolean;
  editablePatternId: string | null;
  isLoading: boolean;
  isCustomPatternBusy: boolean;
  onChange: (nextPatternId: string | null) => void;
  onCreateCustom: () => void;
  onEditCustom: () => void;
}

function getPatternScopeLabel(scope: RhythmPatternCandidateScope): string {
  switch (scope) {
    case "user_tune":
      return "Your tune override";
    case "tune_default":
      return "Tune override";
    case "user_default":
      return "Your default";
    case "system_default":
      return "System default";
    default:
      return "Shared pattern";
  }
}

function getPatternOptionLabel(candidate: RhythmPatternCandidate): string {
  const descriptors = [getPatternScopeLabel(candidate.scope)];
  if (candidate.patternType === "full_track") {
    descriptors.push("Full track");
  }
  if (candidate.hasPremiumAudio) {
    descriptors.push("Premium loop");
  }

  return `${candidate.name} (${descriptors.join(" - ")})`;
}

export const RhythmPatternPicker: Component<RhythmPatternPickerProps> = (
  props
) => {
  const hasMultipleCandidates = () => props.candidates.length > 1;

  return (
    <div class="flex flex-wrap items-end gap-2 @xs:gap-3">
      <Show when={hasMultipleCandidates()}>
        <label class="flex min-w-0 basis-full flex-col gap-1 text-sm @[46rem]:flex-1">
          <span class="font-medium">Pattern</span>
          <select
            value={props.value ?? ""}
            onChange={(event) => {
              props.onChange(event.currentTarget.value.trim() || null);
            }}
            class="min-h-11 min-w-0 w-full rounded-md border border-muted-foreground bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            data-testid="rhythm-player-pattern-select"
            disabled={props.isLoading}
          >
            <For each={props.candidates}>
              {(candidate) => (
                <option value={candidate.id}>
                  {getPatternOptionLabel(candidate)}
                </option>
              )}
            </For>
          </select>
        </label>
      </Show>

      <Show when={props.canManageCustomPatterns}>
        <Button
          type="button"
          onClick={props.onCreateCustom}
          disabled={props.isCustomPatternBusy}
          variant="accent"
          class="min-h-11 gap-1 px-3"
          data-testid="rhythm-player-custom-pattern-open-button"
        >
          <Plus aria-hidden="true" class="size-4" />
          New Custom Pattern
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={props.onEditCustom}
          disabled={!props.editablePatternId || props.isCustomPatternBusy}
          class="min-h-11 gap-1 px-3"
          data-testid="rhythm-player-custom-pattern-edit-button"
        >
          <SquarePen aria-hidden="true" class="size-4" />
          Edit Custom Pattern
        </Button>
      </Show>
    </div>
  );
};
