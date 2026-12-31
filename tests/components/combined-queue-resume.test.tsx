/** Exercise the combined view, dropdown, picker and reload together with fixed queue data. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { createResource, createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { TunesGridScheduled } from "@/components/grids/TunesGridScheduled";
import type { InstrumentQueue } from "@/lib/goals/combined-queue";
import {
  type CombinedSession,
  combinedHistory,
  combinedKey,
  saveCombinedSession,
} from "@/lib/utils/combined-queue-storage";
import { createQueueWindow } from "@/lib/utils/practice-day";
import { TestPracticeWorkspace } from "../helpers/practice-workspace";

const owner = "resume-test";
const db = {};
const windowInfo = createQueueWindow(
  "2026-12-20",
  "UTC",
  new Date("2026-12-20T12:00:00Z")
);
const queues = [
  {
    repertoireId: "b",
    label: "Irish Tenor Banjo",
    window: windowInfo,
  },
  {
    repertoireId: "f",
    label: "Irish Flute",
    window: windowInfo,
    unstarted: true,
  },
];
const history = () => combinedHistory(owner, queues);
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({
    currentTuneId: () => "tune",
    setCurrentTuneId: vi.fn(),
  }),
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({ isOpen: () => false }),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ localDb: () => db, userIdInt: () => owner }),
}));
vi.mock("@/components/grids/TunesGridScheduled", () => ({
  TunesGridScheduled: (props: Parameters<typeof TunesGridScheduled>[0]) => (
    <div>
      {props.renderInstruments?.("tune")}
      <span>Playing {props.activeRepertoire?.("tune")}</span>
    </div>
  ),
}));
vi.mock("@/routes/practice/useInstrumentQueue", () => ({
  useInstrumentQueue: (q: InstrumentQueue) => {
    const row = {
      id: "tune",
      title: "The Butterfly",
      repertoire_id: q.repertoireId,
    };
    const rows = q.unstarted ? [] : [row];
    return {
      ...q,
      byTune: () => new Map(rows.map((r) => [r.id, r])),
      inspect: () => row,
      members: () => ({ assignments: new Map([["tune", {}]]) }),
      list: {
        practiceRows: () => rows,
        practiceListLoading: () => false,
        practiceListError: () => undefined,
        settled: () => true,
      },
      ratings: {
        evaluations: () => ({}),
        evaluationsCount: () => 0,
        isStaging: () => false,
        hasEvaluationErrors: () => false,
        getEvaluationModel: () => ({ choices: [] }),
      },
      submit: {
        hasUnsavedSubmission: () => false,
        submitError: () => undefined,
      },
    };
  },
}));
afterEach(() => {
  cleanup();
  localStorage.removeItem(`TT_COMBINED_QUEUES:${owner}`);
  localStorage.removeItem(`TT_INSTRUMENT_SHORT_NAME:${owner}:b`);
  vi.restoreAllMocks();
});
function show(session: CombinedSession) {
  const onClose = vi.fn();
  const { unmount } = render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={session}
        userId={owner}
        queueReady={ready}
        paused={false}
        onTuneSelect={vi.fn()}
        onSave={(snapshot) => saveCombinedSession(owner, snapshot)}
        combinedHistory={{
          entries: history().entries,
          current: combinedKey(session),
          onSelect: vi.fn(),
          onSingle: onClose,
        }}
      />
    );
  });
  return { unmount, onClose };
}
it("switches to an unqueued instrument and restores it on reload, then returns via the picker", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const initial = {
    queues,
    preferred: "b",
    plan: new Map([["tune", "b"]]),
    limit: 10,
  };
  saveCombinedSession(owner, initial);
  const first = show(initial);
  await screen.findByText("Playing b");
  fireEvent.keyDown(screen.getByTestId("practice-instrument-menu"), {
    key: "Enter",
  });
  fireEvent.keyDown(await screen.findByTestId("instrument-f"), {
    key: "Enter",
  });
  await screen.findByText("Playing f");
  await waitFor(() =>
    expect(history().entries[0].session.choices.get("tune")).toBe("f")
  );
  first.unmount();
  const restored = history().entries[0].session;
  expect(restored.plan).toEqual(initial.plan);
  const second = show(restored);
  await screen.findByText("Playing f");
  fireEvent.click(screen.getByTestId("practice-queue-picker"));
  expect(
    (
      await screen.findByRole("button", {
        name: /1 tune.*Irish Tenor Banjo.*Irish Flute/,
      })
    ).getAttribute("aria-current")
  ).toBe("true");
  fireEvent.click(
    screen.getByRole("button", { name: "Return to Current Repertoire" })
  );
  expect(second.onClose).toHaveBeenCalledOnce();
});

const initialSession = {
  queues,
  preferred: "b",
  plan: new Map([["tune", "b"]]),
  limit: 10,
};
it("keeps the same toolbar and picker while selecting either kind of queue and changing the tune preview", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  saveCombinedSession(owner, initialSession);
  const { entries } = history();
  const single = {
    ...windowInfo,
    hasIncompleteRows: true,
    rowCount: 1,
    conflictingMetadata: false,
  };
  const [session, select] = createSignal<CombinedSession>();
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={session()}
        userId={owner}
        queueReady={ready}
        paused={false}
        onTuneSelect={vi.fn()}
        currentRepertoire="b"
        instruments={queues}
        recentWindows={[single]}
        selectedWindow={single}
        todayWindow={single}
        onSelectLatestQueue={() => {
          select(undefined);
        }}
        preview={{
          rows: [{ title: "Banjo only", has_staged: 0, recall_eval: null }],
          loading: false,
          failed: false,
          missing: false,
        }}
        combinedHistory={{
          entries,
          current: session() ? entries[0].key : undefined,
          onSelect: () => {
            select(entries[0].session);
          },
        }}
      />
    );
  });
  const trigger = screen.getByTestId("practice-queue-picker");
  const submit = screen.getByTestId("submit-evaluations-button");
  const flashcards = screen.getByTestId("flashcard-mode-switch");
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", {
    name: "Select Practice Queue",
  });
  const preview = () =>
    within(dialog).getByRole("list", { name: "Tunes in this queue" });
  expect(preview().textContent).toContain("Banjo only");
  const date = within(dialog).getByLabelText("Custom Date");
  fireEvent.input(date, { target: { value: "2026-12-18" } });
  fireEvent.click(
    within(dialog).getByRole("button", { name: /1 tune.*Irish Tenor Banjo/ })
  );
  await waitFor(() => expect(preview().textContent).toContain("The Butterfly"));
  expect(screen.getByTestId("submit-evaluations-button")).toBe(submit);
  expect(screen.getByTestId("flashcard-mode-switch")).toBe(flashcards);
  expect(
    within(dialog)
      .getByTestId("queue-latest-option")
      .hasAttribute("aria-current")
  ).toBe(false);
  await waitFor(() =>
    expect(
      within(dialog).getByTestId("queue-latest-option").matches(":disabled")
    ).toBe(false)
  );
  fireEvent.click(within(dialog).getByTestId("queue-latest-option"));
  await waitFor(() => expect(preview().textContent).toContain("Banjo only"));
  expect(screen.getByRole("dialog", { name: "Select Practice Queue" })).toBe(
    dialog
  );
  expect(date).toHaveProperty("value", "2026-12-18");
  expect(screen.getByTestId("practice-queue-picker")).toBe(trigger);
  await waitFor(() =>
    expect(
      within(dialog)
        .getByRole("button", { name: "Close dialog" })
        .hasAttribute("disabled")
    ).toBe(false)
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
it("uses full names until a short name is set and retains full menu labels", async () => {
  const first = show(initialSession);
  const button = () => screen.getByTestId("practice-instrument-menu");
  expect(button().textContent).toContain("Irish Tenor Banjo");
  fireEvent.click(screen.getByText(/^Instruments ·/));
  fireEvent.input(screen.getByLabelText("Short name for Irish Tenor Banjo"), {
    target: { value: "Tenor" },
  });
  expect(button().textContent).toBe("Tenor");
  expect(button().getAttribute("aria-label")).toContain("Irish Tenor Banjo");
  first.unmount();
  show(initialSession);
  expect(button().textContent).toBe("Tenor");
  fireEvent.input(screen.getByLabelText("Short name for Irish Tenor Banjo"), {
    target: { value: "" },
  });
  expect(button().textContent).toBe("Irish Tenor Banjo");
});
it("keeps the instrument picker available in combined flashcards", async () => {
  render(() => {
    const [ready] = createResource(async () => true as const);
    return (
      <TestPracticeWorkspace
        session={initialSession}
        userId={owner}
        queueReady={ready}
        paused={false}
        onTuneSelect={vi.fn()}
        flashcardMode
      />
    );
  });
  const header = within(await screen.findByTestId("flashcard-header"));
  expect(header.getByTestId("practice-instrument-menu").textContent).toBe(
    "Irish Tenor Banjo"
  );
  fireEvent.change(header.getByTestId("practice-instrument-select"), {
    target: { value: "f" },
  });
  expect(header.getByTestId("practice-instrument-menu").textContent).toBe(
    "Irish Flute"
  );
});
