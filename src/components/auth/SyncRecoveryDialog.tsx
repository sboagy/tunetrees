/** Practice guidance and the shared, explicit local reset confirmation (A3/A4, E4a, B1a). */
import { createSignal, onCleanup, Show } from "solid-js";
import { toast } from "solid-sonner";
import { useAuth } from "@/lib/auth/AuthContext";
import {
  type ResetReview,
  ResetReviewChangedError,
  reviewLocalReset,
} from "@/lib/sync/reset-review";
import {
  AlertDialog,
  AlertDialogCloseButton,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function SyncRecoveryDialog(props: {
  initial: "help" | "reset";
  onClose: () => void;
  returnFocus?: () => void;
}) {
  const { user, localDb, isAnonymous, forceCleanLocalReset } = useAuth();
  const owner = user()?.id;
  const account = user()?.email ?? "this account";
  const [online, setOnline] = createSignal(navigator.onLine);
  const update = () => setOnline(navigator.onLine);
  globalThis.addEventListener("online", update);
  globalThis.addEventListener("offline", update);
  onCleanup(() => {
    globalThis.removeEventListener("online", update);
    globalThis.removeEventListener("offline", update);
  });

  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [acknowledged, setAcknowledged] = createSignal(false);
  const [review, setReview] = createSignal<ResetReview>();
  const current = () =>
    owner && user()?.id === owner && !isAnonymous() && localDb();
  const count = () => review()?.outstanding;
  function outstandingMessage() {
    const changes = count();
    if (changes == null) return "Couldn’t count outstanding changes.";
    if (changes === 1) return "1 local change is awaiting confirmation.";
    return `${changes} local changes are awaiting confirmation.`;
  }
  const needsAcknowledgement = () => count() !== 0;
  let cancel: HTMLButtonElement | undefined;

  function beginReview() {
    const db = current();
    if (!db || !owner) return;
    setAcknowledged(false);
    setReview(reviewLocalReset(owner, db));
    cancel?.focus();
  }
  if (props.initial === "reset") beginReview();

  function close() {
    if (!busy()) props.onClose();
  }

  async function reset() {
    const reviewed = review();
    if (
      !reviewed ||
      busy() ||
      !online() ||
      !navigator.onLine ||
      current() !== reviewed.db ||
      (needsAcknowledgement() && !acknowledged())
    )
      return;
    setBusy(true);
    try {
      await forceCleanLocalReset(reviewed);
      toast.success("Local database restored");
      props.onClose();
    } catch (cause) {
      console.error("Local reset could not finish", cause);
      setError(
        cause instanceof ResetReviewChangedError
          ? cause.message
          : "Couldn’t finish the reset. Close this message and check Database Status before trying again."
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <AlertDialogContent
        role="alertdialog"
        class="max-w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-y-auto break-words gap-3 p-4"
        onPointerDownOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (props.returnFocus) {
            event.preventDefault();
            props.returnFocus();
          }
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle class="pr-12">
            {review()
              ? "Reset this device’s local database?"
              : "Restore practice sync"}
          </AlertDialogTitle>
          <AlertDialogCloseButton disabled={busy()} />
          <AlertDialogDescription>
            {review()
              ? `TuneTrees will erase the local database for ${account} on this device and download a fresh copy. This reset leaves the server and your other devices unchanged.`
              : "This device can’t pick up the latest practice changes. A full download alone won’t fix this interruption."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div class="space-y-3 text-sm">
          <Show
            when={review()}
            fallback={
              <ol class="list-decimal space-y-2 pl-5">
                <li>
                  Check your recent practice, ratings and notes on another
                  device that has finished syncing.
                </li>
                <li>
                  Keep a separate copy of anything that exists only on this
                  device.
                </li>
                <li>
                  If everything you need is safe, reset this device’s local
                  database and wait for the download to finish.
                </li>
              </ol>
            }
          >
            <p class="font-semibold">
              You will lose any changes saved only on this device, including
              unsynced ratings and notes.
            </p>
            <Show
              when={needsAcknowledgement()}
              fallback={
                <p>
                  No uploads are queued. Check that everything you need is on
                  the server or backed up before resetting.
                </p>
              }
            >
              <p>{outstandingMessage()}</p>
              <label class="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  checked={acknowledged()}
                  disabled={busy()}
                  onChange={(e) => setAcknowledged(e.currentTarget.checked)}
                />
                <span>I understand that I may lose these changes.</span>
              </label>
            </Show>
          </Show>
          <p>
            If you’re unsure, keep your local data and contact TuneTrees
            support.
          </p>
          <Show when={!online()}>
            <p>Connect to the internet to reset this device.</p>
          </Show>
          <Show
            when={
              !busy() &&
              (!current() || (review() && review()?.db !== current()))
            }
          >
            <p>
              The account or database is unavailable or has changed. Close this
              message and check the account.
            </p>
          </Show>
          <Show when={error()}>
            <p role="alert">{error()}</p>
          </Show>
          <Show when={busy()}>
            <output>Resetting and downloading your data…</output>
          </Show>
        </div>
        <AlertDialogFooter class="gap-2">
          <Button
            ref={cancel}
            data-testid="sync-recovery-dismiss"
            variant="outline"
            disabled={busy()}
            onClick={close}
          >
            {review() ? "Cancel" : "Close"}
          </Button>
          <Show
            when={review()}
            fallback={
              <Button
                data-testid="review-local-reset"
                disabled={!online() || !current()}
                onClick={beginReview}
              >
                Reset Local Database…
              </Button>
            }
          >
            <Button
              variant="destructive-ghost"
              data-testid="confirm-local-reset"
              disabled={
                !online() ||
                busy() ||
                !!error() ||
                current() !== review()?.db ||
                (needsAcknowledgement() && !acknowledged())
              }
              onClick={reset}
            >
              Reset Local Database
            </Button>
          </Show>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
