/**
 * Keeps tune titles in sync with the listener's local favorites. The sidebar and
 * grids share one audio-open request, including save retries and private storage.
 */
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  type ParentComponent,
} from "solid-js";
import { toast } from "solid-sonner";
import { useAudioPlayer } from "@/components/audio/AudioPlayerContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { resolveByosAudioForPlayback } from "@/lib/byos/audio";
import { useCurrentTune } from "@/lib/context/CurrentTuneContext";
import {
  getMediaAssetByReferenceId,
  type MediaAsset,
} from "@/lib/db/queries/media-assets";
import {
  type FavoriteReference,
  getFavoriteReferences,
} from "@/lib/db/queries/references";
import { youtubeReference } from "@/lib/media/youtube-reference";
import {
  type AudioSaveState,
  defaultAudioTitle,
  ReferenceContext,
} from "./ReferenceContext";

export const ReferenceProvider: ParentComponent = (props) => {
  const { openTrack, prepareTrackChange } = useAudioPlayer();
  const {
    session,
    user,
    localDb,
    retryDetachedAudioSave,
    remoteSyncDownCompletionVersion,
  } = useAuth();
  const { currentTuneId } = useCurrentTune();
  const [revision, setRevision] = createSignal(0);
  const refreshFavorites = () => setRevision((n) => n + 1);
  globalThis.addEventListener("byos-upload-complete", refreshFavorites);
  onCleanup(() =>
    globalThis.removeEventListener("byos-upload-complete", refreshFavorites)
  );
  const favorites = createMemo(() => {
    revision();
    remoteSyncDownCompletionVersion();
    const db = localDb();
    const owner = user()?.id;
    return db && owner ? getFavoriteReferences(db, owner) : undefined;
  });

  const [audioSaveStates, setAudioSaveStates] = createSignal(
    new Map<string, AudioSaveState>()
  );
  createEffect(
    on([localDb, () => user()?.id], () => setAudioSaveStates(new Map()))
  );
  const setAudioSaveState = (key: string, state?: AudioSaveState) => {
    setAudioSaveStates((previous) => {
      if (previous.get(key) === state) return previous;
      const next = new Map(previous);
      if (state) next.set(key, state);
      else next.delete(key);
      return next;
    });
  };
  const failureKey = (referenceId: string, owner = user()?.id) =>
    JSON.stringify([owner, referenceId]);
  let openRequest = 0;
  createEffect(() => {
    currentTuneId();
    ++openRequest;
  });
  onCleanup(() => ++openRequest);
  const resolvePlaybackUrl = (
    referenceUrl: string,
    asset: MediaAsset | undefined,
    listenerId: string | undefined
  ) => {
    if (asset?.storageKind !== "byos") {
      if (referenceUrl.startsWith("byos:"))
        throw new Error("Missing private audio asset");
      return referenceUrl;
    }
    if (!listenerId) throw new Error("Missing audio listener");
    return resolveByosAudioForPlayback(asset, {
      userId: listenerId,
      getAppAccessToken: () => session()?.access_token,
    });
  };

  const loadAudioTrack = async (
    reference: FavoriteReference,
    invoker: HTMLButtonElement,
    isCurrentOpen: () => boolean,
    sidebarAsset?: MediaAsset
  ) => {
    if (!isCurrentOpen()) return;
    const db = localDb();
    const listenerId = user()?.id;
    let freshMediaAsset: MediaAsset | undefined;
    let playbackUrl: string;
    try {
      if (db && listenerId)
        freshMediaAsset = await getMediaAssetByReferenceId(
          db,
          reference.id,
          listenerId
        );
      if (!isCurrentOpen()) return;
      playbackUrl = await resolvePlaybackUrl(
        reference.url,
        freshMediaAsset ?? sidebarAsset,
        listenerId
      );
    } catch {
      if (isCurrentOpen())
        toast.error("This audio is unavailable on this device.");
      return;
    }

    if (!isCurrentOpen()) return;
    const mediaAsset = freshMediaAsset ?? sidebarAsset;
    openTrack(
      {
        listenerId,
        assetId: freshMediaAsset?.id,
        referenceId: reference.id,
        referenceTitle:
          reference.title ||
          defaultAudioTitle(
            mediaAsset?.originalFilename || `audio-${reference.id}.mp3`
          ),
        url: playbackUrl,
        regionsJson: freshMediaAsset?.regionsJson,
        durationSeconds: mediaAsset?.durationSeconds,
        contentType: mediaAsset?.contentType,
        originalFilename: mediaAsset?.originalFilename,
      },
      invoker
    );
  };

  const handleOpenReference = async (
    reference: FavoriteReference,
    invoker: HTMLButtonElement,
    sidebar?: { asset?: MediaAsset }
  ) => {
    const video =
      reference.refType === "audio"
        ? undefined
        : youtubeReference(reference.url);
    if (!video && reference.refType !== "audio") {
      globalThis.open(reference.url, "_blank", "noopener,noreferrer");
      return;
    }

    const db = localDb();
    const listenerId = user()?.id;
    const key = failureKey(reference.id, listenerId);
    const previous = audioSaveStates().get(key);
    if (!video && previous === "retrying") return;
    const retryingAudio = !video && previous === "failed";
    if (retryingAudio) setAudioSaveState(key, "retrying");
    const request = ++openRequest;
    const tuneId = currentTuneId();
    const ownsDb = () => user()?.id === listenerId && localDb() === db;
    const isCurrentOpen = () =>
      openRequest === request && currentTuneId() === tuneId && ownsDb();
    try {
      await prepareTrackChange();
    } catch {
      if (retryingAudio && ownsDb()) setAudioSaveState(key, previous);
      return;
    }
    if (video) {
      if (isCurrentOpen())
        openTrack(
          {
            referenceId: reference.id,
            listenerId,
            referenceTitle: reference.title || "YouTube video",
            url: reference.url,
            video,
          },
          invoker
        );
      return;
    }
    if (!ownsDb()) return;
    try {
      if (db) await retryDetachedAudioSave(db, reference.id);
    } catch {
      if (ownsDb()) setAudioSaveState(key, "failed");
      if (isCurrentOpen() && !sidebar)
        toast.error(
          "Couldn’t save the previous playback position. Select the title to retry."
        );
      return;
    }
    if (!ownsDb()) return;
    setAudioSaveState(key);
    await loadAudioTrack(reference, invoker, isCurrentOpen, sidebar?.asset);
  };

  return (
    <ReferenceContext.Provider
      value={{
        favoriteFor: (id) => favorites()?.get(id),
        refreshFavorites,
        audioSaveState: (id) => audioSaveStates().get(failureKey(id)),
        openReference: handleOpenReference,
      }}
    >
      {props.children}
    </ReferenceContext.Provider>
  );
};
