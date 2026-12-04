import {
  createContext,
  createSignal,
  type ParentComponent,
  useContext,
} from "solid-js";

export interface AudioPlayerTrack {
  referenceId: string;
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
  prepareTrackChange: () => Promise<void>;
  setPlayerSave: (
    track: AudioPlayerTrack,
    save: (() => Promise<void>) | null
  ) => void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue>();

export const AudioPlayerProvider: ParentComponent = (props) => {
  const [currentTrack, setCurrentTrack] = createSignal<AudioPlayerTrack | null>(
    null
  );

  let returnFocus: HTMLElement | null = null;
  let saveBeforeChange: (() => Promise<void>) | null = null;
  const value: AudioPlayerContextValue = {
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
      if (origin)
        (origin.isConnected
          ? origin
          : document.getElementById(origin.id)
        )?.focus({ preventScroll: true });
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
