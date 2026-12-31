/** Reopening a saved video must leave the cued thumbnail alone until playback. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import YouTubePracticePlayer from "@/components/audio/YouTubePracticePlayer";
import type { loadYouTubeApi } from "@/lib/media/youtube-player";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ localDb: () => null }),
}));

type Options = ConstructorParameters<
  Awaited<ReturnType<typeof loadYouTubeApi>>["Player"]
>[1];
const video = { id: "123456789ab", start: 0 };
const track = {
  referenceId: "preview",
  listenerId: "me",
  referenceTitle: "Jig",
  url: "https://youtu.be/123456789ab",
  video,
};
const key = 'tt:youtube:["me","preview","123456789ab"]';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
});

async function reopen() {
  localStorage.setItem(
    key,
    JSON.stringify({
      regions: [],
      positions: { chosenStart: 6.56, playhead: 6.56 },
    })
  );
  let events: Options["events"];
  const seek = vi.fn();
  const pause = vi.fn();
  const play = vi.fn(() => events.onStateChange({ data: 1 }));
  class Player {
    constructor(_host: HTMLElement, options: Options) {
      events = options.events;
      queueMicrotask(events.onReady);
    }
    getCurrentTime = () => 0;
    getDuration = () => 86;
    getAvailablePlaybackRates = () => [1];
    getPlaybackRate = () => 1;
    seekTo = seek;
    pauseVideo = pause;
    playVideo = play;
    destroy = vi.fn();
  }
  vi.stubGlobal("YT", { Player });
  render(() => <YouTubePracticePlayer track={track} video={video} />);
  await waitFor(() =>
    expect(screen.getByText("0:06.56 / 1:26.00")).toBeTruthy()
  );
  return {
    seek,
    pause,
    play,
    nativePlay: () => events.onStateChange({ data: 1 }),
  };
}

it("restores the timeline without interrupting the preview and seeks once on Play", async () => {
  const { seek, pause, play } = await reopen();
  expect(seek).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
  expect(seek).toHaveBeenCalledExactlyOnceWith(6.56, true);
});

it("applies the saved position once when playback starts from the iframe", async () => {
  const { seek, nativePlay } = await reopen();
  expect(seek).not.toHaveBeenCalled();
  nativePlay();
  nativePlay();
  expect(seek).toHaveBeenCalledExactlyOnceWith(6.56, true);
});
