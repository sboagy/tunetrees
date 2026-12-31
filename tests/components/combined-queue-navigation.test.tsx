/** Exercise instrument selection, device-local history and navigation through the shared queue picker. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { InstrumentChoices } from "@/components/practice/InstrumentChoices";
import { QueueDateSelector } from "@/components/practice/QueueDateSelector";
import { resolveCombinedWindow } from "@/lib/goals/combined-queue";
import {
  combinedHistory,
  leaveCombinedSession,
  readShortName,
  saveCombinedSession,
  saveShortName,
} from "@/lib/utils/combined-queue-storage";
import { createQueueWindow } from "@/lib/utils/practice-day";

const instruments = [
  { repertoireId: "f", label: "Irish Flute" },
  { repertoireId: "b", label: "Irish Tenor Banjo" },
  { repertoireId: "h", label: "Harmonica (Irish)" },
];
const owner = "dropdown-player";
const windowInfo = createQueueWindow(
  "2026-12-20",
  "UTC",
  new Date("2026-12-20T12:30:00Z")
);
const session = {
  queues: instruments.map((item) => ({
    ...item,
    window: windowInfo,
    unstarted: item.repertoireId !== "b",
  })),
  plan: new Map([["Bells", "b"]]),
  choices: new Map([["Bells", "f"]]),
  preferred: "b",
  limit: 10,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(`TT_COMBINED_QUEUES:${owner}`);
  localStorage.removeItem(`TT_INSTRUMENT_SHORT_NAME:${owner}:b`);
});
function display() {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const select = vi.fn();
  render(() => {
    const [active, setActive] = createSignal("b");
    return (
      <InstrumentChoices
        title="Bells"
        options={instruments}
        active={active()}
        select={(id) => {
          select(id);
          setActive(id);
        }}
        disabled={false}
        state={(id) =>
          id === "h" ? "Add to repertoire" : id === "b" ? "Set" : "Submitted"
        }
        rating={(id) => (id === "b" ? "Good" : "Easy")}
      />
    );
  });
  return select;
}
it("shows the current rating and full names, and switches the row from the keyboard", async () => {
  const select = display();
  const trigger = screen.getByTestId("practice-instrument-menu");
  expect(trigger.textContent).toContain("Banjo");
  expect(trigger.getAttribute("aria-label")).toMatch(
    /Irish Tenor Banjo · Good · Pending/
  );
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  const flute = await screen.findByRole("menuitemradio", {
    name: /Irish Flute.*Easy · Submitted/,
  });
  expect(screen.getByTestId("instrument-b").getAttribute("aria-checked")).toBe(
    "true"
  );
  expect(screen.getByTestId("instrument-h").textContent).toContain(
    "Add to repertoire"
  );
  fireEvent.keyDown(flute, { key: "Enter" });
  expect(select).toHaveBeenCalledWith("f");
  expect(trigger.textContent).toContain("Flute");
  expect(screen.getByTestId("practice-instrument-menu")).toBe(trigger);
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
it("keeps the native phone selection in sync with the active instrument", () => {
  const select = display();
  const control = screen.getByTestId("practice-instrument-select");
  expect(control).toHaveProperty("value", "b");
  fireEvent.change(control, { target: { value: "f" } });
  expect(select).toHaveBeenCalledWith("f");
  expect(control).toHaveProperty("value", "f");
  expect(control.querySelector("option:checked")?.textContent).toContain(
    "Easy · Submitted"
  );
});
it("scopes short names to the owner and repertoire and allows clearing them", () => {
  saveShortName(owner, "b", " Tenor ");
  expect(readShortName(owner, "b")).toBe("Tenor");
  expect(readShortName(owner, "b2")).toBe("");
  expect(readShortName("other", "b")).toBe("");
  saveShortName(owner, "b", " ");
  expect(readShortName(owner, "b")).toBe("");
});
it("restores exact windows, tune order and per-tune choices only for the owner", () => {
  saveCombinedSession(owner, session);
  const saved = combinedHistory(owner, instruments);
  expect(saved.entries[0].session).toEqual(session);
  expect(saved.active).toBe(saved.entries[0].key);
  expect(combinedHistory("someone-else", instruments).entries).toEqual([]);
  expect(combinedHistory(owner, instruments.slice(1)).entries).toEqual([]);
});
it("updates the same combination and keeps it in the picker after returning to one repertoire", () => {
  saveCombinedSession(owner, session);
  saveCombinedSession(owner, {
    ...session,
    choices: new Map([["Bells", "b"]]),
  });
  leaveCombinedSession(owner);
  const saved = combinedHistory(owner, instruments);
  expect(saved.active).toBeUndefined();
  expect(saved.entries).toHaveLength(1);
  expect(saved.entries[0].session.choices.get("Bells")).toBe("b");
});
it("opens a saved combination without starting a new queue", () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const onSelect = vi.fn();
  saveCombinedSession(owner, session);
  const { entries } = combinedHistory(owner, instruments);
  const prepareStart = vi.fn();
  render(() => (
    <QueueDateSelector
      isOpen
      recentWindows={[]}
      hasMoreRecentQueues={false}
      onSelectDate={vi.fn()}
      onClose={vi.fn()}
      onReset={vi.fn()}
      prepareStart={prepareStart}
      combinedHistory={{ entries, onSelect }}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: /1 tune.*Irish Flute/ }));
  expect(onSelect).toHaveBeenCalledWith(entries[0].key);
  expect(prepareStart).not.toHaveBeenCalled();
});

const existingWindow = {
  ...windowInfo,
  conflictingMetadata: false,
  hasIncompleteRows: true,
  rowCount: 1,
};
it("rejects a deleted queue even when a replacement has the same date and start", () => {
  expect(() =>
    resolveCombinedWindow(session.queues[1], [
      { ...existingWindow, createdAt: "2026-12-20T15:30:00Z" },
    ])
  ).toThrow(/Irish Tenor Banjo queue is no longer available/);
});
it("keeps an unplayed secondary repertoire virtual when resuming", () => {
  expect(resolveCombinedWindow(session.queues[0], [])).toEqual(
    session.queues[0]
  );
});
it("adopts the saved creation time when another instrument acquired its first entry", () => {
  const later = { ...existingWindow, createdAt: "2026-12-20T16:30:00Z" };
  expect(resolveCombinedWindow(session.queues[0], [later])).toMatchObject({
    unstarted: false,
    window: { createdAt: later.createdAt },
  });
});
it("ignores a broken stored plan without discarding valid combinations", () => {
  saveCombinedSession(owner, session);
  const key = `TT_COMBINED_QUEUES:${owner}`;
  const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
  stored.sessions.unshift({
    ...stored.sessions[0],
    plan: [["Bells", "unknown"]],
  });
  localStorage.setItem(key, JSON.stringify(stored));
  expect(combinedHistory(owner, instruments).entries).toHaveLength(1);
});
