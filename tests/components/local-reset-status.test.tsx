/** Reset confirmation, progress and failure feedback with a deferred, non-destructive reset. */
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal, Show } from "solid-js";
import { toast } from "solid-sonner";
import { afterEach, expect, it, vi } from "vitest";
import {
  createLocalResetStatus,
  LocalResetStatus,
  type ReportResetProgress,
} from "@/components/auth/LocalResetStatus";
import { SyncRecoveryDialog } from "@/components/auth/SyncRecoveryDialog";
import {
  type ResetReview,
  ResetReviewChangedError,
} from "@/lib/sync/reset-review";
import { expectConsole } from "../helpers/expected-console";

const reset = vi.fn();
const db = { get: vi.fn() };
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    localDb: () => db,
    user: () => ({ id: "owner", email: "owner@example.test" }),
    isAnonymous: () => false,
    forceCleanLocalReset: reset,
  }),
}));
vi.mock("solid-sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function openReset(count: number, initial: "help" | "reset" = "reset") {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  db.get.mockReturnValue({ count });
  const [account, setAccount] = createSignal("owner");
  const [open, setOpen] = createSignal(true);
  let status!: ReturnType<typeof createLocalResetStatus>;
  let report!: ReportResetProgress;
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });

  render(() => {
    status = createLocalResetStatus(account);
    reset.mockImplementation((review: ResetReview) =>
      status.track(review.owner, (update) => {
        report = update;
        return pending;
      })
    );
    return (
      <>
        <LocalResetStatus status={status} />
        <Show when={open()}>
          <SyncRecoveryDialog
            initial={initial}
            onClose={() => setOpen(false)}
          />
        </Show>
      </>
    );
  });
  const user = userEvent.setup();
  return {
    user,
    status,
    setAccount,
    confirm: () => user.click(screen.getByTestId("confirm-local-reset")),
    advance: (step: Parameters<ReportResetProgress>[0]) => report(step),
    finish,
    fail,
  };
}

it("dismisses a zero-upload confirmation immediately and waits for the download", async () => {
  const flow = openReset(0);
  await flow.confirm();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  // The dialog releases aria-hidden on the app after its focus cleanup.
  expect((await screen.findByRole("status")).textContent).toMatch(
    /Checking local changes/
  );
  flow.advance("resetting");
  expect(screen.getByRole("status").textContent).toMatch(/Resetting/);
  flow.advance("downloading");
  expect(screen.getByRole("status").textContent).toMatch(/Downloading/);
  expect(toast.success).not.toHaveBeenCalled();
  flow.finish();
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(toast.success).toHaveBeenCalledExactlyOnceWith(
    "Local database restored"
  );
});

it("closes the acknowledged confirmation from Practice before the reset finishes", async () => {
  const flow = openReset(1, "help");
  await flow.user.click(screen.getByTestId("review-local-reset"));
  await flow.user.click(screen.getByRole("checkbox"));
  await flow.confirm();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(reset).toHaveBeenCalledOnce();
  flow.finish();
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
});

it("explains a canceled reset once without leaving a floating error", async () => {
  const flow = openReset(1);
  await flow.user.click(screen.getByRole("checkbox"));
  await flow.confirm();
  const error = new ResetReviewChangedError();
  expectConsole("error", "Local reset could not finish", error);
  flow.fail(error);
  await waitFor(() =>
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/Nothing was erased.*New changes/)
    )
  );
  expect(flow.status.error()).toBeUndefined();
  expect(toast.error).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps download guidance in Database Status until recovery", async () => {
  const flow = openReset(0);
  await flow.confirm();
  flow.advance("downloading");
  const error = new Error("offline");
  expectConsole("error", "Local reset could not finish", error);
  flow.fail(error);
  await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
  expect(flow.status.error()).toMatch(
    /Local data was cleared.*Force Full Sync Down/
  );
  expect(toast.error).toHaveBeenCalledWith(flow.status.error());
  expect(screen.queryByRole("alert")).toBeNull();
  flow.status.downloadComplete();
  expect(flow.status.error()).toBeUndefined();
  expect(screen.queryByRole("status")).toBeNull();
  expect(toast.success).not.toHaveBeenCalled();
});

it("drops the previous account's progress and late completion on sign-out", async () => {
  const flow = openReset(0);
  await flow.confirm();
  flow.setAccount("other");
  expect(screen.queryByRole("status")).toBeNull();
  flow.finish();
  await reset.mock.results[0].value;
  expect(toast.success).not.toHaveBeenCalled();
});
