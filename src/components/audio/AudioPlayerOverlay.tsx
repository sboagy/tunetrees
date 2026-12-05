import { X } from "lucide-solid";
import { type Component, createSignal, lazy, Show, Suspense } from "solid-js";
import { isRemovedAudioRecording } from "@/lib/media/audio-save-lifetime";
import { useAudioPlayer } from "./AudioPlayerContext";

const WaveformAudioPlayer = lazy(() => import("./WaveformAudioPlayer"));

export const AudioPlayerOverlay: Component = () => {
  const {
    currentTrack,
    closeTrack,
    prepareTrackChange,
    setPlayerSave,
    sessionPositions,
    rememberPositions,
  } = useAudioPlayer();
  const [closingTrack, setClosingTrack] =
    createSignal<ReturnType<typeof currentTrack>>(null);
  let dialog: HTMLDialogElement | undefined;
  let closeButton: HTMLButtonElement | undefined;
  const [closeError, setCloseError] = createSignal<{
    track: ReturnType<typeof currentTrack>;
    message: string;
  }>();

  const handleClose = async () => {
    const track = currentTrack();
    if (!track || closingTrack() === track) {
      return;
    }

    setCloseError(undefined);
    setClosingTrack(track);

    try {
      await prepareTrackChange();
      if (currentTrack() === track) {
        dialog?.close();
        closeTrack();
      }
    } catch (error) {
      if (currentTrack() === track)
        setCloseError({
          track,
          message: isRemovedAudioRecording(error)
            ? "This recording was removed. Close the player to leave."
            : "Couldn’t save your player changes. Close the player again to retry.",
        });
    } finally {
      if (closingTrack() === track) setClosingTrack(null);
    }
  };

  return (
    <Show keyed when={currentTrack()}>
      {(track) => (
        <dialog
          ref={(element) => {
            dialog = element;
            queueMicrotask(() => {
              if (!element.isConnected || element.open) return;
              element.showModal();
              closeButton?.focus();
            });
          }}
          aria-label="Audio player"
          onCancel={(event) => {
            event.preventDefault();
            void handleClose();
          }}
          class="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none items-end justify-center overflow-hidden border-0 bg-transparent p-2 open:flex backdrop:bg-slate-950/35 backdrop:backdrop-blur-[2px] sm:p-4 md:items-start md:p-6"
          data-testid="audio-player-overlay"
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close audio player overlay"
            onClick={() => {
              void handleClose();
            }}
            class="absolute inset-0 h-full w-full bg-transparent"
          />
          <div class="relative z-10 flex h-[min(44rem,calc(100dvh-2rem))] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div class="flex items-start justify-between gap-4 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
              <div class="min-w-0">
                <p class="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500 dark:text-slate-400">
                  Audio Reference
                </p>
                <h3
                  class="truncate text-lg font-semibold text-slate-900 dark:text-slate-50"
                  data-testid="audio-player-title"
                >
                  {track.referenceTitle}
                </h3>
                <Show
                  when={
                    track.originalFilename &&
                    track.originalFilename !== track.referenceTitle
                  }
                >
                  <p class="truncate text-sm text-slate-500 dark:text-slate-400">
                    {track.originalFilename}
                  </p>
                </Show>
              </div>

              <button
                type="button"
                onClick={() => {
                  void handleClose();
                }}
                class="inline-flex items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                ref={closeButton}
                data-testid="audio-player-close-button"
              >
                Close
                <X class="h-4 w-4" />
              </button>
            </div>

            <Show when={closingTrack() === track}>
              <output class="block px-4 pt-2 text-sm text-slate-700 dark:text-slate-200">
                Saving…
              </output>
            </Show>
            <Show when={closeError()?.track === track}>
              <p
                role="alert"
                class="px-4 pt-2 text-sm text-red-700 dark:text-red-300"
              >
                {closeError()?.message}
              </p>
            </Show>
            <div class="min-h-0 flex-1 overflow-auto p-2 sm:p-4">
              <Suspense
                fallback={
                  <div class="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-400">
                    Loading waveform...
                  </div>
                }
              >
                <WaveformAudioPlayer
                  track={track}
                  sessionPositions={sessionPositions(track)}
                  onPositionChange={(next) => rememberPositions(track, next)}
                  onPersistRequestChange={(handler) => {
                    setPlayerSave(track, handler);
                  }}
                />
              </Suspense>
            </div>
          </div>
        </dialog>
      )}
    </Show>
  );
};

export default AudioPlayerOverlay;
