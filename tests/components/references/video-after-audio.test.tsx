/** A failed recording save cannot lock a later video with the same reference ID. */
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { useReferences } from "@/components/references/ReferenceContext";
import { ReferenceProvider } from "@/components/references/ReferenceProvider";

const openTrack = vi.fn();
const db = {};
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId: () => "jig" }),
}));
vi.mock("@/lib/db/queries/references", () => ({
  getFavoriteReferences: () => new Map(),
}));
vi.mock("@/components/audio/AudioPlayerContext", () => ({
  useAudioPlayer: () => ({ openTrack, prepareTrackChange: async () => {} }),
}));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "owner" }),
    localDb: () => db,
    remoteSyncDownCompletionVersion: () => 0,
    retryDetachedAudioSave: async () => {
      throw new Error("Save failed");
    },
  }),
}));
afterEach(cleanup);
it("opens a converted video twice without claiming an audio retry", async () => {
  let refs!: ReturnType<typeof useReferences>;
  function Probe() {
    refs = useReferences();
    return null;
  }
  render(() => (
    <ReferenceProvider>
      <Probe />
    </ReferenceProvider>
  ));
  const invoker = document.createElement("button");
  const audio = {
    id: "ref",
    tuneRef: "jig",
    title: "Jig",
    refType: "audio",
    url: "/jig.wav",
  };
  await refs.openReference(audio, invoker, {});
  expect(refs.audioSaveState("ref")).toBe("failed");
  const video = {
    ...audio,
    refType: "video",
    url: "https://youtu.be/123456789ab",
  };
  await refs.openReference(video, invoker);
  await refs.openReference(video, invoker);
  expect(openTrack).toHaveBeenCalledTimes(2);
  expect(refs.audioSaveState("ref")).toBe("failed");
});
