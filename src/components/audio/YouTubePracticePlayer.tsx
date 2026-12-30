/** Lazy entry point. Retry replaces the failed iframe and its timeline together. */
import { createSignal, Show } from "solid-js";
import type { AudioPlayerTrack } from "./AudioPlayerContext";
import WaveformAudioPlayer from "./WaveformAudioPlayer";
import { createVideo } from "./youtube-playback";

interface Props {
  track: AudioPlayerTrack;
  video: NonNullable<AudioPlayerTrack["video"]>;
}
function VideoSession(props: Props & { retry: () => void }) {
  const playback = createVideo(props.track, props.video, props.retry);
  return <WaveformAudioPlayer track={props.track} video={playback} />;
}

export default function YouTubePracticePlayer(props: Props) {
  const [attempt, setAttempt] = createSignal(1);
  return (
    <Show keyed when={attempt()}>
      {(_attempt) => (
        <VideoSession {...props} retry={() => setAttempt((n) => n + 1)} />
      )}
    </Show>
  );
}
