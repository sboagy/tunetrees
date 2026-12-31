/** Verify the picker, mobile practice selection and pins without a browser server. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TunesGridScheduled } from "@/components/grids/TunesGridScheduled";
import type { Table } from "@/components/grids/tanstack-table";
import { QueueDateSelector } from "@/components/practice/QueueDateSelector";
import type { ITuneOverview } from "@/lib/db/view-types";
import { readPracticePins } from "@/lib/goals/practice-pins";
import { createQueueWindow } from "@/lib/utils/practice-day";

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
vi.mock("@/components/layout/SidebarResizeContext", () => ({
  useSidebarResize: () => ({ handlers: () => null }),
}));
vi.mock("@/components/rhythm/RhythmDialog", () => ({
  RhythmDialog: () => null,
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ openUserSettings: vi.fn() }),
}));
vi.mock("solid-sonner", () => ({ toast: { success: vi.fn(), info: vi.fn() } }));
const windowInfo = createQueueWindow(
  "2026-12-20",
  "UTC",
  new Date("2026-12-20T09:00:00Z")
);
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("allows adding an instrument when today's current queue is already open", async () => {
  const today = {
    ...windowInfo,
    hasIncompleteRows: false,
    rowCount: 1,
    conflictingMetadata: false,
  };
  const instruments = [
    { label: "Flute", initials: "Fl", repertoireId: "flute" },
    { label: "Banjo", initials: "Ba", repertoireId: "banjo" },
  ];
  const proceed = vi.fn();
  const prepareStart = vi.fn(() => ({ ratings: 0, unrated: 0, proceed }));
  render(() => (
    <QueueDateSelector
      isOpen
      recentWindows={[today]}
      hasMoreRecentQueues={false}
      selectedWindow={today}
      todayWindow={today}
      onSelectDate={vi.fn()}
      onReset={vi.fn()}
      onClose={vi.fn()}
      currentRepertoire="flute"
      instruments={instruments}
      prepareStart={prepareStart}
    />
  ));
  expect(screen.getByText("Today’s Queue Is Open")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Banjo"));
  fireEvent.click(screen.getByRole("button", { name: "Start New Queue" }));
  expect(prepareStart).toHaveBeenCalledWith(instruments);
  expect(proceed).toHaveBeenCalledOnce();
});
it("keeps mobile pinning independent of checkbox selection and does not revive selection on remount", async () => {
  const rows = [
    {
      id: "a",
      repertoire_id: "flute",
      title: "Butterfly",
      queue_entry_id: "one",
      bucket: 1,
    } as ITuneOverview,
  ];
  const mount = () =>
    render(() => (
      <TunesGridScheduled
        userId="owner"
        repertoireId="flute"
        tablePurpose="scheduled"
        practiceListData={rows}
        getEvaluationModel={() => ({
          choices: [],
          pending: false,
          completed: false,
        })}
        removal={{
          queues: [
            {
              label: "Flute",
              repertoireId: "flute",
              window: windowInfo,
              rows,
              removed: vi.fn(),
            },
          ],
          capture: () => () => true,
          pending: vi.fn(),
          refresh: vi.fn(),
        }}
      />
    ));
  const view = mount();
  fireEvent.click(await screen.findByTestId("practice-pin-a"));
  expect(readPracticePins("owner", "flute").has("a")).toBe(true);
  expect(screen.queryByTestId("practice-remove")).toBeNull();
  fireEvent.click(screen.getByTestId("stacked-row-checkbox-a"));
  await waitFor(() =>
    expect(screen.getByTestId("practice-remove").textContent).toContain("(1)")
  );
  view.unmount();
  mount();
  expect(
    screen.getByTestId("practice-pin-a").getAttribute("aria-pressed")
  ).toBe("true");
  expect(screen.queryByTestId("practice-remove")).toBeNull();
});

it("places instrument choices beside evaluation when reopening an older saved column order", async () => {
  localStorage.setItem(
    "table-state:owner:scheduled:flute",
    JSON.stringify({
      columnOrder: ["title", "evaluation", "goal", "bucket"],
      columnVisibility: { select: false },
    })
  );
  let view: Table<ITuneOverview> | undefined;
  const rows = [
    {
      id: "a",
      title: "Butterfly",
      repertoire_id: "flute",
      bucket: 1,
    } as ITuneOverview,
  ];
  render(() => (
    <TunesGridScheduled
      userId="owner"
      repertoireId="flute"
      tablePurpose="scheduled"
      practiceListData={rows}
      renderInstruments={() => <span>Flute</span>}
      onTableReady={(table) => {
        view = table;
      }}
      getEvaluationModel={() => ({
        choices: [],
        pending: false,
        completed: false,
      })}
      removal={{
        queues: [],
        capture: () => () => true,
        pending: vi.fn(),
        refresh: vi.fn(),
      }}
    />
  ));
  await waitFor(() =>
    expect(
      view
        ?.getVisibleLeafColumns()
        .slice(0, 7)
        .map((c) => c.id)
    ).toEqual([
      "select",
      "practicePin",
      "title",
      "instruments",
      "evaluation",
      "goal",
      "bucket",
    ])
  );
});
