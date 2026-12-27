/** Keep the practice footer above mobile row controls and available for resizing. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { TunesGridScheduled } from "@/components/grids/TunesGridScheduled";
import {
  type ResizeHandlers,
  SidebarResizeProvider,
  useSidebarResize,
} from "@/components/layout/SidebarResizeContext";

vi.mock("@/lib/hooks/useIsMobile", () => ({
  createIsMobile: () => () => true,
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ localDb: () => null }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({
    currentTuneId: () => null,
    setCurrentTuneId: vi.fn(),
  }),
}));
vi.mock("@/components/rhythm/RhythmDialog", () => ({
  RhythmDialog: () => null,
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ openUserSettings: vi.fn() }),
}));

afterEach(cleanup);

function renderPractice(handlers: ResizeHandlers | null) {
  function Queue() {
    useSidebarResize().registerHandlers(handlers);
    return (
      <TunesGridScheduled
        tablePurpose="scheduled"
        userId="owner"
        repertoireId="flute"
        practiceListData={[{ id: "a", title: "Butterfly", bucket: 1 }]}
        getEvaluationModel={() => ({
          choices: [],
          completed: true,
          pending: false,
          submittedLabel: "Uneven",
        })}
      />
    );
  }
  render(() => (
    <SidebarResizeProvider>
      <Queue />
    </SidebarResizeProvider>
  ));
}

it("keeps the static count outside the row controls' stacking context", () => {
  renderPractice(null);
  const rating = screen.getByTestId("practice-again-a");
  expect(
    rating.closest(".isolate")?.contains(screen.getByText("1 tune due"))
  ).toBe(false);
});

it("isolates rows below the resize handle and forwards mouse and touch starts", () => {
  const handlers = { onMouseDown: vi.fn(), onTouchStart: vi.fn() };
  renderPractice(handlers);
  const footer = screen.getByRole("button", { name: "Drag to resize sidebar" });
  const rating = screen.getByTestId("practice-again-a");
  expect(rating.closest(".isolate")?.contains(footer)).toBe(false);
  fireEvent.mouseDown(footer);
  fireEvent.touchStart(footer);
  expect(handlers.onMouseDown).toHaveBeenCalledOnce();
  expect(handlers.onTouchStart).toHaveBeenCalledOnce();
});
