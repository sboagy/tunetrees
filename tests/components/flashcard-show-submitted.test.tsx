/** Show Submitted changes the visible cards, while the sidebar follows the selected tune. */
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { ITuneOverview } from "@/components/grids/types";
import { FlashcardView } from "@/components/practice/FlashcardView";

const [currentTuneId, setCurrentTuneId] = createSignal<string | null>(null);
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId, setCurrentTuneId }),
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ isOpen: () => false }),
}));
vi.mock("@/components/practice/FlashcardCard", () => ({
  FlashcardCard: (props: { tune: ITuneOverview }) => (
    <span>{props.tune.id}</span>
  ),
}));

afterEach(cleanup);

function showCards(selected: string) {
  const queue = ["first", "banish", "morrison", "last"].map(
    (id) => ({ id }) as ITuneOverview
  );
  const [visible, setVisible] = createSignal(queue);
  setCurrentTuneId(selected);
  render(() => (
    <FlashcardView
      fullQueue={() => queue}
      tunes={visible}
      getEvaluationModel={() => ({
        choices: [],
        completed: false,
        pending: false,
      })}
    />
  ));
  expect(screen.getByText(selected)).toBeTruthy();
  return (...ids: string[]) =>
    setVisible(queue.filter((row) => ids.includes(row.id)));
}

it("keeps the current unsubmitted tune when an earlier card disappears", () => {
  const show = showCards("banish");
  show("banish", "last");
  expect(screen.getByText("banish")).toBeTruthy();
  expect(currentTuneId()).toBe("banish");
});

it("advances in queue order when both the current and earlier cards disappear", () => {
  const show = showCards("banish");
  show("morrison", "last");
  expect(screen.getByText("morrison")).toBeTruthy();
  expect(currentTuneId()).toBe("morrison");
});

it("skips hidden successors and keeps the new tune when submitted cards reappear", () => {
  const show = showCards("banish");
  show("first", "last");
  expect(currentTuneId()).toBe("last");
  show("first", "banish", "morrison", "last");
  expect(screen.getByText("last")).toBeTruthy();
  expect(currentTuneId()).toBe("last");
});

it("uses the last visible tune when there is no visible successor", () => {
  const show = showCards("morrison");
  show("first", "banish");
  expect(screen.getByText("banish")).toBeTruthy();
  expect(currentTuneId()).toBe("banish");
});

it("shows the empty state without clearing the sidebar selection", () => {
  const show = showCards("banish");
  show();
  expect(screen.getByTestId("flashcard-empty-state").textContent).toMatch(
    /No tunes available/i
  );
  expect(currentTuneId()).toBe("banish");
  show("first", "banish", "morrison", "last");
  expect(screen.getByText("banish")).toBeTruthy();
});
