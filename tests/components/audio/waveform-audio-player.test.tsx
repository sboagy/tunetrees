/** Exercises player transport, keyboard controls and recording saves with a deterministic WaveSurfer. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SqliteDatabase } from "@/lib/db/client-sqlite";
import { persistDb } from "@/lib/db/client-sqlite";
import { createAudioSaveLifetime } from "@/lib/media/audio-save-lifetime";
import {
  AudioPlayerProvider,
  type AudioPlayerTrack,
  useAudioPlayer,
} from "../../../src/components/audio/AudioPlayerContext";
import WaveformAudioPlayer from "../../../src/components/audio/WaveformAudioPlayer";
import { expectConsole } from "../../helpers/expected-console";

type MockRegion = {
  id: string;
  start: number;
  end?: number | null;
  color?: string | null;
  content?: string | HTMLElement;
  remove: () => void;
};

const {
  audioPauseMock,
  audioLoadMock,
  audioRemoveAttributeMock,
  emitWaveEvent,
  emitRegionEvent,
  getMediaVaultBlob,
  resetMocks,
  revokeObjectUrlMock,
  createObjectUrlMock,
  waveSurferInstance,
  regionsPluginInstance,
  updateAudioAssetState,
  toastError,
} = vi.hoisted(() => {
  const waveHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const regionHandlers = new Map<string, Array<(...args: unknown[]) => void>>();
  let mockRegions: MockRegion[] = [];

  const registerHandler = (
    registry: Map<string, Array<(...args: unknown[]) => void>>,
    event: string,
    handler: (...args: unknown[]) => void
  ) => {
    const handlers = registry.get(event) || [];
    handlers.push(handler);
    registry.set(event, handlers);
    return () => {
      const nextHandlers = (registry.get(event) || []).filter(
        (candidate) => candidate !== handler
      );
      registry.set(event, nextHandlers);
    };
  };

  const emit = (
    registry: Map<string, Array<(...args: unknown[]) => void>>,
    event: string,
    ...args: unknown[]
  ) => {
    for (const handler of registry.get(event) || []) {
      handler(...args);
    }
  };

  const audioPauseMock = vi.fn();
  const audioLoadMock = vi.fn();
  const audioRemoveAttributeMock = vi.fn();
  const updateAudioAssetState = vi.fn(
    (
      _db: unknown,
      target: { referenceId: string },
      merge: (json: string | null) => string | null
    ): "missing" | "updated" | "unchanged" => {
      const previous = savedRows.get(target.referenceId) ?? null;
      const result = merge(previous);
      if (result === previous) return "unchanged";
      savedRows.set(target.referenceId, result);
      return "updated";
    }
  );
  const toastError = vi.fn();
  const getMediaVaultBlob = vi.fn<() => Promise<Blob | null>>(async () => null);
  const createObjectUrlMock = vi.fn(() => "blob:pinned-audio");
  const revokeObjectUrlMock = vi.fn();

  const regionsPluginInstance = {
    addRegion: vi.fn(
      (config: {
        id: string;
        start: number;
        end?: number;
        color?: string;
        content?: string | HTMLElement;
      }) => {
        const region: MockRegion = {
          id: config.id,
          start: config.start,
          end: config.end ?? null,
          color: config.color ?? null,
          content: config.content,
          remove: () => {
            mockRegions = mockRegions.filter(
              (candidate) => candidate !== region
            );
            emit(regionHandlers, "region-removed", region);
          },
        };

        mockRegions.push(region);
        emit(regionHandlers, "region-created", region);
        return region;
      }
    ),
    getRegions: vi.fn(() => mockRegions),
    clearRegions: vi.fn(() => {
      mockRegions = [];
    }),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
      registerHandler(regionHandlers, event, handler)
    ),
  };

  const waveSurferInstance = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
      registerHandler(waveHandlers, event, handler)
    ),
    setPlaybackRate: vi.fn(),
    setTime: vi.fn(),
    getCurrentTime: vi.fn(() => 0),
    play: vi.fn(async () => undefined),
    pause: vi.fn(),
    zoom: vi.fn(),
    toggleInteraction: vi.fn(),
    getDuration: vi.fn(() => 180),
    getWidth: vi.fn(() => 900),
    isPlaying: vi.fn(() => false),
    destroy: vi.fn(),
  };

  const resetMocks = () => {
    waveHandlers.clear();
    regionHandlers.clear();
    mockRegions = [];

    audioPauseMock.mockClear();
    audioLoadMock.mockClear();
    audioRemoveAttributeMock.mockClear();
    getMediaVaultBlob.mockClear();
    getMediaVaultBlob.mockResolvedValue(null);
    createObjectUrlMock.mockClear();
    revokeObjectUrlMock.mockClear();
    updateAudioAssetState.mockClear();
    toastError.mockClear();
    regionsPluginInstance.addRegion.mockClear();
    regionsPluginInstance.getRegions.mockClear();
    regionsPluginInstance.getRegions.mockImplementation(() => mockRegions);
    regionsPluginInstance.clearRegions.mockClear();
    regionsPluginInstance.on.mockClear();
    waveSurferInstance.on.mockClear();
    waveSurferInstance.setPlaybackRate.mockClear();
    waveSurferInstance.setTime.mockClear();
    waveSurferInstance.play.mockClear();
    waveSurferInstance.pause.mockClear();
    waveSurferInstance.zoom.mockClear();
    waveSurferInstance.getDuration.mockClear();
    waveSurferInstance.isPlaying.mockReturnValue(false);
    waveSurferInstance.getCurrentTime.mockReturnValue(0);
    waveSurferInstance.destroy.mockClear();
  };

  return {
    audioPauseMock,
    audioLoadMock,
    audioRemoveAttributeMock,
    emitRegionEvent: (event: string, ...args: unknown[]) =>
      emit(regionHandlers, event, ...args),
    emitWaveEvent: (event: string, ...args: unknown[]) =>
      emit(waveHandlers, event, ...args),
    getMediaVaultBlob,
    resetMocks,
    revokeObjectUrlMock,
    createObjectUrlMock,
    waveSurferInstance,
    regionsPluginInstance,
    updateAudioAssetState,
    toastError,
  };
});

vi.mock("solid-sonner", () => ({
  toast: {
    error: toastError,
  },
}));

const savedRows = new Map<string, string | null>();
const testDb = {} as SqliteDatabase;
let listener = () => "listener";
let audioLifetime: ReturnType<typeof createAudioSaveLifetime>;

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    session: () => ({ access_token: "test-token" }),
    localDb: () => testDb,
    registerAudioSave: audioLifetime.register,
    user: () => ({ id: listener() }),
  }),
}));

vi.mock("@/lib/db/client-sqlite", () => ({
  persistDb: vi.fn(async () => {}),
}));

vi.mock("@/lib/db/queries/media-assets", () => ({
  updateAudioAssetState,
}));

vi.mock("@/lib/media/media-vault", () => ({
  getMediaVaultBlob,
}));

vi.mock("wavesurfer.js", () => ({
  default: {
    create: vi.fn(() => waveSurferInstance),
    definePlugin: () => ({
      create: () => ({ setPosition: vi.fn(), setActiveLoop: vi.fn() }),
    }),
  },
}));

vi.mock("wavesurfer.js/dist/plugins/regions.esm.js", () => ({
  default: {
    create: vi.fn(() => regionsPluginInstance),
  },
}));

class MockAudioElement {
  src: string;
  preload = "";
  crossOrigin: string | null = null;
  duration = 180;
  get ended() {
    return false;
  }
  pause = audioPauseMock;
  load = audioLoadMock;
  removeAttribute = audioRemoveAttributeMock;
  preservesPitch?: boolean;
  mozPreservesPitch?: boolean;
  webkitPreservesPitch?: boolean;

  constructor(src: string) {
    this.src = src;
  }
}

const originalAudio = globalThis.Audio;
const originalPrompt = globalThis.prompt;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const promptMock =
  vi.fn<(message?: string, defaultValue?: string) => string | null>();

function UploadedAudioPlayer(props: { track: AudioPlayerTrack }) {
  const track = props.track;
  savedRows.set(track.referenceId, track.regionsJson ?? null);
  return (
    <WaveformAudioPlayer
      track={{
        ...track,
        listenerId: "listener",
        assetId: `asset-${track.referenceId}`,
      }}
    />
  );
}

function getLastPersistCall() {
  const target = updateAudioAssetState.mock.lastCall?.[1];
  if (!target) throw new Error("Expected a saved recording");
  const regionsJson = savedRows.get(target.referenceId);
  if (!regionsJson) throw new Error("Expected saved recording state");
  return { referenceId: target.referenceId, payload: { regionsJson } };
}

async function emitReadyAfterInit() {
  await waitFor(() => {
    expect(waveSurferInstance.on).toHaveBeenCalled();
  });

  // The player now resolves its media source asynchronously so it can check
  // the IndexedDB media vault before creating the Audio element. Flush one
  // microtask before and after the mocked ready event so document-level
  // listeners and Wavesurfer callbacks are fully wired before test actions run.
  emitWaveEvent("ready");
}

describe("WaveformAudioPlayer persistence", () => {
  beforeEach(() => {
    listener = () => "listener";
    audioLifetime = createAudioSaveLifetime(testDb, "listener");
    resetMocks();
    savedRows.clear();
    Object.defineProperty(globalThis, "Audio", {
      configurable: true,
      writable: true,
      value: MockAudioElement,
    });
    Object.defineProperty(globalThis, "prompt", {
      configurable: true,
      writable: true,
      value: promptMock,
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectUrlMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectUrlMock,
    });
    promptMock.mockReset();
    promptMock.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(globalThis, "Audio", {
      configurable: true,
      writable: true,
      value: originalAudio,
    });
    Object.defineProperty(globalThis, "prompt", {
      configurable: true,
      writable: true,
      value: originalPrompt,
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: originalCreateObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: originalRevokeObjectURL,
    });
  });

  it("restores a silent earlier Resume with an unplayable chosen start", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-end",
          referenceTitle: "At end",
          url: "/test.wav",
          regionsJson: JSON.stringify({
            version: 2,
            positions: { chosenStart: 240, playhead: 35 },
          }),
        }}
      />
    ));
    await emitReadyAfterInit();
    expect(
      screen.getByTestId("audio-player-play-toggle").textContent
    ).toContain("Resume");
    expect(
      screen.getByTestId("audio-player-restart-button").hasAttribute("disabled")
    ).toBe(true);
    expect(
      screen.getByTestId("audio-player-stop-button").hasAttribute("disabled")
    ).toBe(false);
    expect(waveSurferInstance.setTime).toHaveBeenLastCalledWith(35);
    expect(waveSurferInstance.play).not.toHaveBeenCalled();
    view.unmount();
    expect(updateAudioAssetState).not.toHaveBeenCalled();
  });

  it.each([
    { head: 20.01, label: "Play", destination: 20 },
    { head: 20.011, label: "Resume", destination: 20.011 },
    { head: 179.99, label: "Play", destination: 20 },
    { head: 179.989, label: "Resume", destination: 179.989 },
  ])(
    "restores $head seconds silently with $label at $destination",
    async ({ head, label, destination }) => {
      render(() => (
        <UploadedAudioPlayer
          track={{
            referenceId: "ref-boundary",
            referenceTitle: "Boundary",
            url: "/boundary.wav",
            regionsJson: JSON.stringify({
              version: 2,
              positions: { chosenStart: 20, playhead: head },
            }),
          }}
        />
      ));
      await emitReadyAfterInit();
      expect(waveSurferInstance.play).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: `${label} (,)` }));
      expect(waveSurferInstance.play).toHaveBeenLastCalledWith(
        destination,
        undefined
      );
    }
  );

  it("reports a removed recording on Close after a failed background checkpoint and a newer tempo edit", async () => {
    let flush: (() => Promise<void>) | null = null;
    const view = render(() => (
      <WaveformAudioPlayer
        track={{
          referenceId: "removed",
          referenceTitle: "Removed",
          url: "/removed.wav",
          listenerId: "listener",
          assetId: "asset",
        }}
        onPersistRequestChange={(callback) => {
          flush = callback;
        }}
      />
    ));
    await emitReadyAfterInit();
    updateAudioAssetState
      .mockReturnValueOnce("missing")
      .mockReturnValueOnce("missing");
    expectConsole(
      "error",
      "Failed to checkpoint audio player state:",
      expect.objectContaining({
        message: "The saved audio recording has been removed.",
      })
    );
    emitWaveEvent("interaction", 17);
    window.dispatchEvent(new Event("pagehide"));
    fireEvent.change(screen.getByTestId("audio-player-tempo-input"), {
      target: { value: "75" },
    });
    await waitFor(() => expect(updateAudioAssetState).toHaveBeenCalledOnce());
    const save = () => {
      if (!flush) throw new Error("Missing save");
      return flush();
    };
    expectConsole(
      "error",
      "Failed to persist audio player state on close:",
      expect.objectContaining({
        message: "The saved audio recording has been removed.",
      })
    );
    expect(await screen.findByRole("button", { name: "Retry" })).toBeDefined();
    await expect(save()).rejects.toThrow(
      "The saved audio recording has been removed."
    );
    expect(toastError).toHaveBeenCalledWith(
      "The saved audio recording has been removed."
    );
    emitWaveEvent("interaction", 24);
    await save();
    expect(updateAudioAssetState).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("retries a failed disk save without replaying its SQLite edit after a sync pull", async () => {
    let flush: (() => Promise<void>) | null = null;
    const view = render(() => (
      <WaveformAudioPlayer
        track={{
          referenceId: "ref-retry",
          referenceTitle: "Retry",
          url: "/retry.wav",
          assetId: "asset",
          listenerId: "listener",
        }}
        onPersistRequestChange={(handler) => {
          flush = handler;
        }}
      />
    ));
    await emitReadyAfterInit();
    emitWaveEvent("interaction", 17);
    const save = () => {
      if (!flush) throw new Error("Missing save");
      return flush();
    };
    const error = new Error("disk full");
    expectConsole(
      "error",
      "Failed to persist audio player state on close:",
      error
    );
    vi.mocked(persistDb).mockRejectedValueOnce(error);
    await expect(save()).rejects.toThrow("disk full");
    const synced = JSON.stringify({
      version: 2,
      positions: { chosenStart: 20, playhead: 23 },
    });
    savedRows.set("ref-retry", synced);
    await save();
    expect(updateAudioAssetState).toHaveBeenCalledTimes(1);
    expect(savedRows.get("ref-retry")).toBe(synced);
    view.unmount();
  });

  it("keeps URL positions across Close and clears the track and positions on account switch", () => {
    const [owner, setOwner] = createSignal("listener");
    listener = owner;
    let player!: ReturnType<typeof useAudioPlayer>;
    function Probe() {
      player = useAudioPlayer();
      return null;
    }
    render(() => (
      <AudioPlayerProvider>
        <Probe />
      </AudioPlayerProvider>
    ));
    const track = {
      listenerId: "listener",
      referenceId: "link",
      referenceTitle: "Recording A",
      url: "/a.wav",
    };
    player.openTrack(track);
    player.rememberPositions(track, { chosenStart: 10, playhead: 12 });
    player.closeTrack();
    expect(
      player.sessionPositions({ ...track, url: "/other.wav" })
    ).toBeUndefined();
    const otherSource = { ...track, url: "/other.wav" };
    player.openTrack(otherSource);
    player.rememberPositions(otherSource, { chosenStart: 3, playhead: 5 });
    player.closeTrack();
    const reopened = { ...track };
    player.openTrack(reopened);
    expect(player.sessionPositions(reopened)).toEqual({
      chosenStart: 10,
      playhead: 12,
    });
    setOwner("second");
    expect(player.currentTrack()).toBeNull();
    setOwner("listener");
    expect(player.sessionPositions(reopened)).toBeUndefined();
  });

  it("returns focus to the sidebar toggle if the invoker can no longer take focus", () => {
    let player!: ReturnType<typeof useAudioPlayer>;
    function Controls() {
      player = useAudioPlayer();
      return (
        <>
          <button type="button" id="sidebar-panel-toggle">
            Expand sidebar
          </button>
          <button type="button">Open recording</button>
        </>
      );
    }
    render(() => (
      <AudioPlayerProvider>
        <Controls />
      </AudioPlayerProvider>
    ));
    const origin = screen.getByRole<HTMLButtonElement>("button", {
      name: "Open recording",
    });
    player.openTrack(
      { referenceId: "focus", referenceTitle: "Passage", url: "/a.wav" },
      origin
    );
    origin.disabled = true;
    player.closeTrack();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Expand sidebar" })
    );
  });

  it("keeps a URL-only reference session-only after choosing a start", async () => {
    const view = render(() => (
      <WaveformAudioPlayer
        track={{
          referenceId: "link",
          referenceTitle: "Link",
          url: "/test.wav",
        }}
      />
    ));
    await emitReadyAfterInit();
    emitWaveEvent("interaction", 35);
    view.unmount();
    expect(updateAudioAssetState).not.toHaveBeenCalled();
  });

  it("loads pinned audio from the media vault before falling back to the network URL", async () => {
    getMediaVaultBlob.mockResolvedValue(
      new Blob(["audio-bytes"], { type: "audio/mpeg" })
    );

    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-1",
          referenceTitle: "Chief O'Neill's Favorite",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ffile.mp3",
        }}
      />
    ));

    await waitFor(() => {
      expect(getMediaVaultBlob).toHaveBeenCalledWith(
        "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ffile.mp3"
      );
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("audio-player-source-status").textContent).toBe(
        "Available offline"
      );
    });

    await emitReadyAfterInit();
    view.unmount();

    expect(revokeObjectUrlMock).toHaveBeenCalledWith("blob:pinned-audio");
    expect(audioRemoveAttributeMock).toHaveBeenCalledWith("src");
    expect(audioLoadMock).toHaveBeenCalledTimes(1);
    expect(waveSurferInstance.destroy.mock.invocationCallOrder[0]).toBeLessThan(
      audioLoadMock.mock.invocationCallOrder[0]
    );
    expect(audioLoadMock.mock.invocationCallOrder[0]).toBeLessThan(
      revokeObjectUrlMock.mock.invocationCallOrder[0]
    );
  });

  it("releases network media when closed before decoding completes", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-loading",
          referenceTitle: "Loading Audio",
          url: "https://example.com/loading.wav",
        }}
      />
    ));

    await waitFor(() => expect(waveSurferInstance.on).toHaveBeenCalled());
    // No ready event: closing during a load must still cancel the media source.
    view.unmount();

    expect(audioPauseMock).toHaveBeenCalled();
    expect(waveSurferInstance.destroy).toHaveBeenCalledTimes(1);
    expect(audioRemoveAttributeMock).toHaveBeenCalledWith("src");
    expect(audioLoadMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();
  });

  it("does not initialize audio resources after unmount if the vault lookup resolves late", async () => {
    let resolveVaultLookup: ((value: Blob | null) => void) | undefined;
    getMediaVaultBlob.mockImplementation(
      () =>
        new Promise<Blob | null>((resolve) => {
          resolveVaultLookup = resolve;
        })
    );

    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-late-vault",
          referenceTitle: "Late Vault Lookup",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Flate.mp3",
        }}
      />
    ));

    await waitFor(() => {
      expect(getMediaVaultBlob).toHaveBeenCalledWith(
        "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Flate.mp3"
      );
    });

    view.unmount();
    resolveVaultLookup?.(new Blob(["audio-bytes"], { type: "audio/mpeg" }));

    // The late resolution should be ignored entirely, so no blob URL is
    // created and there is nothing to revoke during cleanup.
    expect(createObjectUrlMock).not.toHaveBeenCalled();
    expect(waveSurferInstance.on).not.toHaveBeenCalled();
    expect(revokeObjectUrlMock).not.toHaveBeenCalled();
  });

  it("falls back to the network source if the media-vault lookup fails", async () => {
    expectConsole(
      "error",
      "Failed to load pinned audio from media vault:",
      expect.objectContaining({ message: "vault blocked" })
    );
    getMediaVaultBlob.mockRejectedValue(new Error("vault blocked"));

    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-network-fallback",
          referenceTitle: "Network Fallback",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ffallback.mp3",
        }}
      />
    ));

    await waitFor(() => {
      expect(getMediaVaultBlob).toHaveBeenCalledWith(
        "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ffallback.mp3"
      );
      expect(waveSurferInstance.on).toHaveBeenCalled();
      expect(createObjectUrlMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId("audio-player-source-status")).toBeNull();
      expect(screen.queryByText("vault blocked")).toBeNull();
    });
  });

  it.each(["hide then pause", "pause then hide"])(
    "coalesces a background checkpoint and external pause: %s",
    async (order) => {
      const view = render(() => (
        <UploadedAudioPlayer
          track={{
            referenceId: "background",
            referenceTitle: "Practice",
            url: "/practice.wav",
          }}
        />
      ));
      await emitReadyAfterInit();
      emitWaveEvent("interaction", 20);
      fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
      waveSurferInstance.getCurrentTime.mockReturnValue(35);
      const hidden = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      try {
        if (order === "pause then hide") emitWaveEvent("pause");
        document.dispatchEvent(new Event("visibilitychange"));
        if (order === "hide then pause") {
          expect(
            screen.getByRole("button", { name: "Pause (,)" })
          ).toBeDefined();
          emitWaveEvent("pause");
        }
        window.dispatchEvent(new Event("pagehide"));
        await waitFor(() => expect(savedRows.get("background")).toBeTruthy());
        expect(JSON.parse(savedRows.get("background")!).positions).toEqual({
          chosenStart: 20,
          playhead: 35,
        });
        expect(
          screen.getByRole("button", { name: "Resume (,)" })
        ).toBeDefined();
        view.unmount();
        await audioLifetime.drain();
        expect(updateAudioAssetState).toHaveBeenCalledTimes(1);
      } finally {
        hidden.mockRestore();
      }
    }
  );

  it("captures the later media position at pagehide and flushes during layout disposal", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "advance",
          referenceTitle: "Practice",
          url: "/practice.wav",
        }}
      />
    ));
    await emitReadyAfterInit();
    emitWaveEvent("interaction", 10);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(12);
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(savedRows.get("advance")).toBeTruthy());
    waveSurferInstance.getCurrentTime.mockReturnValue(15);
    view.unmount();
    await audioLifetime.drain();
    expect(JSON.parse(savedRows.get("advance")!).positions).toEqual({
      chosenStart: 10,
      playhead: 15,
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(updateAudioAssetState).toHaveBeenCalledTimes(2);
  });

  it("saves tempo and zoom edited before waveform readiness", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "loading",
          referenceTitle: "Loading",
          url: "/test.wav",
        }}
      />
    ));
    fireEvent.change(screen.getByTestId("audio-player-tempo-input"), {
      target: { value: "75" },
    });
    fireEvent.change(screen.getByTestId("audio-player-zoom-input"), {
      target: { value: "200" },
    });
    await emitReadyAfterInit();
    view.unmount();
    await waitFor(() => {
      expect(
        JSON.parse(savedRows.get("loading") ?? "{}").settings
      ).toMatchObject({ playbackRate: 0.75, zoomPercent: 200 });
    });
  });

  it("honors Fit pressed before a legacy recording has a measured width", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "loading-fit",
          referenceTitle: "Legacy zoom",
          url: "/test.wav",
          regionsJson: JSON.stringify({ settings: { zoomLevel: 80 } }),
        }}
      />
    ));
    fireEvent.click(screen.getByTestId("audio-player-zoom-reset"));
    await emitReadyAfterInit();
    expect(waveSurferInstance.zoom).toHaveBeenLastCalledWith(0);
    view.unmount();
    await audioLifetime.drain();
    expect(
      JSON.parse(getLastPersistCall().payload.regionsJson).settings
    ).toMatchObject({
      zoomPercent: 100,
    });
  });

  it("flushes pending annotation and setting changes when the player closes", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-1",
          referenceTitle: "Chief O'Neill's Favorite",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ffile.mp3",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    fireEvent.change(screen.getByTestId("audio-player-tempo-input"), {
      target: { value: "125" },
    });
    fireEvent.change(screen.getByTestId("audio-player-zoom-input"), {
      target: { value: "200" },
    });
    fireEvent.click(screen.getByText("Loop 1"));
    fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { referenceId, payload } = getLastPersistCall();

    expect(referenceId).toBe("ref-1");

    const storedState = JSON.parse(payload.regionsJson) as {
      version: number;
      regions: Array<{ kind: string; label: string }>;
      settings: {
        playbackRate: number;
        zoomPercent: number;
        loopEnabled: boolean;
      };
    };

    expect(storedState.version).toBe(2);
    expect(storedState.settings).toEqual({
      playbackRate: 1.25,
      zoomPercent: 200,
      loopEnabled: true,
    });
    expect(storedState.regions).toHaveLength(1);
    expect(storedState.regions[0]).toMatchObject({
      kind: "loop",
      label: "Loop 1",
    });
  });

  it("stops audio playback when the player closes", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-stop",
          referenceTitle: "Stop Audio",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fstop.mp3",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
    expect(waveSurferInstance.play).toHaveBeenCalled();

    view.unmount();

    expect(waveSurferInstance.pause).toHaveBeenCalled();
    expect(audioPauseMock).toHaveBeenCalled();
  });

  it("offers repeat on saved regions only and activates one directly", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-loop",
          referenceTitle: "Loop Toggle",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Floop.wav",
        }}
      />
    ));

    await emitReadyAfterInit();

    expect(screen.queryByTestId("audio-player-loop-toggle")).toBeNull();
    fireEvent.click(screen.getByTestId("audio-player-add-beat-button"));
    expect(screen.queryByTestId("audio-player-loop-toggle")).toBeNull();
    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    const loopToggle = screen.getByRole("switch", {
      name: "Loop: Loop 1",
    }) as HTMLInputElement;
    expect(loopToggle.checked).toBe(false);
    fireEvent.click(loopToggle);
    expect(loopToggle.checked).toBe(true);
  });

  it("resumes a paused loop and stops it without restarting", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-loop-transport",
          referenceTitle: "Loop Transport",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Floop-transport.mp3",
        }}
      />
    ));

    await emitReadyAfterInit();
    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    fireEvent.click(screen.getByText("Loop 1"));
    fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));
    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));

    expect(waveSurferInstance.play).toHaveBeenCalledWith(0, 4);

    waveSurferInstance.isPlaying.mockReturnValue(true);
    waveSurferInstance.getCurrentTime.mockReturnValue(2);
    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
    emitWaveEvent("pause");

    waveSurferInstance.isPlaying.mockReturnValue(false);
    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(2, 4);
    emitWaveEvent("play");

    fireEvent.click(screen.getByTestId("audio-player-stop-button"));
    expect(waveSurferInstance.pause).toHaveBeenCalled();
    expect(waveSurferInstance.setTime).toHaveBeenLastCalledWith(0);
  });

  it("restores saved settings and annotations from persisted state", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-2",
          referenceTitle: "Saved Audio",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fsaved.mp3",
          regionsJson: JSON.stringify({
            version: 2,
            regions: [
              {
                id: "beat-1",
                start: 3.5,
                kind: "beat",
                label: "Beat 1",
                color: "rgba(16, 185, 129, 0.26)",
              },
            ],
            settings: {
              playbackRate: 1.25,
              zoomLevel: 80,
              loopEnabled: true,
            },
          }),
        }}
      />
    ));

    // Tabbing through the provisional 100% display must leave legacy zoom intact.
    fireEvent.blur(screen.getByTestId("audio-player-zoom-input"));
    await emitReadyAfterInit();

    await waitFor(() => {
      expect(waveSurferInstance.zoom).toHaveBeenCalledWith(80);
    });

    expect(waveSurferInstance.setPlaybackRate).toHaveBeenCalledWith(1.25, true);
    expect(screen.getByDisplayValue("125")).toBeDefined();
    // 900px / 180s = 5px/s at fit, so a saved 80px/s is 1600%.
    expect(screen.getByDisplayValue("1600")).toBeDefined();
    expect(screen.queryByTestId("audio-player-loop-toggle")).toBeNull();
    expect(screen.getByText("Beat 1")).toBeDefined();
  });

  it("renders saved marks and regions sorted by time occurrence", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-sorted",
          referenceTitle: "Sorted Regions",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fsorted.mp3",
          regionsJson: JSON.stringify({
            version: 2,
            regions: [
              { id: "beat-late", start: 18, kind: "beat", label: "Late" },
              {
                id: "measure-early",
                start: 4,
                kind: "measure",
                label: "Early",
              },
              {
                id: "section-mid",
                start: 11,
                kind: "section",
                label: "Middle",
              },
            ],
            settings: {
              playbackRate: 1,
              zoomLevel: 0,
              loopEnabled: false,
            },
          }),
        }}
      />
    ));

    await emitReadyAfterInit();

    const renderedIds = Array.from(
      screen.getByTestId("audio-player-region-list").querySelectorAll("li")
    ).map((row) => (row as HTMLElement).dataset.testid);

    expect(renderedIds).toEqual([
      "audio-player-region-measure-early",
      "audio-player-region-section-mid",
      "audio-player-region-beat-late",
    ]);
  });

  it("updates point annotation kinds from the list control and persists them", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-type",
          referenceTitle: "Type Change",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ftype.wav",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByTestId("audio-player-add-beat-button"));

    const typeSelect = view.container.querySelector(
      '[data-testid^="audio-player-region-type-"]'
    ) as HTMLSelectElement | null;
    expect(typeSelect).toBeTruthy();

    fireEvent.change(typeSelect!, {
      target: { value: "measure" },
    });

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { payload } = getLastPersistCall();
    const storedState = JSON.parse(payload.regionsJson) as {
      regions: Array<{ kind: string; label: string }>;
    };

    expect(storedState.regions).toMatchObject([
      { kind: "measure", label: "Measure 1" },
    ]);
  });

  it("renames saved marks from the list action and persists the new label", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-rename",
          referenceTitle: "Rename Mark",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Frename.mp3",
          regionsJson: JSON.stringify({
            version: 2,
            regions: [
              { id: "beat-1", start: 3.5, kind: "beat", label: "Beat 1" },
            ],
            settings: {
              playbackRate: 1,
              zoomLevel: 0,
              loopEnabled: false,
            },
          }),
        }}
      />
    ));

    await emitReadyAfterInit();
    promptMock.mockReturnValueOnce("Pickup Beat");

    fireEvent.click(screen.getByTestId("audio-player-region-rename-beat-1"));

    expect(promptMock).toHaveBeenCalledWith("Rename mark or region", "Beat 1");
    expect(screen.getByText("Pickup Beat")).toBeDefined();

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { payload } = getLastPersistCall();
    const storedState = JSON.parse(payload.regionsJson) as {
      regions: Array<{ id: string; label: string }>;
    };

    expect(storedState.regions).toMatchObject([
      { id: "beat-1", label: "Pickup Beat" },
    ]);
  });

  it("persists the region list from signal state even if the plugin stops returning regions at save time", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-plugin-mismatch",
          referenceTitle: "Plugin Mismatch",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fplugin-mismatch.wav",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    fireEvent.click(screen.getByTestId("audio-player-add-beat-button"));

    regionsPluginInstance.getRegions.mockImplementation(() => []);

    fireEvent.change(screen.getByTestId("audio-player-tempo-input"), {
      target: { value: "125" },
    });

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { payload } = getLastPersistCall();
    const storedState = JSON.parse(payload.regionsJson) as {
      regions: Array<{ kind: string; label: string }>;
      settings: { playbackRate: number };
    };

    expect(storedState.settings.playbackRate).toBe(1.25);
    expect(storedState.regions).toMatchObject([
      { kind: "loop", label: "Loop 1" },
      { kind: "beat", label: "Beat 1" },
    ]);
  });

  it("does not let destroy-time region removals overwrite the final saved regions", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-destroy-overwrite",
          referenceTitle: "Destroy Overwrite",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fdestroy-overwrite.wav",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    fireEvent.click(screen.getByTestId("audio-player-add-beat-button"));
    fireEvent.change(screen.getByTestId("audio-player-tempo-input"), {
      target: { value: "125" },
    });

    waveSurferInstance.destroy.mockImplementationOnce(() => {
      for (const region of regionsPluginInstance.getRegions()) {
        region.remove();
      }
    });

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { payload } = getLastPersistCall();
    const storedState = JSON.parse(payload.regionsJson) as {
      regions: Array<{ kind: string; label: string }>;
      settings: { playbackRate: number };
    };

    expect(storedState.settings.playbackRate).toBe(1.25);
    expect(storedState.regions).toMatchObject([
      { kind: "loop", label: "Loop 1" },
      { kind: "beat", label: "Beat 1" },
    ]);
  });

  it("keeps range multi-selection when clicking label text in the list", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-multi",
          referenceTitle: "Multi Select",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fmulti.wav",
          regionsJson: JSON.stringify({
            version: 2,
            regions: [
              { id: "beat-1", start: 1, kind: "beat", label: "Beat 1" },
              { id: "beat-2", start: 2, kind: "beat", label: "Beat 2" },
              { id: "beat-3", start: 3, kind: "beat", label: "Beat 3" },
            ],
            settings: {
              playbackRate: 1,
              zoomLevel: 0,
              loopEnabled: false,
            },
          }),
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.click(screen.getByText("Beat 1"));
    fireEvent.click(screen.getByText("Beat 2"), {
      shiftKey: true,
    });

    expect(
      screen.getByTestId("audio-player-region-beat-1").className
    ).toContain("border-blue-500");
    expect(
      screen.getByTestId("audio-player-region-beat-2").className
    ).toContain("border-blue-500");

    fireEvent.click(screen.getByTestId("audio-player-remove-region-button"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("audio-player-region-beat-1")).toBeDefined();
    fireEvent.click(screen.getByTestId("audio-player-remove-region-button"));
    fireEvent.click(screen.getByRole("button", { name: "Delete annotations" }));

    await waitFor(() => {
      expect(screen.queryByTestId("audio-player-region-beat-1")).toBeNull();
      expect(screen.queryByTestId("audio-player-region-beat-2")).toBeNull();
    });

    expect(screen.getByTestId("audio-player-region-beat-3")).toBeDefined();

    view.unmount();
  });

  it("shows a clear-selection control and clears the current selection", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-clear-selection",
          referenceTitle: "Clear Selection",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fclear-selection.wav",
          regionsJson: JSON.stringify({
            version: 2,
            regions: [
              { id: "beat-1", start: 1, kind: "beat", label: "Beat 1" },
            ],
            settings: {
              playbackRate: 1,
              zoomLevel: 0,
              loopEnabled: false,
            },
          }),
        }}
      />
    ));

    await emitReadyAfterInit();

    expect(
      screen.queryByTestId("audio-player-clear-selection-button")
    ).toBeNull();

    fireEvent.click(screen.getByText("Beat 1"));

    expect(
      screen
        .getByTestId("audio-player-region-beat-1")
        .getAttribute("data-selected")
    ).toBe("true");

    fireEvent.click(screen.getByTestId("audio-player-clear-selection-button"));

    expect(
      screen
        .getByTestId("audio-player-region-beat-1")
        .getAttribute("data-selected")
    ).toBe("false");
    expect(
      screen.queryByTestId("audio-player-clear-selection-button")
    ).toBeNull();
  });

  it("places S at the playing head and persists the section as a point", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "section",
          referenceTitle: "Section",
          url: "/test.wav",
        }}
      />
    ));
    await emitReadyAfterInit();
    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
    emitWaveEvent("timeupdate", 12.375);
    fireEvent.keyDown(document.body, { key: "S", shiftKey: true });
    expect(screen.getByText("Section 1")).toBeDefined();
    view.unmount();
    await audioLifetime.drain();
    expect(
      JSON.parse(getLastPersistCall().payload.regionsJson).regions
    ).toMatchObject([
      { kind: "section", start: 12.375, label: "Section 1", end: null },
    ]);
  });

  it("leaves text entry, browser shortcuts, composition and held keys alone", async () => {
    await openPracticeRecording();
    const tempo = screen.getByTestId("audio-player-tempo-input");
    const zoom = screen.getByTestId("audio-player-zoom-input");
    fireEvent.keyDown(tempo, { key: "s" });
    fireEvent.keyDown(zoom, { key: "s" });
    fireEvent.keyDown(tempo, { key: "," });
    fireEvent.keyDown(document.body, { key: "s", metaKey: true });
    fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "s", isComposing: true });
    fireEvent.keyDown(document.body, { key: "s", repeat: true });
    expect(screen.queryByText("Section 1")).toBeNull();
    expect(waveSurferInstance.play).not.toHaveBeenCalled();
  });

  it("restores quarter speed and keeps zoom relative to the viewport without saving a resize", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "slow",
          referenceTitle: "Slow",
          url: "/test.wav",
          regionsJson: JSON.stringify({
            settings: { playbackRate: 0.25, zoomPercent: 250, zoomLevel: 80 },
          }),
        }}
      />
    ));
    await emitReadyAfterInit();
    expect(waveSurferInstance.setPlaybackRate).toHaveBeenCalledWith(0.25, true);
    expect(waveSurferInstance.zoom).toHaveBeenLastCalledWith(12.5);
    waveSurferInstance.getWidth.mockReturnValueOnce(450);
    emitWaveEvent("resize");
    expect(waveSurferInstance.zoom).toHaveBeenLastCalledWith(6.25);
    view.unmount();
    await audioLifetime.drain();
    expect(updateAudioAssetState).not.toHaveBeenCalled();
  });

  it("applies whole percentages on Enter and restores normal speed and fit", async () => {
    await openPracticeRecording();
    const tempo = screen.getByRole("spinbutton", { name: /Tempo/ });
    fireEvent.input(tempo, { target: { value: "25" } });
    fireEvent.keyDown(tempo, { key: "Enter" });
    expect(waveSurferInstance.setPlaybackRate).toHaveBeenLastCalledWith(
      0.25,
      true
    );
    fireEvent.change(screen.getByRole("spinbutton", { name: /Zoom/ }), {
      target: { value: "217" },
    });
    expect(waveSurferInstance.zoom).toHaveBeenLastCalledWith(10.85);
    fireEvent.click(screen.getByTestId("audio-player-tempo-reset"));
    fireEvent.click(screen.getByTestId("audio-player-zoom-reset"));
    expect(waveSurferInstance.setPlaybackRate).toHaveBeenLastCalledWith(
      1,
      true
    );
    expect(waveSurferInstance.zoom).toHaveBeenLastCalledWith(0);
  });

  it.each([
    ["tempo", "24"],
    ["tempo", "151"],
    ["zoom", "99"],
    ["zoom", "10001"],
    ["tempo", ""],
    ["zoom", "150.5"],
  ])(
    "rejects an invalid %s value of '%s' without saving it",
    async (field, value) => {
      const view = render(() => (
        <UploadedAudioPlayer
          track={{
            referenceId: "invalid",
            referenceTitle: "Invalid",
            url: "/test.wav",
          }}
        />
      ));
      await emitReadyAfterInit();
      const input = screen.getByTestId(`audio-player-${field}-input`);
      fireEvent.input(input, { target: { value } });
      fireEvent.blur(input);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByRole("alert").textContent).toContain("whole number");
      fireEvent.keyDown(input, { key: "Escape" });
      expect(input.getAttribute("aria-invalid")).toBe("false");
      view.unmount();
      await audioLifetime.drain();
      expect(updateAudioAssetState).not.toHaveBeenCalled();
    }
  );

  it("cancels a number edit before closing More and restoring focus", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "escape",
          referenceTitle: "Escape",
          url: "/test.wav",
        }}
      />
    ));
    await emitReadyAfterInit();
    const more = screen.getByTestId("audio-player-overflow-button");
    // jsdom has no layout. Simulate the visible disclosure on narrow screens.
    Object.defineProperty(more, "offsetWidth", { value: 60 });
    fireEvent.click(more);
    const input = screen.getByTestId("audio-player-tempo-input");
    input.focus();
    fireEvent.input(input, { target: { value: "999" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
  });

  it("adds beat and measure marks from keyboard shortcuts", async () => {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-3",
          referenceTitle: "Shortcut Audio",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Fshortcut.mp3",
        }}
      />
    ));

    await emitReadyAfterInit();

    // Click the player surface first so the subsequent keyboard events follow
    // the same focused-interaction path a user would take in the browser.
    fireEvent.click(screen.getByTestId("audio-player-panel"));

    fireEvent.keyDown(document.body, {
      key: "b",
      code: "KeyB",
      bubbles: true,
    });
    fireEvent.keyDown(document.body, {
      key: "m",
      code: "KeyM",
      bubbles: true,
    });

    view.unmount();

    await waitFor(() => {
      expect(updateAudioAssetState).toHaveBeenCalled();
    });

    const { payload } = getLastPersistCall();

    const storedState = JSON.parse(payload.regionsJson) as {
      regions: Array<{
        kind: string;
        label: string;
        end?: number | null;
      }>;
    };

    expect(storedState.regions).toMatchObject([
      { kind: "beat", label: "Beat 1", end: null },
      { kind: "measure", label: "Measure 1", end: null },
    ]);
  });

  async function openPracticeRecording() {
    const view = render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-practice",
          referenceTitle: "Practice recording",
          url: "/practice.wav",
          regionsJson: JSON.stringify([
            {
              id: "loop-passage",
              kind: "loop",
              label: "Passage",
              start: 30,
              end: 50,
            },
            { id: "beat-pickup", kind: "beat", label: "Pickup", start: 70 },
          ]),
        }}
      />
    ));
    await emitReadyAfterInit();
    return view;
  }

  it("moves repeat between saved passages without carrying it to a name selection", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByTestId("audio-player-add-region-button"));
    const passage = screen.getByRole("switch", {
      name: "Loop: Passage",
    }) as HTMLInputElement;
    const other = screen.getByRole("switch", {
      name: "Loop: Loop 2",
    }) as HTMLInputElement;
    fireEvent.click(other);
    fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(0, 4);
    fireEvent.click(passage);
    expect(other.checked).toBe(false);
    expect(passage.checked).toBe(true);
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(30, 50);
    fireEvent.click(screen.getByText("Loop 2"));
    expect(passage.checked).toBe(false);
    expect(other.checked).toBe(false);
  });

  it("cancels and restarts a four-click lead-in without counting automatic repeats", async () => {
    const view = await openPracticeRecording();
    const stop = vi.fn();
    const start = vi.fn();
    const close = vi.fn(async () => {});
    class CountContext {
      state = "running";
      sampleRate = 8000;
      currentTime = 0;
      destination = {};
      createBuffer(_channels: number, size: number) {
        return { getChannelData: () => new Float32Array(size) };
      }
      createBufferSource() {
        return { start, stop, connect: vi.fn() };
      }
      createGain() {
        return { gain: { value: 1 }, connect: vi.fn() };
      }
      close = close;
    }
    vi.stubGlobal("AudioContext", CountContext);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));
      fireEvent.click(screen.getByTestId("audio-player-count-in-toggle"));
      const play = screen.getByTestId("audio-player-play-toggle");
      fireEvent.click(play);
      expect(start.mock.calls).toEqual([[0], [0.75], [1.5], [2.25]]);
      expect(play.textContent).toContain("Pause");
      await vi.advanceTimersByTimeAsync(750);
      expect(
        screen.getByTestId("audio-player-count-in-indicator").textContent
      ).toContain("2 / 4");
      fireEvent.keyDown(document, { key: "," });
      expect(stop).toHaveBeenCalledTimes(4);
      expect(play.textContent).toContain("Resume");
      await vi.advanceTimersByTimeAsync(4000);
      expect(waveSurferInstance.play).not.toHaveBeenCalled();
      fireEvent.click(play);
      await vi.advanceTimersByTimeAsync(1000);
      fireEvent.keyDown(document, { key: "." });
      await vi.advanceTimersByTimeAsync(2500);
      expect(waveSurferInstance.play).not.toHaveBeenCalled();
      fireEvent.keyDown(document, { key: "/" });
      await vi.advanceTimersByTimeAsync(4000);
      expect(play.textContent).toContain("Play");
      expect(waveSurferInstance.play).not.toHaveBeenCalled();
      fireEvent.click(play);
      await vi.advanceTimersByTimeAsync(3000);
      expect(waveSurferInstance.play).toHaveBeenCalledExactlyOnceWith(30, 50);
      waveSurferInstance.getCurrentTime.mockReturnValue(50);
      emitWaveEvent("pause");
      expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByTestId("audio-player-restart-button"));
      view.unmount();
      await vi.advanceTimersByTimeAsync(4000);
      expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("cannot activate a saved loop before ready restores the playhead", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "loading",
          referenceTitle: "Loading",
          url: "/loading.wav",
          regionsJson: JSON.stringify({
            regions: [
              {
                id: "loop-loading",
                kind: "loop",
                label: "Passage",
                start: 30,
                end: 50,
              },
            ],
            positions: { chosenStart: 20, playhead: 75 },
          }),
        }}
      />
    ));
    const row = screen.getByText("Passage").closest("button")!;
    expect(row.disabled).toBe(true);
    fireEvent.click(row);
    await emitReadyAfterInit();
    fireEvent.click(screen.getByRole("button", { name: "Resume (,)" }));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(75, undefined);
  });

  it("holds the chosen start after an off-target seek and consumes disabled slash", async () => {
    await openPracticeRecording();
    emitWaveEvent("interaction", 20);
    emitWaveEvent("timeupdate", 20.035);
    const stop = screen.getByRole("button", { name: "Stop (/)" });
    expect((stop as HTMLButtonElement).disabled).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(20.035);
    fireEvent.click(screen.getByRole("button", { name: "Pause (,)" }));
    expect(screen.getByRole("button", { name: "Resume (,)" })).toBeDefined();
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stop);
    emitWaveEvent("timeupdate", 20.035);
    expect((stop as HTMLButtonElement).disabled).toBe(true);
  });

  it("completes once when the media element pauses before ended", async () => {
    const ended = vi
      .spyOn(MockAudioElement.prototype, "ended", "get")
      .mockReturnValue(true);
    try {
      await openPracticeRecording();
      emitWaveEvent("interaction", 20);
      fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
      emitWaveEvent("pause");
      expect(screen.getByRole("status").textContent).toBe("Recording finished");
      emitWaveEvent("finish");
      expect(
        waveSurferInstance.setTime.mock.calls.filter(([time]) => time === 180)
      ).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
      expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, undefined);
    } finally {
      ended.mockRestore();
    }
  });

  it("keeps a genuine pause at the tolerance boundary resumable", async () => {
    await openPracticeRecording();
    emitWaveEvent("interaction", 20);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(20.01);
    emitWaveEvent("pause");
    expect(
      (screen.getByRole("button", { name: "Stop (/)" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Resume (,)" }));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20.01, undefined);
  });

  it("releases a playing passage when a multi-select seek chooses a point outside it", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    fireEvent.click(screen.getByText("Pickup"), { shiftKey: true });
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(70, undefined);
    expect(
      screen
        .getByTestId("audio-player-region-loop-passage")
        .getAttribute("data-selected")
    ).toBe("true");
    expect(
      (screen.getByTestId("audio-player-loop-toggle") as HTMLInputElement)
        .checked
    ).toBe(false);
  });

  it("releases a repeating loop on the first drag-hover without seeking to the hovered mark", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    const repeat = screen.getByTestId(
      "audio-player-loop-toggle"
    ) as HTMLInputElement;
    fireEvent.click(repeat);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    fireEvent.pointerDown(screen.getByText("Passage"), { button: 0 });
    const point = screen.getByTestId("audio-player-region-beat-pickup");
    fireEvent.pointerEnter(point);
    fireEvent.pointerUp(document);
    expect(point.getAttribute("data-selected")).toBe("true");
    expect(repeat.checked).toBe(false);
    expect(repeat.disabled).toBe(false);
    expect(waveSurferInstance.play).not.toHaveBeenCalledWith(70, undefined);
    expect(screen.getByRole("button", { name: "Pause (,)" })).toBeDefined();
  });

  it("preserves the active passage and Start when the browser cancels a waveform drag", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    const repeat = screen.getByTestId(
      "audio-player-loop-toggle"
    ) as HTMLInputElement;
    fireEvent.click(repeat);
    const waveform = screen.getByTestId("audio-player-waveform");
    fireEvent.pointerDown(waveform, { button: 0, pointerId: 1 });
    emitWaveEvent("dragstart", 0.3);
    fireEvent.pointerCancel(waveform, { pointerId: 1 });
    emitWaveEvent("dragend", 0.8);
    expect(repeat.checked).toBe(true);
    expect(waveSurferInstance.setTime).toHaveBeenLastCalledWith(30);
    expect(waveSurferInstance.toggleInteraction).toHaveBeenLastCalledWith(true);
  });

  it("ignores row hover after a canceled selection drag", async () => {
    await openPracticeRecording();
    const row = screen.getByText("Passage");
    fireEvent.pointerDown(row, { button: 0, pointerId: 1 });
    const repeat = screen.getByTestId(
      "audio-player-loop-toggle"
    ) as HTMLInputElement;
    fireEvent.click(repeat);
    fireEvent.pointerCancel(row, { pointerId: 1 });
    fireEvent.pointerEnter(
      screen.getByTestId("audio-player-region-beat-pickup"),
      { pointerId: 1 }
    );
    expect(repeat.checked).toBe(true);
  });

  it("retries a debounced disk failure from its inline alert", async () => {
    await openPracticeRecording();
    const failure = new Error("disk unavailable");
    expectConsole("error", "Failed to persist audio player state:", failure);
    vi.mocked(persistDb).mockRejectedValueOnce(failure);
    emitWaveEvent("interaction", 10);
    const retry = await screen.findByRole("button", { name: "Retry" });
    let finish!: () => void;
    vi.mocked(persistDb).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    fireEvent.click(retry);
    expect(
      (screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    finish();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(updateAudioAssetState).toHaveBeenCalledTimes(1);
  });

  it("routes lock-screen Play after Stop and completion, and releases the previous track's handlers", async () => {
    const handlers = new Map<string, (() => void) | null>();
    const previous = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        setActionHandler: (action: string, callback: (() => void) | null) =>
          handlers.set(action, callback),
      },
    });
    try {
      const first = await openPracticeRecording();
      emitWaveEvent("interaction", 20);
      fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
      fireEvent.click(screen.getByRole("button", { name: "Stop (/)" }));
      const play = handlers.get("play")!;
      play();
      expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, undefined);
      emitWaveEvent("finish");
      expect(screen.getByRole("button", { name: "Play (,)" })).toBeDefined();
      const calls = waveSurferInstance.play.mock.calls.length;
      play();
      expect(waveSurferInstance.play).toHaveBeenCalledTimes(calls + 1);
      expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, undefined);
      expect(screen.getByRole("button", { name: "Pause (,)" })).toBeDefined();
      first.unmount();
      expect(handlers.get("play")).toBeNull();
      expect(handlers.get("pause")).toBeNull();
      await openPracticeRecording();
      emitWaveEvent("interaction", 180);
      waveSurferInstance.play.mockClear();
      handlers.get("play")!();
      play();
      expect(waveSurferInstance.play).not.toHaveBeenCalled();
      expect(
        (screen.getByRole("button", { name: "Play (,)" }) as HTMLButtonElement)
          .disabled
      ).toBe(true);
    } finally {
      cleanup();
      if (previous) Object.defineProperty(navigator, "mediaSession", previous);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it("resumes from a headset pause with the active loop end restored", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(35);
    emitWaveEvent("pause");
    expect(screen.getByRole("button", { name: "Resume (,)" })).toBeDefined();
    waveSurferInstance.isPlaying.mockReturnValue(true);
    emitWaveEvent("play");
    emitWaveEvent("play");
    expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(35, 50);
    expect(screen.getByRole("button", { name: "Pause (,)" })).toBeDefined();
    waveSurferInstance.isPlaying.mockReturnValue(false);
    waveSurferInstance.getCurrentTime.mockReturnValue(50);
    emitWaveEvent("pause");
    expect(screen.getByRole("button", { name: "Play (,)" })).toBeDefined();
  });

  it("plays, wraps and restarts at the edited active loop’s left edge", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));
    const region = regionsPluginInstance.getRegions()[0];
    region.start = 20;
    emitRegionEvent("region-updated", region);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, 50);
    waveSurferInstance.getCurrentTime.mockReturnValue(50);
    emitWaveEvent("pause");
    expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, 50);
    fireEvent.click(screen.getByRole("button", { name: "Restart (.)" }));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(20, 50);
  });

  it("ignores the old ended time report after wrapping at file end", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    fireEvent.click(screen.getByTestId("audio-player-loop-toggle"));
    const region = regionsPluginInstance.getRegions()[0];
    region.end = 180;
    emitRegionEvent("region-updated", region);
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(180);
    emitWaveEvent("pause");
    expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
    waveSurferInstance.getCurrentTime.mockReturnValue(30);
    emitWaveEvent("timeupdate", 180);
    waveSurferInstance.getCurrentTime.mockReturnValue(35);
    emitWaveEvent("pause");
    fireEvent.click(screen.getByRole("button", { name: "Resume (,)" }));
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(35, 180);
  });

  it("keeps a playing head inside an expanded loop and moves Stop to the new left edge", async () => {
    await openPracticeRecording();
    fireEvent.click(screen.getByText("Passage"));
    fireEvent.click(screen.getByRole("button", { name: "Play (,)" }));
    waveSurferInstance.getCurrentTime.mockReturnValue(37);
    const region = regionsPluginInstance.getRegions()[0];
    region.start = 20;
    emitRegionEvent("region-updated", region);
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(37, 50);
    fireEvent.click(screen.getByRole("button", { name: "Stop (/)" }));
    expect(waveSurferInstance.setTime).toHaveBeenLastCalledWith(20);
  });

  it("supports pedal-compatible transport shortcuts", async () => {
    render(() => (
      <UploadedAudioPlayer
        track={{
          referenceId: "ref-transport",
          referenceTitle: "Transport Audio",
          url: "http://localhost:8787/api/media/view?key=users%2Fabc%2Faudio%2Ftransport.mp3",
        }}
      />
    ));

    await emitReadyAfterInit();

    fireEvent.keyDown(screen.getByTestId("audio-player-play-toggle"), {
      code: "Comma",
      key: ",",
    });
    expect(waveSurferInstance.play).toHaveBeenCalledTimes(1);
    emitWaveEvent("play");

    fireEvent.keyDown(document.body, {
      code: "Period",
      key: ".",
    });
    expect(waveSurferInstance.play).toHaveBeenLastCalledWith(0, undefined);
    expect(waveSurferInstance.play).toHaveBeenCalledTimes(2);
    emitWaveEvent("play");

    fireEvent.keyDown(document.body, { key: "/", code: "Slash" });
    expect(waveSurferInstance.pause).toHaveBeenCalledTimes(1);
    expect(waveSurferInstance.setTime).toHaveBeenLastCalledWith(0);
  });
});
