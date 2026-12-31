/** A refreshed practice list must not undo a musician's next navigation. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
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

function renderCards(selected: "first" | "second") {
  setCurrentTuneId(selected);
  const first = { id: "first" } as ITuneOverview;
  const second = { id: "second" } as ITuneOverview;
  const [tunes, setTunes] = createSignal([first, second]);
  render(() => (
    <FlashcardView
      tunes={tunes}
      getEvaluationModel={() => ({
        choices: [],
        pending: false,
        completed: false,
      })}
    />
  ));

  return { first, second, setTunes };
}

it("advances with Next after staging and syncing a rating", () => {
  const { first, second, setTunes } = renderCards("first");
  const rated = { ...first, recall_eval: "good" };
  // Staging the rating and then syncing it each refresh the list.
  setTunes([rated, second]);
  setTunes([{ ...rated }, { ...second }]);
  fireEvent.click(screen.getByRole("button", { name: "Next tune" }));
  expect(screen.getByText("second")).toBeTruthy();
  expect(currentTuneId()).toBe("second");
});

it("goes back with ArrowLeft after a rating refresh", () => {
  const { first, second, setTunes } = renderCards("second");
  setTunes([first, { ...second, recall_eval: "easy" }]);
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  expect(screen.getByText("first")).toBeTruthy();
  expect(currentTuneId()).toBe("first");
});

it("keeps the selected tune when the list reorders", () => {
  const { first, second, setTunes } = renderCards("first");
  setTunes([second, first]);
  expect(screen.getByTestId("flashcard-counter").textContent).toBe("2 of 2");
  expect(currentTuneId()).toBe("first");
});

it("selects the new last tune when the last card disappears", () => {
  const { first, setTunes } = renderCards("second");
  setTunes([first]);
  expect(currentTuneId()).toBe("first");
  expect(screen.getByTestId("flashcard-counter").textContent).toBe("1 of 1");
});
