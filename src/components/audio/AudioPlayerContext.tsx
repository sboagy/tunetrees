/** Owns the active recording or embedded video and restores focus on dismissal. */
import {
  createContext,
  createEffect,
  createSignal,
  on,
  type ParentComponent,
  useContext,
} from "solid-js";

import { useAuth } from "@/lib/auth/AuthContext";
import type { AudioPositions } from "@/lib/media/audio-player-state";

export interface AudioPlayerTrack {
  referenceId: string;
  video?: { id: string; start: number };
  listenerId?: string;
  assetId?: string;
  referenceTitle: string;
  url: string;
  regionsJson?: string | null;
  durationSeconds?: number | null;
  contentType?: string | null;
  originalFilename?: string | null;
}

interface AudioPlayerContextValue {
  currentTrack: () => AudioPlayerTrack | null;
  openTrack: (track: AudioPlayerTrack, invoker?: HTMLElement) => void;
  closeTrack: () => void;
  sessionPositions: (track: AudioPlayerTrack) => AudioPositions | undefined;
  rememberPositions: (
    track: AudioPlayerTrack,
    positions: AudioPositions
  ) => void;
  prepareTrackChange: () => Promise<void>;
  setPlayerSave: (
    track: AudioPlayerTrack,
    save: (() => Promise<void>) | null
  ) => void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue>();

function sourceKey(track: AudioPlayerTrack) {
  return JSON.stringify([track.referenceId, track.url]);
}

export const AudioPlayerProvider: ParentComponent = (props) => {
  const [currentTrack, setCurrentTrack] = createSignal<AudioPlayerTrack | null>(
    null
  );

  let returnFocus: HTMLElement | null = null;
  let saveBeforeChange: (() => Promise<void>) | null = null;
  const { user, localDb } = useAuth();
  const positions = new Map<string, AudioPositions>();
  createEffect(
    on([() => user()?.id, localDb], ([owner, db], previous) => {
      if (!previous) return;
      const accountChanged = previous[0] !== owner;
      if (accountChanged) positions.clear();
      if (accountChanged || (previous[1] && previous[1] !== db)) {
        // Disposing the player freezes its auth-owned save before destroying media.
        // A replacement account must never inherit the track or its focus target.
        returnFocus = null;
        saveBeforeChange = null;
        setCurrentTrack(null);
      }
    })
  );
  const value: AudioPlayerContextValue = {
    sessionPositions(track) {
      if (track.assetId || track.listenerId !== user()?.id) return;
      return positions.get(sourceKey(track));
    },
    rememberPositions(track, next) {
      if (
        !track.assetId &&
        track === currentTrack() &&
        track.listenerId === user()?.id
      )
        positions.set(sourceKey(track), next);
    },
    currentTrack,
    openTrack: (track, invoker) => {
      returnFocus = invoker ?? null;
      saveBeforeChange = null;
      setCurrentTrack(track);
    },
    prepareTrackChange: async () => {
      await saveBeforeChange?.();
    },
    setPlayerSave(track, save) {
      if (currentTrack() === track) saveBeforeChange = save;
    },
    closeTrack: () => {
      saveBeforeChange = null;
      setCurrentTrack(null);
      const origin = returnFocus;
      returnFocus = null;
      if (!origin) return;
      const target = origin.isConnected
        ? origin
        : document.getElementById(origin.id);
      target?.focus({ preventScroll: true });
      // A collapsed sidebar keeps its reference buttons mounted but hidden.
      if (!target || document.activeElement !== target)
        document
          .getElementById("sidebar-panel-toggle")
          ?.focus({ preventScroll: true });
    },
  };

  return (
    <AudioPlayerContext.Provider value={value}>
      {props.children}
    </AudioPlayerContext.Provider>
  );
};

export function useAudioPlayer(): AudioPlayerContextValue {
  const context = useContext(AudioPlayerContext);
  if (!context) {
    throw new Error("useAudioPlayer must be used within AudioPlayerProvider");
  }
  return context;
}
