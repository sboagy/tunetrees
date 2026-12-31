/**
 * Shares transport, zoom, guides and editable WaveSurfer regions between recordings and YouTube.
 * Captures changes to positions, settings and regions for the recording's local save.
 */
import {
  Activity,
  CircleStop,
  Columns3,
  Flag,
  Pencil,
  Repeat,
  Trash2,
  X,
} from "lucide-solid";
import type { Component } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { toast } from "solid-sonner";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";
import { attachMediaAuthTokenToUrl } from "@/components/notes/media-auth";
import { PlayerToggle, PlayerToolbar } from "@/components/player/PlayerToolbar";
import { PlayerDisplay } from "@/components/player/PlayerWindow";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useAuth } from "@/lib/auth/AuthContext";
import { persistDb } from "@/lib/db/client-sqlite";
import { updateAudioAssetState } from "@/lib/db/queries/media-assets";
import { queueAudioSave } from "@/lib/media/audio-player-saves";
import {
  type AudioAnnotationKind,
  type AudioPositions,
  type AudioSnapshot,
  mergeAudioState,
  readAudioPositions,
  type StoredAudioRegion,
} from "@/lib/media/audio-player-state";
import {
  isRemovedAudioRecording,
  type RegisterAudioSave,
  RemovedAudioRecording,
  UnsavedAudioPosition,
} from "@/lib/media/audio-save-lifetime";
import { mediaLoadError } from "@/lib/media/media-load-error";
import { getMediaVaultBlob } from "@/lib/media/media-vault";
import { AudioPercentageControl } from "./AudioPercentageControl";
import type { AudioPlayerTrack } from "./AudioPlayerContext";
import { createAudioTransport } from "./audio-transport";
import { WaveformGuides } from "./waveform-guides";
import type { YouTubePlayback } from "./youtube-playback";

let mediaSessionOwner: symbol | null = null;

const DEFAULT_REGION_COLOR = "rgba(37, 99, 235, 0.18)";
const DEFAULT_MARKER_COLOR = "rgba(245, 158, 11, 0.28)";
const DEFAULT_BEAT_COLOR = "rgba(16, 185, 129, 0.26)";
const DEFAULT_MEASURE_COLOR = "rgba(249, 115, 22, 0.26)";
const DEFAULT_SECTION_COLOR = "rgba(168, 85, 247, 0.2)";
const DEFAULT_REGION_SECONDS = 4;
const MAX_LEGACY_PIXELS_PER_SECOND = 200;
const MAX_ZOOM_PERCENT = 10000;
const MIN_TEMPO_PERCENT = 25;
const MAX_TEMPO_PERCENT = 150;

type RegionsPluginInstance = ReturnType<typeof RegionsPlugin.create>;
type AudioRegion = ReturnType<RegionsPluginInstance["addRegion"]>;
type AudioRegionInstance = AudioRegion & {
  ttKind?: AudioAnnotationKind;
  content?: string | HTMLElement | null;
  color?: string | null;
};

interface WaveformAudioPlayerProps {
  track: AudioPlayerTrack;
  video?: YouTubePlayback;
  sessionPositions?: AudioPositions;
  onPositionChange?: (positions: AudioPositions) => void;
  onPersistRequestChange?: (handler: (() => Promise<void>) | null) => void;
}

function formatTime(totalSeconds: number): string {
  const safeSeconds = Number.isFinite(totalSeconds)
    ? Math.max(0, Math.floor(totalSeconds))
    : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function stripRegionLabel(region: AudioRegion): string | null {
  const content = region.content as unknown;
  if (typeof content === "string") {
    return content.trim() || null;
  }
  if (content instanceof HTMLElement) {
    return content.textContent?.trim() || null;
  }
  return null;
}

function isAudioAnnotationKind(value: unknown): value is AudioAnnotationKind {
  return (
    value === "loop" ||
    value === "marker" ||
    value === "beat" ||
    value === "measure" ||
    value === "section"
  );
}

function isRangeAnnotation(kind: AudioAnnotationKind): boolean {
  return kind === "loop";
}

function buildAnnotationId(kind: AudioAnnotationKind): string {
  return `${kind}-${crypto.randomUUID()}`;
}

function inferAudioAnnotationKind(region: {
  id: string;
  end?: number | null;
  kind?: unknown;
  ttKind?: unknown;
}): AudioAnnotationKind {
  if (isAudioAnnotationKind(region.ttKind)) {
    return region.ttKind;
  }

  if (isAudioAnnotationKind(region.kind)) {
    return region.kind;
  }

  const prefix = region.id.split("-")[0];
  if (isAudioAnnotationKind(prefix)) {
    return prefix;
  }

  return region.end !== null && region.end !== undefined ? "loop" : "marker";
}

function getAnnotationColor(kind: AudioAnnotationKind): string {
  switch (kind) {
    case "beat":
      return DEFAULT_BEAT_COLOR;
    case "measure":
      return DEFAULT_MEASURE_COLOR;
    case "section":
      return DEFAULT_SECTION_COLOR;
    case "marker":
      return DEFAULT_MARKER_COLOR;
    default:
      return DEFAULT_REGION_COLOR;
  }
}

function getAnnotationKindLabel(kind: AudioAnnotationKind): string {
  switch (kind) {
    case "beat":
      return "Beat";
    case "measure":
      return "Measure";
    case "section":
      return "Section";
    case "marker":
      return "Marker";
    default:
      return "Loop";
  }
}

function getAudioRegionEnd(region: { end?: number | null }): number | null {
  return typeof region.end === "number" && Number.isFinite(region.end)
    ? region.end
    : null;
}

function getAudioRegionKind(region: {
  id: string;
  end?: number | null;
  kind?: unknown;
  ttKind?: unknown;
}): AudioAnnotationKind {
  return inferAudioAnnotationKind({
    id: region.id,
    end: getAudioRegionEnd(region),
    kind: region.kind,
    ttKind: region.ttKind,
  });
}

function getRegionDisplayLabel(region: StoredAudioRegion): string {
  return region.label || getAnnotationKindLabel(getAudioRegionKind(region));
}

function sortStoredAudioRegions(
  entries: StoredAudioRegion[]
): StoredAudioRegion[] {
  return [...entries].sort((left, right) => left.start - right.start);
}

function setAudioRegionMetadata(
  region: AudioRegionInstance,
  kind: AudioAnnotationKind,
  label: string,
  color: string
) {
  const regionWithMutableContent = region as unknown as {
    content?: string | HTMLElement | null;
  };

  region.ttKind = kind;
  region.color = color;

  if (regionWithMutableContent.content instanceof HTMLElement) {
    const content = regionWithMutableContent.content;
    content.textContent = label;
    if (content instanceof HTMLButtonElement) {
      content.setAttribute("part", "region-content loop-name");
      content.setAttribute("aria-label", `Activate ${label}`);
    }
    return;
  }

  regionWithMutableContent.content = label;
}

function buildRetypedAnnotationLabel(
  currentLabel: string | null | undefined,
  previousKind: AudioAnnotationKind,
  nextKind: AudioAnnotationKind
): string {
  const previousLabel = getAnnotationKindLabel(previousKind);
  const nextLabel = getAnnotationKindLabel(nextKind);

  if (!currentLabel) {
    return nextLabel;
  }

  const defaultLabelMatch = new RegExp(
    String.raw`^${previousLabel}(\s+\d+)?$`
  ).exec(currentLabel);
  if (defaultLabelMatch) {
    return `${nextLabel}${defaultLabelMatch[1] ?? ""}`;
  }

  return currentLabel;
}

function getDefaultDuration(): number {
  return DEFAULT_REGION_SECONDS;
}

function shouldIgnoreAnnotationHotkeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

function normalizePlaybackRate(value: unknown, video = false): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 1;
  }

  return Math.min(
    video ? 2 : MAX_TEMPO_PERCENT / 100,
    Math.max(MIN_TEMPO_PERCENT / 100, value)
  );
}

function normalizeZoomLevel(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }

  return Math.min(MAX_LEGACY_PIXELS_PER_SECOND, Math.max(0, value));
}

function normalizeLoopEnabled(value: unknown): boolean {
  return value === true;
}

function parseStoredAudioRegions(entries: unknown): StoredAudioRegion[] {
  if (!Array.isArray(entries)) {
    return [];
  }

  return sortStoredAudioRegions(
    entries
      .filter((entry): entry is StoredAudioRegion => {
        if (!entry || typeof entry !== "object") {
          return false;
        }

        const candidate = entry as Partial<StoredAudioRegion>;
        return (
          typeof candidate.id === "string" &&
          typeof candidate.start === "number" &&
          Number.isFinite(candidate.start)
        );
      })
      .map((entry) => ({
        kind: inferAudioAnnotationKind(entry),
        id: entry.id,
        start: entry.start,
        end:
          typeof entry.end === "number" && Number.isFinite(entry.end)
            ? entry.end
            : null,
        label: typeof entry.label === "string" ? entry.label : null,
        color: typeof entry.color === "string" ? entry.color : null,
      }))
  );
}

function parseStoredAudioState(
  regionsJson: string | null | undefined,
  video = false
): AudioSnapshot {
  const fallbackSettings: AudioSnapshot["settings"] = {
    playbackRate: 1,
    zoomLevel: 0,
    loopEnabled: false,
  };

  if (!regionsJson) {
    return {
      positions: readAudioPositions(null),
      regions: [],
      settings: fallbackSettings,
    };
  }

  try {
    const parsed = JSON.parse(regionsJson) as unknown;

    if (Array.isArray(parsed)) {
      return {
        positions: readAudioPositions(null),
        regions: parseStoredAudioRegions(parsed),
        settings: fallbackSettings,
      };
    }

    if (!parsed || typeof parsed !== "object") {
      return {
        positions: readAudioPositions(null),
        regions: [],
        settings: fallbackSettings,
      };
    }

    const candidate = parsed as {
      regions?: unknown;
      positions?: unknown;
      settings?: {
        playbackRate?: unknown;
        zoomLevel?: unknown;
        zoomPercent?: unknown;
        loopEnabled?: unknown;
      } | null;
    };

    const percent = candidate.settings?.zoomPercent;
    return {
      positions: readAudioPositions(candidate.positions),
      regions: parseStoredAudioRegions(candidate.regions),
      settings: {
        playbackRate: normalizePlaybackRate(
          candidate.settings?.playbackRate,
          video
        ),
        zoomLevel: normalizeZoomLevel(candidate.settings?.zoomLevel),
        zoomPercent:
          typeof percent === "number" &&
          Number.isInteger(percent) &&
          percent >= 100 &&
          percent <= MAX_ZOOM_PERCENT
            ? percent
            : undefined,
        loopEnabled: normalizeLoopEnabled(candidate.settings?.loopEnabled),
      },
    };
  } catch {
    return {
      positions: readAudioPositions(null),
      regions: [],
      settings: fallbackSettings,
    };
  }
}

const WaveformAudioPlayer: Component<WaveformAudioPlayerProps> = (props) => {
  const video = props.video;
  const initialStoredState = parseStoredAudioState(
    video ? video.initial : props.track.regionsJson,
    Boolean(video)
  );
  if (video && !video.initial && props.track.video) {
    const time = props.track.video.start;
    initialStoredState.positions = { chosenStart: time, playhead: time };
  }
  if (!props.track.assetId && props.sessionPositions)
    initialStoredState.positions = props.sessionPositions;
  const { session, localDb, registerAudioSave } = useAuth();
  let registration: ReturnType<RegisterAudioSave> = null;
  const [frozen, setFrozen] = createSignal(false);
  const db = localDb();
  const { listenerId, assetId, referenceId } = props.track;
  const target =
    listenerId && assetId ? { listenerId, assetId, referenceId } : null;
  let accepted = initialStoredState;
  let positions = accepted.positions;
  let needsDurability = false;
  let targetRemoved = false;
  let editRevision = 0;
  let appliedRevision = 0;
  const [timelineReady, setIsReady] = createSignal(false);
  const isReady = () => timelineReady() && !video?.error();
  const markTime = video?.formatTime ?? formatTime;
  const [duration, setDuration] = createSignal(
    props.track.durationSeconds ?? 0
  );
  const [playbackRate, setPlaybackRate] = createSignal(
    initialStoredState.settings.playbackRate
  );
  const legacyZoom = initialStoredState.settings.zoomLevel;
  const [zoomPercent, setZoomPercent] = createSignal(
    initialStoredState.settings.zoomPercent
  );
  const [fitScale, setFitScale] = createSignal(0);
  const displayedZoom = () =>
    zoomPercent() ??
    (fitScale() > 0
      ? Math.max(100, Math.round((100 * legacyZoom) / fitScale()))
      : 100);

  // Width changes only affect rendering. Never save a resize as a musician's edit.
  function applyZoom() {
    if (!waveSurfer || !isReady() || !duration()) return;
    const scale = waveSurfer.getWidth() / duration();
    if (scale <= 0) return;
    setFitScale(scale);
    const percent = zoomPercent();
    if (percent === undefined) {
      if (legacyZoom) waveSurfer.zoom(legacyZoom);
      return;
    }
    waveSurfer.zoom(percent === 100 ? 0 : (scale * percent) / 100);
  }
  const [countInEnabled, setCountInEnabled] = createSignal(false);
  const [loopEnabled, setLoopEnabled] = createSignal(
    initialStoredState.settings.loopEnabled
  );
  const [selectedRegionId, setSelectedRegionId] = createSignal<string | null>(
    null
  );
  const [selectedRegionIds, setSelectedRegionIds] = createSignal<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = createSignal<string | null>(
    null
  );
  const [isDragSelecting, setIsDragSelecting] = createSignal(false);
  const [dragSelectionAnchorId, setDragSelectionAnchorId] = createSignal<
    string | null
  >(null);
  const [regions, setRegions] = createSignal<StoredAudioRegion[]>(
    initialStoredState.regions
  );
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null);
  const [audioSourceState, setAudioSourceState] = createSignal<
    "network" | "pinned" | "offline-missing"
  >("network");

  let waveformContainerRef: HTMLDivElement | undefined;
  let waveSurfer: WaveSurfer | null = null;
  let regionsPlugin: RegionsPluginInstance | null = null;
  let audioElement: HTMLAudioElement | null = null;
  let persistTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
  let isRestoringRegions = false;
  let hasPendingStateChanges = false;
  let isDisposing = false;
  let suppressNextRowClick = false;
  let objectUrlToRevoke: string | null = null;
  let draggingWaveform = false;
  let waveformPointer: number | null = null;
  let waveformReleased = false;
  let rowPointer: number | null = null;
  const [saveFailed, setSaveFailed] = createSignal(false);
  const [retryingSave, setRetryingSave] = createSignal(false);
  const [dragPreview, setDragPreview] = createSignal<number | null>(null);
  const [activeLoopId, setActiveLoopId] = createSignal<string | null>(null);
  const activeLoop = createMemo(() => {
    const id = activeLoopId();
    if (!id) return null;
    const row = regions().find((region) => region.id === id);
    return row && typeof row.end === "number"
      ? { start: row.start, end: row.end }
      : null;
  });
  const [retryingLoad, setRetryingLoad] = createSignal(false);
  let loadVersion = 0;
  let playbackSource = "";
  const reportLoadFailure = async () => {
    if (video) {
      video.fail(
        "Couldn’t load the YouTube player or timeline. Check your connection and try again."
      );
      return;
    }
    if (isDisposing) return;
    const version = ++loadVersion;
    const message = await mediaLoadError(playbackSource, "recording");
    if (!isDisposing && version === loadVersion) {
      setErrorMessage(message);
      setRetryingLoad(false);
    }
  };
  const retryLoad = () => {
    if (!waveSurfer || !playbackSource || retryingLoad()) return;
    const version = ++loadVersion;
    setRetryingLoad(true);
    if (!objectUrlToRevoke) {
      playbackSource = attachMediaAuthTokenToUrl(
        props.track.url,
        session()?.access_token
      );
    }
    // WaveSurfer may also emit an error before the load promise rejects.
    void waveSurfer.load(playbackSource).catch(() => {
      if (version === loadVersion) return reportLoadFailure();
    });
  };
  const transport = createAudioTransport(
    () => video?.source ?? waveSurfer,
    duration,
    activeLoop,
    loopEnabled,
    () => void reportLoadFailure(),
    () => recordPosition(transport.head()),
    countInEnabled
  );
  const currentTime = () => dragPreview() ?? transport.head();
  const isPlaying = transport.running;
  const [pointA, setPointA] = createSignal<number>();
  // Use the live clock on click, including between transport updates.
  function passageTime() {
    if (video) return video.clock();
    if (waveSurfer && transport.mode() === "playing")
      return waveSurfer.getCurrentTime();
    return transport.head();
  }
  const validPassage = (
    start: number | undefined,
    end: number
  ): start is number => start !== undefined && end - start >= 0.5;
  function finishPassage() {
    const start = pointA();
    const end = passageTime();
    if (!validPassage(start, end)) return;
    addAnnotation("loop", { start, end });
    setPointA(undefined);
  }
  createEffect(() => {
    if (video && isReady()) {
      waveSurfer?.setTime(transport.head());
    }
  });
  let guides: ReturnType<typeof WaveformGuides.create> | undefined;
  createEffect(() => {
    if (isReady())
      guides?.setPosition(dragPreview() ?? transport.start(), duration());
  });

  createEffect(() => {
    if (isReady())
      guides?.setActiveLoop(activeLoop(), duration(), loopEnabled());
  });

  const mediaOwner = Symbol();
  const mediaActions: MediaSessionAction[] = [];
  function installMediaControls() {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession) return;
    mediaSessionOwner = mediaOwner;
    for (const action of ["play", "pause"] as const) {
      try {
        mediaSession.setActionHandler(action, () => {
          if (mediaSessionOwner === mediaOwner) transport[action]();
        });
        mediaActions.push(action);
      } catch {
        // Some browsers expose Media Session with only a subset of actions.
      }
    }
  }

  type RegionListModifiers = {
    shiftKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  };

  const getRegionOrderIds = (entries: StoredAudioRegion[] = regions()) =>
    sortStoredAudioRegions(entries).map((entry) => entry.id);

  const getSelectionRangeIds = (
    startId: string,
    endId: string,
    entries: StoredAudioRegion[] = regions()
  ) => {
    const orderedIds = getRegionOrderIds(entries);
    const startIndex = orderedIds.indexOf(startId);
    const endIndex = orderedIds.indexOf(endId);

    if (startIndex === -1 || endIndex === -1) {
      return [];
    }

    const [fromIndex, toIndex] =
      startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex];

    return orderedIds.slice(fromIndex, toIndex + 1);
  };

  const releaseLoop = () => {
    if (!activeLoopId()) return;
    setActiveLoopId(null);
    if (loopEnabled()) {
      setLoopEnabled(false);
      schedulePersist();
    }
    // setTime clears WaveSurfer's end for a pass already in progress.
    if (!video && transport.mode() === "playing" && waveSurfer)
      waveSurfer.setTime(waveSurfer.getCurrentTime());
  };

  const clearSelection = () => {
    releaseLoop();
    setSelectedRegionId(null);
    setSelectedRegionIds([]);
    setSelectionAnchorId(null);
    setDragSelectionAnchorId(null);
    setIsDragSelecting(false);
  };

  const setSingleSelection = (regionId: string) => {
    setSelectedRegionId(regionId);
    setSelectedRegionIds([regionId]);
    setSelectionAnchorId(regionId);
  };

  const setRangeSelection = (targetRegionId: string) => {
    const anchorId = selectionAnchorId() || targetRegionId;
    const rangeIds = getSelectionRangeIds(anchorId, targetRegionId);

    if (rangeIds.length === 0) {
      setSingleSelection(targetRegionId);
      return;
    }

    setSelectedRegionId(targetRegionId);
    setSelectedRegionIds(rangeIds);
    setSelectionAnchorId(anchorId);
  };

  const toggleSelectionMembership = (regionId: string) => {
    const currentIds = selectedRegionIds();
    const currentSelectedRegionId = selectedRegionId();
    const isCurrentlySelected = currentIds.includes(regionId);
    const nextIds = isCurrentlySelected
      ? currentIds.filter((id) => id !== regionId)
      : [...currentIds, regionId];

    let nextSelectedRegionId: string | null;
    if (isCurrentlySelected) {
      nextSelectedRegionId =
        currentSelectedRegionId === regionId
          ? (nextIds.at(-1) ?? null)
          : currentSelectedRegionId;
    } else {
      nextSelectedRegionId = regionId;
    }

    setSelectedRegionIds(nextIds);
    setSelectedRegionId(nextSelectedRegionId);
    setSelectionAnchorId(regionId);
  };

  const reconcileSelection = (nextRegions: StoredAudioRegion[]) => {
    const nextRegionIds = new Set(nextRegions.map((region) => region.id));

    setSelectedRegionIds((currentIds) =>
      currentIds.filter((regionId) => nextRegionIds.has(regionId))
    );

    if (selectedRegionId() && !nextRegionIds.has(selectedRegionId()!)) {
      setSelectedRegionId(null);
    }

    if (selectionAnchorId() && !nextRegionIds.has(selectionAnchorId()!)) {
      setSelectionAnchorId(null);
    }

    if (
      dragSelectionAnchorId() &&
      !nextRegionIds.has(dragSelectionAnchorId()!)
    ) {
      setDragSelectionAnchorId(null);
    }
  };

  const setPreservePitch = () => {
    if (!audioElement) {
      return;
    }

    const mediaElement = audioElement as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };

    mediaElement.preservesPitch = true;
    mediaElement.mozPreservesPitch = true;
    mediaElement.webkitPreservesPitch = true;
  };

  const collectSerializedRegions = () => {
    if (!regionsPlugin) {
      return sortStoredAudioRegions(regions());
    }

    return sortStoredAudioRegions(
      regionsPlugin.getRegions().map((region) => ({
        kind: getAudioRegionKind(region as AudioRegionInstance),
        id: region.id,
        start: region.start,
        end: getAudioRegionEnd(region),
        label: stripRegionLabel(region),
        color: typeof region.color === "string" ? region.color : null,
      }))
    );
  };

  const buildStoredAudioPlayerState = (
    nextRegions: StoredAudioRegion[]
  ): AudioSnapshot => ({
    positions,
    regions: nextRegions,
    settings: {
      playbackRate: video?.requestedRate() ?? playbackRate(),
      zoomLevel: legacyZoom,
      zoomPercent: zoomPercent(),
      loopEnabled: loopEnabled(),
    },
  });

  const syncSerializedRegions = () => {
    const nextRegions = collectSerializedRegions();

    setRegions(nextRegions);
    reconcileSelection(nextRegions);
    return nextRegions;
  };

  const buildAnnotationLabel = (kind: AudioAnnotationKind) => {
    const existingCount =
      regions().filter((entry) => inferAudioAnnotationKind(entry) === kind)
        .length + 1;

    return `${getAnnotationKindLabel(kind)} ${existingCount}`;
  };

  function recordPosition(head: number) {
    if (!isReady() || !Number.isFinite(head)) return;
    const next: AudioPositions = {
      chosenStart: transport.start(),
      playhead: head,
    };
    if (
      positions.chosenStart === next.chosenStart &&
      positions.playhead === next.playhead
    )
      return;
    positions = next;
    if (!target) props.onPositionChange?.(next);
    schedulePersist();
  }

  // Never write the temporary empty timeline over saved marks while loading.
  let pendingVideoSettings = false;
  function settingsChanged() {
    if (video && !timelineReady()) pendingVideoSettings = true;
    else schedulePersist();
  }
  const schedulePersist = () => {
    if (video) {
      if (timelineReady() && !isDisposing && !isRestoringRegions)
        video.save(buildStoredAudioPlayerState(regions()));
      return;
    }
    if (!registration || frozen() || targetRemoved) return;
    ++editRevision;
    hasPendingStateChanges = true;

    if (persistTimer) {
      globalThis.clearTimeout(persistTimer);
    }

    persistTimer = globalThis.setTimeout(() => {
      persistTimer = undefined;
      void saveWhileOpen();
    }, 300);
  };

  async function saveWhileOpen() {
    try {
      await captureSave()();
    } catch (error) {
      console.error("Failed to persist audio player state:", error);
      setSaveFailed(true);
    }
  }

  async function retrySave() {
    if (retryingSave()) return;
    setRetryingSave(true);
    try {
      await saveWhileOpen();
    } finally {
      setRetryingSave(false);
    }
  }

  async function persistPendingDbChanges() {
    if (needsDurability) {
      await persistDb();
      needsDurability = false;
    }
  }

  const captureSave = (): (() => Promise<void>) => {
    if (!db || !target || !hasPendingStateChanges) return async () => {};
    const next = buildStoredAudioPlayerState(regions());
    const revision = editRevision;
    const seconds = audioElement?.duration;
    const length =
      typeof seconds === "number" && Number.isFinite(seconds) ? seconds : null;
    const persistSnapshot = async () => {
      if (!registration?.canWrite())
        throw new Error("Audio recording owner changed.");
      if (revision > appliedRevision) {
        const positionOnly =
          JSON.stringify(accepted.regions) === JSON.stringify(next.regions) &&
          JSON.stringify(accepted.settings) === JSON.stringify(next.settings);
        const result = updateAudioAssetState(
          db,
          target,
          (json) => mergeAudioState(json, accepted, next),
          length,
          positionOnly && !needsDurability
        );
        if (result === "missing") {
          targetRemoved = true;
          await persistPendingDbChanges();
          const missing = new RemovedAudioRecording(
            "The saved audio recording has been removed."
          );
          throw positionOnly
            ? new UnsavedAudioPosition(missing.message, { cause: missing })
            : missing;
        }
        accepted = next;
        if (result === "updated") needsDurability = true;
        appliedRevision = revision;
      }
      await persistPendingDbChanges();
      if (editRevision === revision) {
        hasPendingStateChanges = false;
        setSaveFailed(false);
      }
    };
    return () => queueAudioSave(db, referenceId, persistSnapshot);
  };

  const cancelPersistTimer = () => {
    globalThis.clearTimeout(persistTimer);
    persistTimer = undefined;
  };

  function freezePlayer() {
    if (isPlaying()) transport.pause();
    cancelPersistTimer();
    setFrozen(true);
    transport.dispose();
    return captureSave();
  }

  function backgroundCheckpoint() {
    if (video) {
      if (transport.running()) transport.pause();
      else if (video.source.isPlaying()) video.source.pause();
    }
    if (frozen() || !registration || !isReady()) return;
    if (transport.mode() === "playing" && waveSurfer)
      recordPosition(waveSurfer.getCurrentTime());
    cancelPersistTimer();
    void captureSave()().catch((error) => {
      if (frozen()) return;
      console.error("Failed to checkpoint audio player state:", error);
      setSaveFailed(true);
    });
  }

  function visibilityChanged() {
    if (document.visibilityState === "hidden") backgroundCheckpoint();
  }

  const flushPendingPersist = async (showToastOnError: boolean) => {
    cancelPersistTimer();

    if (!hasPendingStateChanges) {
      return;
    }

    try {
      await captureSave()();
    } catch (error) {
      console.error("Failed to persist audio player state on close:", error);
      if (showToastOnError) {
        if (isRemovedAudioRecording(error)) {
          // The recording is gone. Allow another Close after reporting the loss.
          hasPendingStateChanges = false;
          toast.error("The saved audio recording has been removed.");
        } else {
          toast.error("Could not save audio player state.");
        }
      }
      throw error;
    }
  };

  const getLoopBoundsFromSelectedMarks = () => {
    const selectedIds = new Set(selectedRegionIds());
    const selectedMarks = regions()
      .filter((region) => selectedIds.has(region.id))
      .filter((region) => !isRangeAnnotation(getAudioRegionKind(region)))
      .sort((left, right) => left.start - right.start);

    if (selectedMarks.length < 2) {
      return null;
    }

    const start = selectedMarks[0].start;
    const end = selectedMarks.at(-1)?.start;
    if (typeof end !== "number") {
      return null;
    }
    if (end <= start) {
      return null;
    }

    return { start, end };
  };

  function waveformLabel(kind: AudioAnnotationKind, id: string, label: string) {
    if (kind !== "loop") return label;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = "Activate this loop";
    button.dataset.testid = `audio-player-loop-name-${id}`;
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      applyRegionListSelection(id);
    });
    return button;
  }

  const addAnnotation = (
    kind: AudioAnnotationKind,
    passage?: { start: number; end: number }
  ) => {
    if (!regionsPlugin || (video && !isReady())) {
      return;
    }

    const selectedLoopBounds =
      passage ?? (kind === "loop" ? getLoopBoundsFromSelectedMarks() : null);
    const start = selectedLoopBounds?.start ?? video?.clock() ?? currentTime();
    const safeDuration = duration();
    let end: number;
    if (selectedLoopBounds) {
      end = selectedLoopBounds.end;
    } else if (safeDuration) {
      end = Math.min(start + getDefaultDuration(), safeDuration);
    } else {
      end = start + getDefaultDuration();
    }
    const label = buildAnnotationLabel(kind);
    const color = getAnnotationColor(kind);

    const id = buildAnnotationId(kind);
    const region = regionsPlugin.addRegion({
      id,
      start,
      ...(isRangeAnnotation(kind) ? { end } : {}),
      content: waveformLabel(kind, id, label),
      color,
      drag: true,
      resize: isRangeAnnotation(kind),
    });
    setAudioRegionMetadata(region, kind, label, color);
    if (passage) {
      applyRegionListSelection(id);
      setLoopEnabled(true);
      schedulePersist();
    }
  };

  const [deletion, setDeletion] = createSignal<StoredAudioRegion[]>([]);
  const editsDisabled = () => frozen() || !isReady();
  let addLoopButton: HTMLButtonElement | undefined;
  let deletionTrigger: Element | null;
  function requestRemoval(
    ids: readonly string[],
    trigger = document.activeElement
  ) {
    if (editsDisabled() || deletion().length) return;
    deletionTrigger = trigger;
    const selected = new Set(ids);
    setDeletion(regions().filter((item) => selected.has(item.id)));
  }
  const removeSelectedRegions = (trigger = document.activeElement) =>
    requestRemoval(selectedRegionIds(), trigger);
  function removalMessage() {
    const names = deletion()
      .map((item) => `“${getRegionDisplayLabel(item)}”`)
      .join(", ");
    const scope = video ? " in this browser" : "";
    return `This permanently removes ${names} from ${props.track.referenceTitle}${scope}. This cannot be undone.`;
  }
  function confirmRemoval() {
    if (editsDisabled()) {
      setDeletion([]);
      return;
    }
    const ids = new Set(deletion().map((item) => item.id));
    setDeletion([]);
    for (const region of regionsPlugin?.getRegions() ?? []) {
      if (ids.has(region.id)) region.remove();
    }
  }

  const handlePlayPause = () => {
    if (isPlaying()) transport.pause();
    else transport.play();
  };

  const applyRegionListSelection = (
    regionId: string,
    modifiers?: RegionListModifiers,
    startDrag = false
  ) => {
    if (!isReady() || frozen()) return;
    if (modifiers?.shiftKey) setRangeSelection(regionId);
    else if (modifiers?.metaKey || modifiers?.ctrlKey)
      toggleSelectionMembership(regionId);
    else {
      if (startDrag) {
        setDragSelectionAnchorId(regionId);
        setIsDragSelecting(true);
      }
      setSingleSelection(regionId);
    }
    const row = regions().find((region) => region.id === regionId);
    if (!row) return;
    if (
      selectedRegionId() === row.id &&
      getAudioRegionKind(row) === "loop" &&
      typeof row.end === "number" &&
      row.end > row.start
    ) {
      // Choosing a different passage cues a single pass. Repeat belongs to
      // the switch on the specific row that was turned on.
      if (activeLoopId() !== row.id && loopEnabled()) {
        setLoopEnabled(false);
        schedulePersist();
      }
      setActiveLoopId(row.id);
    } else {
      releaseLoop();
    }
    transport.choose(row.start);
  };

  const handleRegionListPointerDown = (
    regionId: string,
    event: PointerEvent
  ) => {
    if (event.button !== 0 || rowPointer !== null || !isReady()) {
      return;
    }

    rowPointer = event.pointerId;
    suppressNextRowClick = true;
    event.preventDefault();
    applyRegionListSelection(regionId, event, true);
  };

  const handleRegionListClick = (regionId: string, event: MouseEvent) => {
    if (suppressNextRowClick && event.detail !== 0) {
      suppressNextRowClick = false;
      return;
    }

    applyRegionListSelection(regionId, event);
  };

  const handleRegionListPointerEnter = (
    regionId: string,
    event: PointerEvent
  ) => {
    if (!isDragSelecting() || event.pointerId !== rowPointer) {
      return;
    }

    const anchorId = dragSelectionAnchorId();
    if (!anchorId) {
      return;
    }

    const rangeIds = getSelectionRangeIds(anchorId, regionId);
    if (rangeIds.length === 0) {
      return;
    }

    if (regionId !== activeLoopId()) releaseLoop();
    setSelectedRegionId(regionId);
    setSelectedRegionIds(rangeIds);
  };

  const updatePointAnnotationKind = (
    regionId: string,
    nextKind: Extract<AudioAnnotationKind, "beat" | "measure" | "section">
  ) => {
    if (editsDisabled()) return;
    const region =
      regionsPlugin
        ?.getRegions()
        .find((candidate) => candidate.id === regionId) || null;
    if (!region) {
      return;
    }

    const currentKind = getAudioRegionKind(region);
    if (currentKind === nextKind || isRangeAnnotation(currentKind)) {
      return;
    }

    const nextLabel = buildRetypedAnnotationLabel(
      stripRegionLabel(region),
      currentKind,
      nextKind
    );
    setAudioRegionMetadata(
      region,
      nextKind,
      nextLabel,
      getAnnotationColor(nextKind)
    );
    syncSerializedRegions();
    schedulePersist();
  };

  const renameRegionById = (regionId: string) => {
    if (editsDisabled()) return;
    const currentRegion = regions().find(
      (candidate) => candidate.id === regionId
    );
    if (!currentRegion) {
      return;
    }

    const currentLabel = getRegionDisplayLabel(currentRegion);
    const nextLabel = globalThis.prompt("Rename mark or region", currentLabel);
    if (nextLabel === null) {
      return;
    }

    const trimmedLabel = nextLabel.trim();
    if (!trimmedLabel || trimmedLabel === currentLabel) {
      return;
    }

    const region =
      regionsPlugin
        ?.getRegions()
        .find((candidate) => candidate.id === regionId) || null;
    const kind = getAudioRegionKind(currentRegion);

    if (region) {
      setAudioRegionMetadata(
        region,
        kind,
        trimmedLabel,
        typeof region.color === "string"
          ? region.color
          : getAnnotationColor(kind)
      );
      syncSerializedRegions();
      schedulePersist();
      return;
    }

    const nextRegions = sortStoredAudioRegions(
      regions().map((candidate) =>
        candidate.id === regionId
          ? {
              ...candidate,
              label: trimmedLabel,
            }
          : candidate
      )
    );
    setRegions(nextRegions);
    reconcileSelection(nextRegions);
    schedulePersist();
  };

  const handleAnnotationHotkeys = (event: KeyboardEvent) => {
    if (frozen() || deletion().length) return;
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      shouldIgnoreAnnotationHotkeys(event.target)
    ) {
      return;
    }

    switch (event.key.toLowerCase()) {
      case "backspace":
      case "delete":
        if (selectedRegionIds().length > 0) {
          event.preventDefault();
          removeSelectedRegions();
        }
        break;
      case "b":
        event.preventDefault();
        addAnnotation("beat");
        break;
      case "m":
        event.preventDefault();
        addAnnotation("measure");
        break;
      case "s":
        event.preventDefault();
        addAnnotation("section");
        break;
      default:
        break;
    }
  };

  const shouldIgnoreTransportHotkeys = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) {
      return false;
    }

    const editableTarget = target.closest<HTMLElement>(
      "input, textarea, [contenteditable='true']"
    );
    if (!editableTarget || editableTarget.isContentEditable) {
      return Boolean(editableTarget?.isContentEditable);
    }

    if (editableTarget instanceof HTMLTextAreaElement) {
      return true;
    }

    if (!(editableTarget instanceof HTMLInputElement)) {
      return false;
    }

    return ![
      "button",
      "checkbox",
      "color",
      "file",
      "hidden",
      "radio",
      "range",
      "reset",
      "submit",
    ].includes(editableTarget.type);
  };

  const handleTransportHotkeys = (event: KeyboardEvent) => {
    if (frozen() || deletion().length) return;
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing ||
      shouldIgnoreTransportHotkeys(event.target)
    ) {
      return;
    }

    const key = event.key.toLowerCase();
    if (!["/", ".", ","].includes(key)) return;
    event.preventDefault();
    if (!isReady()) return;
    if (key === "/") transport.stop();
    else if (key === ".") {
      if (transport.canRestart()) transport.restart();
    } else handlePlayPause();
  };

  const beginWavePointer = (event: PointerEvent) => {
    if (waveformPointer !== null || event.button !== 0) return;
    waveformPointer = event.pointerId;
    waveformReleased = false;
  };
  const finishPointer = (event: PointerEvent) => {
    if (event.pointerId === waveformPointer) {
      waveformReleased = event.type === "pointerup";
      waveformPointer = null;
    }
    if (rowPointer !== event.pointerId) return;
    rowPointer = null;
    if (event.type === "pointercancel") suppressNextRowClick = false;
    setIsDragSelecting(false);
    setDragSelectionAnchorId(null);
  };

  const shouldAbortMediaInitialization = () =>
    isDisposing || frozen() || !waveformContainerRef;

  function initializeRecording(
    pinnedBlob: Blob | null,
    networkSourceUrl: string
  ) {
    if (shouldAbortMediaInitialization()) {
      return;
    }

    const nextObjectUrl = pinnedBlob ? URL.createObjectURL(pinnedBlob) : null;
    if (shouldAbortMediaInitialization()) {
      if (nextObjectUrl) {
        URL.revokeObjectURL(nextObjectUrl);
      }
      return;
    }

    const sourceUrl = nextObjectUrl ?? networkSourceUrl;
    playbackSource = sourceUrl;

    if (pinnedBlob) {
      objectUrlToRevoke = sourceUrl;
      setAudioSourceState("pinned");
    } else if (typeof navigator !== "undefined" && !navigator.onLine) {
      setAudioSourceState("offline-missing");
    } else {
      setAudioSourceState("network");
    }

    if (shouldAbortMediaInitialization()) {
      if (nextObjectUrl) {
        URL.revokeObjectURL(nextObjectUrl);
      }
      return;
    }

    audioElement = new Audio(sourceUrl);
    audioElement.preload = "auto";
    audioElement.crossOrigin = "anonymous";
    setPreservePitch();

    if (shouldAbortMediaInitialization()) {
      audioElement.pause();
      audioElement = null;
      if (nextObjectUrl) {
        URL.revokeObjectURL(nextObjectUrl);
      }
    }
  }

  onMount(() => {
    if (db && target)
      registration = registerAudioSave(
        db,
        target.listenerId,
        referenceId,
        freezePlayer
      );
    document.addEventListener("visibilitychange", visibilityChanged);
    globalThis.addEventListener("pagehide", backgroundCheckpoint);
    props.onPersistRequestChange?.(async () => {
      if (frozen()) {
        await registration?.finish();
        return;
      }
      do {
        if (isPlaying()) transport.pause();
        await flushPendingPersist(true);
      } while (hasPendingStateChanges || isPlaying());
    });

    void (async () => {
      let videoLength: number | undefined;
      if (video) {
        videoLength = await video.connect(
          transport,
          () => activeLoop()?.end,
          playbackRate(),
          settingsChanged
        );
      } else {
        const accessToken = session()?.access_token;
        const networkSourceUrl = attachMediaAuthTokenToUrl(
          props.track.url,
          accessToken
        );
        let pinnedBlob: Blob | null = null;
        try {
          pinnedBlob = await getMediaVaultBlob(props.track.url);
        } catch (error) {
          console.error("Failed to load pinned audio from media vault:", error);
        }
        initializeRecording(pinnedBlob, networkSourceUrl);
      }
      if (shouldAbortMediaInitialization()) return;
      regionsPlugin = RegionsPlugin.create();
      guides = WaveformGuides.create({
        onWaveformDrag: setDragPreview,
        formatTime: markTime,
        onMoveStart(time) {
          const loop = activeLoop();
          if (loop && (time < loop.start || time >= loop.end)) releaseLoop();
          transport.choose(time);
        },
      });
      waveSurfer = WaveSurfer.create({
        container: waveformContainerRef!,
        // A source-less, duration-only surface gives video the exact same
        // region geometry as audio. No YouTube media is fetched or decoded here.
        media: audioElement ?? new Audio(),
        ...(video
          ? {
              duration: videoLength,
              peaks: [[0, 0]],
              renderFunction: (_, ctx) =>
                video.drawRuler(ctx, waveSurfer?.getWrapper().clientWidth ?? 0),
            }
          : {}),
        waveColor: "#94a3b8",
        progressColor: "#0f172a",
        cursorColor: "#2563eb",
        barWidth: 2,
        barGap: 1,
        height: video ? "auto" : 128,
        normalize: true,
        dragToSeek: true,
        plugins: [regionsPlugin, guides],
      });

      if (!video) waveSurfer.setPlaybackRate(playbackRate(), true);

      waveSurfer.on("resize", applyZoom);
      waveSurfer.on("ready", () => {
        if (shouldAbortMediaInitialization()) return;
        setDuration(
          waveSurfer?.getDuration() || props.track.durationSeconds || 0
        );
        ++loadVersion;
        setErrorMessage(null);
        setRetryingLoad(false);
        setIsReady(true);
        if (!video) installMediaControls();
        applyZoom();

        const persistedRegions = initialStoredState.regions;
        isRestoringRegions = true;
        regionsPlugin?.clearRegions();
        for (const region of persistedRegions) {
          const kind = getAudioRegionKind(region);
          const label = region.label || getAnnotationKindLabel(kind);
          const restoredRegion = regionsPlugin?.addRegion({
            id: region.id,
            start: region.start,
            ...(isRangeAnnotation(kind) &&
            region.end !== null &&
            region.end !== undefined
              ? { end: region.end }
              : {}),
            content: waveformLabel(kind, region.id, label),
            color: region.color || getAnnotationColor(kind),
            drag: true,
            resize: isRangeAnnotation(kind),
          });
          if (restoredRegion) {
            setAudioRegionMetadata(
              restoredRegion,
              kind,
              label,
              region.color || getAnnotationColor(kind)
            );
          }
        }
        isRestoringRegions = false;
        // Region selection is session-only. A persisted loop setting without a
        // selected loop would misleadingly appear enabled but play from zero.
        setLoopEnabled(false);
        const restoredRegions = syncSerializedRegions();
        transport.restore(
          initialStoredState.positions.chosenStart,
          initialStoredState.positions.playhead
        );
        positions = {
          chosenStart: transport.start(),
          playhead: transport.head(),
        };
        // Restoring defaults, clamping to duration and rendering legacy marks are not local edits.
        accepted = {
          regions: restoredRegions,
          positions,
          // Tempo and zoom can already have pending edits while the media loads.
          settings: { ...accepted.settings, loopEnabled: false },
        };
        video?.loaded();
        if (pendingVideoSettings) {
          pendingVideoSettings = false;
          schedulePersist();
        }
      });

      if (!video) {
        waveSurfer.on("play", () => {
          ++loadVersion;
          setErrorMessage(null);
          setRetryingLoad(false);
          transport.mediaPlay();
        });
        waveSurfer.on("pause", () =>
          transport.mediaPause(audioElement?.ended === true)
        );
        waveSurfer.on("finish", transport.finish);
        waveSurfer.on("timeupdate", transport.timeUpdate);
      }
      waveSurfer.on("dragstart", () => {
        draggingWaveform = true;
        // The plugin previews renderer moves. Only the release seeks the media.
        waveSurfer?.toggleInteraction(false);
      });
      waveSurfer.on("interaction", (time) => {
        if (draggingWaveform) setDragPreview(time);
        else {
          releaseLoop();
          transport.choose(time);
        }
      });
      waveSurfer.on("dragend", (fraction) => {
        draggingWaveform = false;
        waveSurfer?.toggleInteraction(true);
        setDragPreview(null);
        if (waveformReleased) {
          releaseLoop();
          transport.choose(fraction * duration());
        }
        waveformReleased = false;
      });
      waveSurfer.on("error", () => void reportLoadFailure());

      regionsPlugin.on("region-created", (region) => {
        if (isRestoringRegions || isDisposing) {
          return;
        }
        releaseLoop();
        setSingleSelection(region.id);
        syncSerializedRegions();
        schedulePersist();
      });

      regionsPlugin.on("region-update", (region) => {
        // Follow the drag visually. Transport adopts the edited bounds on release.
        if (region.id === activeLoopId()) {
          guides?.setActiveLoop(region, duration(), loopEnabled());
          guides?.setPosition(region.start, duration());
        }
      });
      regionsPlugin.on("region-updated", (region) => {
        if (isRestoringRegions || isDisposing) {
          return;
        }
        const previous = region.id === activeLoopId() ? activeLoop() : null;
        syncSerializedRegions();
        if (
          previous &&
          (previous.start !== region.start || previous.end !== region.end)
        ) {
          if (region.end > region.start) transport.followEditedLoop(region);
          else releaseLoop();
        }
        if (previous) guides?.setPosition(transport.start(), duration());
        schedulePersist();
      });

      regionsPlugin.on("region-removed", (region) => {
        if (isDisposing) {
          return;
        }

        if (selectedRegionId() === region.id) {
          setSelectedRegionId(null);
        }
        if (isRestoringRegions) {
          return;
        }
        syncSerializedRegions();
        if (activeLoopId() === region.id) releaseLoop();
        schedulePersist();
      });

      regionsPlugin.on("region-clicked", (region, event) => {
        setSingleSelection(region.id);
        if (getAudioRegionKind(region) === "loop") {
          // Bubble to the renderer for the pointer time, including at nonzero zoom.
          return;
        }
        event.stopPropagation();
        releaseLoop();
        transport.choose(region.start);
      });
    })().catch(reportLoadFailure);

    if (video) globalThis.addEventListener("keydown", handleAnnotationHotkeys);
    else document.addEventListener("keydown", handleAnnotationHotkeys);
    document.addEventListener("keydown", handleTransportHotkeys);
    waveformContainerRef?.addEventListener(
      "pointerdown",
      beginWavePointer,
      true
    );
    // WaveSurfer reports both release and cancellation as dragend on window.
    globalThis.addEventListener("pointerup", finishPointer, true);
    globalThis.addEventListener("pointercancel", finishPointer, true);
  });

  onCleanup(() => {
    if (video && isPlaying()) transport.pause();
    isDisposing = true;
    if (mediaSessionOwner === mediaOwner) {
      mediaSessionOwner = null;
      for (const action of mediaActions)
        navigator.mediaSession.setActionHandler(action, null);
    }
    document.removeEventListener("visibilitychange", visibilityChanged);
    globalThis.removeEventListener("pagehide", backgroundCheckpoint);
    if (registration) {
      // Capture before destroy. Auth retains this snapshot and any failed save
      // for a teardown retry even if the layout unmounts first.
      void registration.finish().catch(() => {});
    } else {
      transport.dispose();
    }
    audioElement?.pause();
    props.onPersistRequestChange?.(null);

    if (video)
      globalThis.removeEventListener("keydown", handleAnnotationHotkeys);
    else document.removeEventListener("keydown", handleAnnotationHotkeys);
    document.removeEventListener("keydown", handleTransportHotkeys);
    waveformContainerRef?.removeEventListener(
      "pointerdown",
      beginWavePointer,
      true
    );
    globalThis.removeEventListener("pointerup", finishPointer, true);
    globalThis.removeEventListener("pointercancel", finishPointer, true);

    waveSurfer?.destroy();
    waveSurfer = null;
    // WaveSurfer leaves externally supplied media untouched. Release our source
    // after its listeners are detached, including downloads still in progress.
    audioElement?.removeAttribute("src");
    audioElement?.load();
    audioElement = null;
    regionsPlugin = null;
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
      objectUrlToRevoke = null;
    }
  });

  return (
    <div
      class="@container flex min-h-0 min-w-0 flex-1 flex-col gap-1 sm:gap-3"
      inert={frozen()}
      data-testid="audio-player-panel"
    >
      <Show when={deletion().length > 0}>
        <ConfirmDialog
          isOpen
          mount={waveformContainerRef?.closest("dialog") ?? undefined}
          title={`Delete ${deletion().length} saved ${deletion().length === 1 ? "annotation" : "annotations"}?`}
          message={removalMessage()}
          confirmText={
            deletion().length === 1 ? "Delete annotation" : "Delete annotations"
          }
          returnFocus={() =>
            deletionTrigger instanceof HTMLElement &&
            deletionTrigger.isConnected &&
            !deletionTrigger.matches(":disabled, body")
              ? deletionTrigger
              : addLoopButton
          }
          onCancel={() => setDeletion([])}
          onConfirm={confirmRemoval}
        />
      </Show>
      <PlayerToolbar
        player="audio"
        playing={isPlaying()}
        paused={transport.paused()}
        canPlay={isReady() && transport.canPlay()}
        canRestart={isReady() && transport.canRestart()}
        canStop={isReady() && transport.canStop()}
        onPlayPause={handlePlayPause}
        onRestart={() => transport.restart()}
        onStop={transport.stop}
        summary={
          <>
            {markTime(currentTime())} / {markTime(duration())} · Start{" "}
            {formatTime(transport.start())} · Count-in{" "}
            <Show
              when={video && transport.countInPulse()}
              fallback={countInEnabled() ? "on" : "off"}
            >
              {transport.countInPulse()} / 4
            </Show>
          </>
        }
        settings={
          <>
            {video ? (
              video.tempo()
            ) : (
              <AudioPercentageControl
                label="Tempo"
                min={MIN_TEMPO_PERCENT}
                max={MAX_TEMPO_PERCENT}
                value={Math.round(playbackRate() * 100)}
                onCommit={(percent) => {
                  const rate = percent / 100;
                  setPlaybackRate(rate);
                  setPreservePitch();
                  waveSurfer?.setPlaybackRate(rate, true);
                  schedulePersist();
                }}
              />
            )}
            <AudioPercentageControl
              label="Zoom"
              min={100}
              max={MAX_ZOOM_PERCENT}
              value={displayedZoom()}
              onCommit={(percent) => {
                setZoomPercent(percent);
                applyZoom();
                settingsChanged();
              }}
            />
          </>
        }
      >
        <div class="flex flex-col gap-1 font-medium tabular-nums whitespace-nowrap">
          Position{" "}
          <span class="flex h-[var(--control-height)] items-center text-muted-foreground">
            <span data-testid="audio-player-current-time">
              {formatTime(currentTime())}
            </span>
            <span class="px-1 text-muted-foreground">/</span>
            <span data-testid="audio-player-duration">
              {formatTime(duration())}
            </span>
          </span>
        </div>
        <span
          aria-live="polite"
          class="flex flex-col gap-1 font-medium tabular-nums whitespace-nowrap"
          data-testid="audio-player-chosen-start"
        >
          Chosen start{" "}
          <span class="flex h-[var(--control-height)] items-center text-muted-foreground">
            {formatTime(transport.start())}
          </span>
        </span>
        <PlayerToggle
          checked={countInEnabled()}
          disabled={!isReady()}
          onChange={setCountInEnabled}
          id="audio-player-count-in-toggle"
        >
          <Show
            when={video && transport.countInPulse()}
            fallback="4-beat count-in"
          >
            Count-in {transport.countInPulse()} / 4
          </Show>
        </PlayerToggle>
      </PlayerToolbar>
      <output class="sr-only">{transport.announcement()}</output>
      <Show when={isReady() && !transport.canRestart()}>
        <output class="text-sm text-foreground">
          Choose an earlier start to play from there.
        </output>
      </Show>

      <div
        class="min-w-0 shrink-0"
        classList={{
          "grid gap-1 sm:gap-3 items-start": Boolean(video),
          "youtube-mini": Boolean(video?.mini() && !video.error()),
          "@[48rem]:grid-cols-[22.25rem_minmax(0,1fr)]": Boolean(
            video && !video.large() && !video.mini()
          ),
        }}
      >
        {video?.display()}
        <PlayerDisplay
          class={
            video
              ? "min-w-0 @max-[43rem]:[&>div:first-child]:p-0 @max-[43rem]:[&>div:last-child]:hidden"
              : "min-w-0 max-sm:[&>div:first-child]:p-1 max-sm:[&>div:last-child]:min-h-6 max-sm:[&>div:last-child]:py-0 max-sm:[&>div:last-child]:text-xs"
          }
          status={
            <div class="flex w-full min-w-0 items-center gap-2">
              <span
                class="font-medium text-foreground"
                classList={{
                  "@[32rem]:flex-1": audioSourceState() !== "network",
                }}
              >
                <Show
                  when={transport.countInPulse()}
                  fallback={video ? "Timeline" : "Waveform"}
                >
                  <span
                    class="tabular-nums"
                    data-testid="audio-player-count-in-indicator"
                  >
                    Count-in {transport.countInPulse()} / 4
                  </span>
                </Show>
              </span>
              <Show when={audioSourceState() !== "network"}>
                <output
                  class="shrink-0"
                  data-testid="audio-player-source-status"
                >
                  {audioSourceState() === "pinned"
                    ? "Available offline"
                    : "Unavailable offline"}
                </output>
              </Show>
              <span
                class="min-w-0 flex-1 truncate text-right"
                title={props.track.originalFilename ?? undefined}
              >
                {video
                  ? `${markTime(currentTime())} / ${markTime(duration())}`
                  : props.track.originalFilename}
              </span>
            </div>
          }
        >
          <div
            ref={waveformContainerRef}
            class="audio-player-waveform w-full"
            classList={{
              "h-32 @max-[43rem]:h-[88px]": Boolean(video),
              "min-h-[128px]": !video,
            }}
            data-testid="audio-player-waveform"
          />
        </PlayerDisplay>
      </div>
      <Show when={saveFailed()}>
        <div
          role="alert"
          class="flex items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          <span>Couldn’t save your player changes.</span>
          <button
            type="button"
            class="min-h-11 px-2 underline"
            disabled={retryingSave()}
            onClick={() => void retrySave()}
          >
            {retryingSave() ? "Saving…" : "Retry"}
          </button>
        </div>
      </Show>
      <Show when={errorMessage()}>
        <div
          role="alert"
          class="rounded-md border border-destructive px-3 py-2 text-sm text-destructive"
        >
          {errorMessage()}
          <Show when={waveSurfer && playbackSource && !isReady()}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retryingLoad()}
              onClick={retryLoad}
            >
              {retryingLoad() ? "Retrying…" : "Retry"}
            </Button>
          </Show>
        </div>
      </Show>

      <div class="grid grow shrink-0 gap-2 grid-rows-[auto_minmax(9rem,1fr)] @[52rem]:grid-rows-1 @[52rem]:grid-cols-[minmax(0,1fr)_21rem]">
        <div class="@container/tools min-w-0 space-y-1 @[52rem]:space-y-2 @[52rem]:p-3">
          <div class="flex items-center gap-1">
            <For
              each={
                [
                  { kind: "beat", label: "Beat", icon: Activity },
                  { kind: "measure", label: "Measure", icon: Columns3 },
                  { kind: "section", label: "Section", icon: Flag },
                ] as const
              }
            >
              {(mark) => (
                <Button
                  type="button"
                  variant="outline"
                  aria-label={`Add ${mark.label} Mark`}
                  title={`Add ${mark.label} Mark (${mark.label[0]})`}
                  onClick={() => addAnnotation(mark.kind)}
                  disabled={Boolean(video && !isReady())}
                  class="h-11 flex-1 flex-col gap-0.5 px-1 text-xs @[25rem]/tools:flex-row @[25rem]/tools:gap-1 @[25rem]/tools:text-sm"
                  data-testid={`audio-player-add-${mark.kind}-button`}
                >
                  <mark.icon aria-hidden="true" class="size-4" />
                  {mark.label}
                  <span class="hidden text-xs text-muted-foreground @[30rem]/tools:inline">
                    ({mark.label[0]})
                  </span>
                </Button>
              )}
            </For>
            <Button
              type="button"
              onClick={(event) => removeSelectedRegions(event.currentTarget)}
              disabled={editsDisabled() || selectedRegionIds().length === 0}
              variant="destructive-ghost"
              aria-label="Remove Selected"
              title="Remove Selected"
              class="h-11 min-w-11 gap-1 px-1"
              data-testid="audio-player-remove-region-button"
            >
              <Trash2 aria-hidden="true" class="size-4" />
              <span class="hidden @[25rem]/tools:inline">Remove Selected</span>
            </Button>
          </div>
          <div class="flex items-center gap-1 whitespace-nowrap text-xs @[28rem]/tools:gap-2">
            <Button
              type="button"
              ref={addLoopButton}
              onClick={() => addAnnotation("loop")}
              disabled={Boolean(video && !isReady())}
              variant="outline"
              aria-label="Add Loop Region"
              title="Add Loop Region"
              class="h-11 min-w-11 flex-col gap-0.5 px-1 text-xs @[25rem]/tools:flex-row @[25rem]/tools:gap-1 @[25rem]/tools:text-sm"
              data-testid="audio-player-add-region-button"
            >
              <Repeat aria-hidden="true" class="size-4" />
              <span class="@[25rem]/tools:hidden">Loop</span>
              <span class="hidden @[25rem]/tools:inline">Add Loop Region</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!isReady()}
              class="h-11 min-w-11 flex-auto px-1 text-xs @[25rem]/tools:text-sm"
              data-testid="audio-player-set-a"
              onClick={() => {
                releaseLoop();
                setPointA(passageTime());
              }}
            >
              Set A
            </Button>
            <Button
              type="button"
              variant="outline"
              class="h-11 min-w-11 flex-auto px-1 text-xs @[25rem]/tools:text-sm"
              data-testid="audio-player-set-b"
              disabled={
                !isReady() ||
                !validPassage(pointA(), video?.sample() ?? transport.head())
              }
              onClick={finishPassage}
            >
              Set B and Loop
            </Button>
            <Show when={pointA() !== undefined}>
              <span class="hidden @[30rem]/tools:inline">
                A at {markTime(pointA() ?? 0)}
              </span>
              <Button
                type="button"
                variant="ghost"
                class="h-11 min-w-11 px-1 text-xs"
                onClick={() => setPointA(undefined)}
              >
                Cancel
              </Button>
            </Show>
            <Show when={loopEnabled() && activeLoop()}>
              <Button
                type="button"
                variant="ghost"
                class="h-11 min-w-11 px-1 text-xs"
                aria-label="Stop Looping"
                title="Stop Looping"
                onClick={clearSelection}
              >
                <CircleStop
                  aria-hidden="true"
                  class="size-4 @[23rem]/tools:hidden"
                />
                <span class="hidden @[23rem]/tools:inline">Stop Looping</span>
              </Button>
            </Show>
          </div>
          <Show when={pointA() !== undefined}>
            <span class="block text-xs @[30rem]/tools:hidden">
              A at {markTime(pointA() ?? 0)}
            </span>
          </Show>
        </div>

        {/* In the two-column layout, let the tools and available space size the row.
            A long list should scroll without pushing the waveform out of view. */}
        <div class="@container/marks flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background p-2 [contain:size] @[52rem]:min-h-56 @[52rem]:p-3">
          <div class="mb-1 flex items-center justify-between gap-2">
            <h4 class="text-sm font-semibold text-foreground">
              Saved Marks & Regions
            </h4>

            <Show when={selectedRegionIds().length > 0}>
              <button
                type="button"
                onClick={() => clearSelection()}
                class="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                data-testid="audio-player-clear-selection-button"
              >
                <X class="h-3.5 w-3.5" />
                Clear
              </button>
            </Show>
          </div>

          {video?.storageNotice()}
          <ul
            class="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                clearSelection();
              }
            }}
            aria-label="Saved marks and regions"
            data-testid="audio-player-region-list"
          >
            <Show
              when={regions().length > 0}
              fallback={
                <li class="text-sm text-slate-500 dark:text-slate-400">
                  Add loop regions, section marks, or beat and measure marks to
                  save them with this {video ? "video" : "audio"} reference.
                </li>
              }
            >
              <For each={regions()}>
                {(region) =>
                  (() => {
                    const kind = getAudioRegionKind(region);
                    return (
                      <li
                        onPointerEnter={(event) =>
                          handleRegionListPointerEnter(region.id, event)
                        }
                        class="grid w-full grid-cols-[minmax(0,1fr)_auto] @[18rem]/marks:grid-cols-[minmax(0,1fr)_6.5rem_auto] items-center gap-2 rounded-lg border px-2 py-1 text-left transition-colors"
                        data-selected={
                          selectedRegionIds().includes(region.id)
                            ? "true"
                            : "false"
                        }
                        classList={{
                          "border-blue-500 bg-blue-50 dark:border-blue-400 dark:bg-blue-950/40":
                            selectedRegionIds().includes(region.id),
                          "ring-1 ring-inset ring-blue-500 dark:ring-blue-400":
                            selectedRegionId() === region.id,
                          "border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-900":
                            !selectedRegionIds().includes(region.id),
                        }}
                        data-testid={`audio-player-region-${region.id}`}
                      >
                        <button
                          type="button"
                          disabled={!isReady() || frozen()}
                          aria-label={
                            video
                              ? getRegionDisplayLabel(region) +
                                " " +
                                markTime(region.start)
                              : undefined
                          }
                          aria-pressed={
                            video
                              ? selectedRegionIds().includes(region.id)
                              : undefined
                          }
                          onPointerDown={(event) =>
                            handleRegionListPointerDown(region.id, event)
                          }
                          onClick={(event) =>
                            handleRegionListClick(region.id, event)
                          }
                          class="col-span-2 @[18rem]/marks:col-span-1 min-w-0 overflow-hidden text-left text-[13px] font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:text-slate-100"
                        >
                          <span class="sr-only">
                            {selectedRegionIds().includes(region.id)
                              ? "Selected: "
                              : "Not selected: "}
                          </span>
                          <span class="block truncate">
                            {getRegionDisplayLabel(region)}
                          </span>
                          <span class="block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                            {markTime(region.start)}
                            <Show
                              when={
                                isRangeAnnotation(kind) &&
                                region.end !== null &&
                                region.end !== undefined
                              }
                            >
                              <span>
                                {` - ${markTime(region.end || region.start)}`}
                              </span>
                            </Show>
                          </span>
                        </button>

                        <Show
                          when={!isRangeAnnotation(kind)}
                          fallback={
                            <PlayerToggle
                              inline
                              id="audio-player-loop-toggle"
                              ariaLabel={`Loop: ${getRegionDisplayLabel(region)}`}
                              checked={
                                activeLoopId() === region.id && loopEnabled()
                              }
                              disabled={
                                !isReady() ||
                                frozen() ||
                                !region.end ||
                                region.end <= region.start
                              }
                              onChange={(checked) => {
                                if (checked) setPointA(undefined);
                                if (checked && activeLoopId() !== region.id)
                                  applyRegionListSelection(region.id);
                                setLoopEnabled(checked);
                                schedulePersist();
                              }}
                            >
                              Loop
                            </PlayerToggle>
                          }
                        >
                          <select
                            disabled={editsDisabled()}
                            aria-label={`Type of ${getRegionDisplayLabel(region)}`}
                            value={kind}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) =>
                              updatePointAnnotationKind(
                                region.id,
                                event.currentTarget.value as Extract<
                                  AudioAnnotationKind,
                                  "beat" | "measure" | "section"
                                >
                              )
                            }
                            class="disabled:opacity-50 h-7 rounded-md border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                            data-testid={`audio-player-region-type-${region.id}`}
                          >
                            <option value="beat">Beat</option>
                            <option value="measure">Measure</option>
                            <option value="section">Section</option>
                          </select>
                        </Show>

                        <div class="flex items-center gap-1">
                          <button
                            type="button"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              renameRegionById(region.id);
                            }}
                            class="disabled:opacity-50 inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            disabled={editsDisabled()}
                            data-testid={`audio-player-region-rename-${region.id}`}
                          >
                            <span class="sr-only">Rename mark or region</span>
                            <Pencil class="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              requestRemoval([region.id], event.currentTarget);
                            }}
                            class="disabled:opacity-50 inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                            disabled={editsDisabled()}
                            data-testid={`audio-player-region-remove-${region.id}`}
                          >
                            <span class="sr-only">Delete mark or region</span>
                            <Trash2 class="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })()
                }
              </For>
            </Show>
          </ul>
        </div>
      </div>
    </div>
  );
};

export default WaveformAudioPlayer;
