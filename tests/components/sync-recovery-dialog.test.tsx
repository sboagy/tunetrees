/** Review local work before replacing this account's database from either entry point. */
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal, Show } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SyncRecoveryDialog } from "@/components/auth/SyncRecoveryDialog";
import { assertResetReview, type ResetReview } from "@/lib/sync/reset-review";

const db = { get: vi.fn() };
const reset = vi.fn();
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    localDb: () => db,
    user: () => ({ id: "a", email: "a@example.test" }),
    isAnonymous: () => false,
    forceCleanLocalReset: reset,
  }),
}));
vi.mock("solid-sonner", () => ({ toast: { success: vi.fn() } }));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  db.get.mockReturnValue({ count: 0 });
  reset.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function open(initial: "help" | "reset" = "reset") {
  const user = userEvent.setup();
  const [visible, setVisible] = createSignal(true);
  render(() => (
    <Show when={visible()}>
      <SyncRecoveryDialog initial={initial} onClose={() => setVisible(false)} />
    </Show>
  ));
  return user;
}
const confirmButton = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: "Reset Local Database",
  });
it("explains recovery before confirmation, focuses Cancel and lets Escape preserve everything", async () => {
  const user = open("help");
  expect(screen.getByText(/another device/)).toBeTruthy();
  await user.click(
    screen.getByRole("button", { name: "Reset Local Database…" })
  );
  expect(screen.getByText(/a@example.test/)).toBeTruthy();
  expect(confirmButton().disabled).toBe(false);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" })
    )
  );
  await user.keyboard("{Escape}");
  expect(reset).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
it("uses Cancel as initial focus and leaves a direct menu reset untouched", async () => {
  const user = open();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  await user.click(cancel);
  expect(reset).not.toHaveBeenCalled();
});
it("requires explicit acknowledgement for outstanding changes, then allows reset", async () => {
  db.get.mockReturnValue({ count: 3 });
  const user = open();
  expect(screen.getByText(/3 local changes/)).toBeTruthy();
  expect(confirmButton().disabled).toBe(true);
  await user.click(screen.getByRole("checkbox"));
  await user.click(confirmButton());
  expect(reset).toHaveBeenCalledExactlyOnceWith({
    db,
    owner: "a",
    outstanding: 3,
  });
});
it("treats an unknown count as risky", () => {
  db.get.mockReturnValue(undefined);
  open();
  expect(screen.getByText(/Couldn’t count/)).toBeTruthy();
  expect(confirmButton().disabled).toBe(true);
});
it("disables reset on disconnect", () => {
  open();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  globalThis.dispatchEvent(new Event("offline"));
  expect(confirmButton().disabled).toBe(true);
  expect(screen.getByText(/Connect to the internet/)).toBeTruthy();
});
it("rejects a stale account, database, connection or outstanding count at the destructive boundary", () => {
  const review: ResetReview = {
    owner: "a",
    db: db as unknown as ResetReview["db"],
    outstanding: 0,
  };
  expect(() => assertResetReview(review, "a", review.db)).not.toThrow();
  expect(() => assertResetReview(review, "b", review.db)).toThrow();
  expect(() => assertResetReview(review, "a", null)).toThrow();
  db.get.mockReturnValue({ count: 1 });
  expect(() => assertResetReview(review, "a", review.db)).toThrow();
  db.get.mockReturnValue({ count: 0 });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(() => assertResetReview(review, "a", review.db)).toThrow();
});
