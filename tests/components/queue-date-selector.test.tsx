/** Verify picker navigation, keyboard focus and confirmations against exact saved queues. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  QueueDateSelector,
  type QueueDateSelectorProps,
} from "@/components/practice/QueueDateSelector";
import { createQueueWindow } from "@/lib/utils/practice-day";

// Kobalte restores scroll position when releasing its modal scroll lock.
beforeEach(() => vi.spyOn(window, "scrollTo").mockImplementation(() => {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(props: Partial<QueueDateSelectorProps> = {}) {
  render(() => {
    const [open, setOpen] = createSignal(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Choose queue
        </button>
        <QueueDateSelector
          isOpen={open()}
          recentWindows={[]}
          hasMoreRecentQueues={false}
          onSelectDate={() => {}}
          onReset={() => {}}
          onClose={() => setOpen(false)}
          {...props}
        />
      </>
    );
  });
}

it("contains Tab navigation and keeps the picker open on Escape until Close is activated", async () => {
  const user = userEvent.setup();
  setup();
  const opener = screen.getByRole("button", { name: "Choose queue" });
  await user.click(opener);
  const help = screen.getByRole("button", { name: "Practice Queue Help" });
  const resize = screen.getByRole("button", { name: "Resize dialog" });
  await vi.waitFor(() => expect(document.activeElement).toBe(help));
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(resize);
  await user.tab();
  expect(document.activeElement).toBe(help);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await vi.waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

it("keeps the picker open on backdrop clicks and restores focus on Close", async () => {
  const user = userEvent.setup();
  setup();
  const opener = screen.getByRole("button", { name: "Choose queue" });
  await user.click(opener);
  fireEvent.pointerDown(screen.getByTestId("queue-date-selector-backdrop"), {
    pointerType: "mouse",
    button: 0,
  });
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Close dialog" }));
  await vi.waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

const saved = (zone: string) => ({
  ...createQueueWindow("2026-11-16", zone, new Date("2026-11-16T12:00:00Z")),
  rowCount: 3,
  hasIncompleteRows: true,
  conflictingMetadata: false,
});

it("lets the musician cancel leaving an older same-date queue and confirms only the reviewed action", async () => {
  const user = userEvent.setup(),
    older = saved("Europe/Paris"),
    newer = saved("America/New_York");
  const proceed = vi.fn(async () => {});
  const prepare = vi.fn(() => ({ ratings: 1, unrated: 2, proceed }));
  setup({
    selectedWindow: older,
    todayWindow: newer,
    recentWindows: [newer, older],
    prepareStart: prepare,
  });
  await user.click(screen.getByRole("button", { name: "Choose queue" }));
  expect(prepare).not.toHaveBeenCalled();
  const open = screen.getByRole("button", { name: "Open Today’s Queue" });
  await user.click(open);
  const modal = screen.getByRole("alertdialog");
  expect(modal.textContent).toContain("2 tunes are still to practice");
  expect(modal.textContent).toContain("1 rating is waiting for Submit");
  expect(modal.textContent).toContain("Europe/Paris");
  expect(modal.textContent).toContain("America/New_York");
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" })
    )
  );
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(open));
  expect(proceed).not.toHaveBeenCalled();
  await user.click(open);
  await user.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Open Today’s Queue",
    })
  );
  await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    await screen.findByRole("dialog", { name: "Select Practice Queue" })
  ).toBeTruthy();
  expect(proceed).toHaveBeenCalledOnce();
});

it("keeps the exact current queue quiet even when it contains unfinished work", async () => {
  const current = saved("Europe/Paris"),
    prepareStart = vi.fn();
  setup({
    selectedWindow: current,
    todayWindow: current,
    recentWindows: [current],
    prepareStart,
  });
  await userEvent.click(screen.getByRole("button", { name: "Choose queue" }));
  expect(screen.getByText("Today’s Queue Is Open")).toBeTruthy();
  expect(screen.queryByTestId("practice-start-queue")).toBeNull();
  expect(prepareStart).not.toHaveBeenCalled();
});

it("retries a failed save inside the picker without allocating a second queue", async () => {
  const user = userEvent.setup();
  let pending = false;
  const proceed = vi.fn(async () => {
    pending = true;
    throw new Error("Disk full");
  });
  const save = vi.fn(async () => {
    pending = false;
  });
  setup({
    getSaveRecovery: () => (pending ? save : undefined),
    prepareStart: () => ({
      unrated: 0,
      ratings: 0,
      proceed,
    }),
  });
  await user.click(screen.getByRole("button", { name: "Choose queue" }));
  await user.click(screen.getByRole("button", { name: "Start New Queue" }));
  expect(screen.getByRole("alert").textContent).toBe("Disk full");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Retry Saving",
    })
  );
  await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    await screen.findByRole("dialog", { name: "Select Practice Queue" })
  ).toBeTruthy();
  expect(proceed).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
});

it("refreshes the default queue and leaves the picker open on the older selection", async () => {
  const user = userEvent.setup();
  const older = saved("Europe/Paris");
  const target = saved("America/New_York");
  const onReset = vi.fn(async () => "Queue refreshed.");
  setup({
    selectedWindow: older,
    destination: target,
    recentWindows: [target, older],
    onReset,
  });
  await user.click(screen.getByRole("button", { name: "Choose queue" }));
  const refresh = screen.getByRole("button", { name: "Refresh Queue" });
  await user.click(refresh);
  const prompt = screen.getByRole("alertdialog");
  expect(prompt.textContent).toContain("America/New_York");
  await user.click(
    within(prompt).getByRole("button", { name: "Refresh Queue" })
  );
  expect(onReset).toHaveBeenCalledOnce();
  const picker = await screen.findByRole("dialog", {
    name: "Select Practice Queue",
  });
  expect(
    within(picker).getByRole("button", { current: true }).textContent
  ).toContain("Europe/Paris");
  expect(within(picker).getByText("Queue refreshed.")).toBeTruthy();
  await vi.waitFor(() => expect(document.activeElement).toBe(refresh));
});

it("keeps browsing and returns from expandable Help to the same picker", async () => {
  const user = userEvent.setup();
  const older = saved("Europe/Paris"),
    latest = saved("America/New_York");
  const [current, select] = createSignal(latest);
  setup({
    recentWindows: [latest, older],
    get selectedWindow() {
      return current();
    },
    onSelectDate: (_, start) => {
      expect(start).toBe(older.windowStartUtc);
      select(older);
    },
    get preview() {
      return {
        loading: false,
        failed: false,
        missing: false,
        rows: [
          {
            title: current() === older ? "The Banshee" : "The Butterfly",
            recall_eval: null,
            has_staged: 0,
            completed_at: "2026-11-16",
          },
          { title: "The Kesh", recall_eval: "again", has_staged: 1 },
        ],
      };
    },
  });
  await user.click(screen.getByText("Choose queue"));
  expect(screen.getByText("The Butterfly")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /Europe\/Paris/ }));
  expect(screen.getByText("The Banshee")).toBeTruthy();
  expect(screen.getByText("Unsubmitted")).toBeTruthy();
  const help = screen.getByRole("button", { name: "Practice Queue Help" });
  await user.click(help);
  const guide = await screen.findByRole("dialog", { name: "Practice Help" });
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(
      within(guide).getByRole("heading", { name: "Practice Help" })
    )
  );
  const article = within(guide).getByRole("article");
  expect(article.textContent).toContain(
    "a saved list of tunes from your repertoire"
  );
  expect(
    within(article).getByText("Daily practice").closest("details")
  ).toBeNull();
  expect(
    within(article).getByText("Practice when you like").closest("details")
  ).toBeNull();
  const summary = within(guide).getByText(
    "How do I play a submitted tune again?"
  );
  expect(summary.closest("details")?.open).toBe(false);
  await user.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(help));
  expect(screen.getByText("The Banshee")).toBeTruthy();
});

it("confirms only the reviewed row, cancelling first without switching queues", async () => {
  const user = userEvent.setup();
  const older = saved("Europe/Paris"),
    latest = saved("America/New_York");
  const proceed = vi.fn(async () => {});
  const prepareDelete = vi.fn(() => ({
    ratings: 2,
    hasText: true,
    localOnly: false,
    proceed,
  }));
  const navigate = vi.fn();
  setup({
    recentWindows: [latest, older],
    selectedWindow: latest,
    prepareDelete,
    onSelectDate: navigate,
  });
  await user.click(screen.getByText("Choose queue"));
  const more = screen.getByRole("button", {
    name: /More Actions.*Europe\/Paris/,
  });
  const request = async () => {
    await user.click(more);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete Queue" })
    );
    return screen.findByRole("alertdialog");
  };
  const prompt = await request();
  expect(prompt.textContent).toContain("Europe/Paris");
  expect(prompt.textContent).toContain("sync them before deleting");
  expect(prompt.textContent).toContain(
    "2 unsubmitted ratings and unsaved notes or practice details"
  );
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(screen.getByText("Cancel"))
  );
  await user.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.activeElement).toBe(more));
  expect(proceed).not.toHaveBeenCalled();
  const confirm = await request();
  await user.click(
    within(confirm).getByRole("button", { name: "Delete Queue" })
  );
  expect(prepareDelete).toHaveBeenCalledWith(older);
  expect(proceed).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  expect(
    (await screen.findByRole("button", { current: true })).textContent
  ).toContain("America/New_York");
});

it("explains a device-only empty queue and lets the keyboard cancel safely", async () => {
  const user = userEvent.setup();
  const empty = { ...saved("UTC"), rowCount: 0, hasIncompleteRows: false };
  const proceed = vi.fn();
  setup({
    selectedWindow: empty,
    recentWindows: [empty],
    prepareDelete: () => ({
      ratings: 0,
      hasText: false,
      localOnly: true,
      proceed,
    }),
  });
  await user.click(screen.getByText("Choose queue"));
  const more = screen.getByRole("button", { name: /^More Actions/ });
  more.focus();
  await user.keyboard("{Enter}");
  const item = await screen.findByRole("menuitem", { name: "Delete Queue" });
  await vi.waitFor(() => expect(document.activeElement).toBe(item));
  await user.keyboard("{Enter}");
  const prompt = await screen.findByRole("alertdialog");
  expect(prompt.textContent).toContain("no unsubmitted ratings");
  expect(prompt.textContent).toContain("saved only on this device");
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(screen.getByText("Cancel"))
  );
  await user.keyboard("{Enter}");
  await vi.waitFor(() => expect(document.activeElement).toBe(more));
  expect(proceed).not.toHaveBeenCalled();
});

it("does not announce an empty inventory during the first download", async () => {
  const user = userEvent.setup();
  setup({
    queuesLoading: true,
    startUnavailableReason: "Loading saved queues…",
  });
  await user.click(screen.getByText("Choose queue"));
  expect(screen.queryByText("No saved queues on this device.")).toBeNull();
  expect(screen.getByText("Loading saved queues…")).toBeTruthy();
  expect(
    screen.getByTestId("practice-start-queue").hasAttribute("disabled")
  ).toBe(true);
});

it("offers a retry instead of an empty state when the first inventory read fails", async () => {
  const user = userEvent.setup();
  const retryLoad = vi.fn();
  setup({
    retryLoad,
    startUnavailableReason: "Could not load your saved queues.",
  });
  await user.click(screen.getByText("Choose queue"));
  expect(screen.queryByText("No saved queues on this device.")).toBeNull();
  expect(
    screen.getByTestId("practice-start-queue").hasAttribute("disabled")
  ).toBe(true);
  await user.click(
    screen.getByRole("button", { name: "Retry Loading Queues" })
  );
  expect(retryLoad).toHaveBeenCalledOnce();
});
