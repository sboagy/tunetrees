/** Viewport-bounded recording dialog. Wait for pending player saves before returning focus. */
import { X } from "lucide-solid";
import { type Component, createSignal, lazy, Show, Suspense } from "solid-js";
import { Button } from "@/components/ui/button";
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
  const [expanded, setExpanded] = createSignal(false);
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
            setExpanded(false);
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
          class="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent p-4 open:flex backdrop:bg-foreground/35 backdrop:backdrop-blur-[2px]"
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
          <div
            data-testid="audio-player-window"
            class="relative flex h-full max-h-full w-full max-w-full flex-col overflow-auto rounded-lg border border-border bg-background text-foreground shadow-lg max-sm:h-full! max-sm:w-full! sm:h-[44rem] sm:min-h-[min(22rem,100%)] sm:w-[64rem] sm:min-w-[min(32rem,100%)]"
            classList={{
              "sm:resize": !expanded(),
              "h-full! w-full!": expanded(),
            }}
          >
            <div class="flex shrink-0 items-start justify-between gap-2 border-b border-border px-4 py-2">
              <div class="min-w-0">
                <p class="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
                  Audio Reference
                </p>
                <h3
                  class="truncate text-lg font-semibold text-foreground"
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
                  <p class="truncate text-sm text-muted-foreground">
                    {track.originalFilename}
                  </p>
                </Show>
              </div>

              <div class="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  class="hidden min-h-11 px-2 sm:inline-flex"
                  data-testid="audio-player-expand-button"
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded() ? "Restore" : "Expand"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  class="min-h-11 gap-1 px-2"
                  aria-label="Close Audio Player"
                  onClick={() => {
                    void handleClose();
                  }}
                  ref={closeButton}
                  data-testid="audio-player-close-button"
                >
                  Close
                  <X aria-hidden="true" class="size-4" />
                </Button>
              </div>
            </div>

            <Show when={closingTrack() === track}>
              <output class="block px-4 pt-2 text-sm text-foreground">
                Saving…
              </output>
            </Show>
            <Show when={closeError()?.track === track}>
              <p role="alert" class="px-4 pt-2 text-sm text-destructive">
                {closeError()?.message}
              </p>
            </Show>
            <div class="min-h-0 flex-1 overflow-auto p-4 [@media(max-height:24rem)]:flex-none [@media(max-height:24rem)]:overflow-visible">
              <Suspense
                fallback={
                  <div class="p-8 text-center text-sm text-muted-foreground">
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
