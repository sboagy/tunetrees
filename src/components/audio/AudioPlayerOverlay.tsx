/** Viewport-bounded recording dialog. Wait for pending player saves before returning focus. */
import { type Component, createSignal, lazy, Show, Suspense } from "solid-js";
import { PlayerWindow } from "@/components/player/PlayerWindow";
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
          <PlayerWindow
            player="audio"
            title={track.referenceTitle}
            onClose={handleClose}
            closeRef={(button) => {
              closeButton = button;
            }}
          >
            <Show when={closingTrack() === track}>
              <output class="block text-sm text-foreground">Saving…</output>
            </Show>
            <Show when={closeError()?.track === track}>
              <p role="alert" class="text-sm text-destructive">
                {closeError()?.message}
              </p>
            </Show>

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
          </PlayerWindow>
        </dialog>
      )}
    </Show>
  );
};

export default AudioPlayerOverlay;
