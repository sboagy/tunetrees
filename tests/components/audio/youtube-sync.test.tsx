/** Exercise the gaps between iframe readiness, timeline restore and native callbacks. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import YouTubePracticePlayer from "@/components/audio/YouTubePracticePlayer";
import type { AudioSnapshot } from "@/lib/media/audio-player-state";
import type { loadYouTubeApi } from "@/lib/media/youtube-player";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ localDb: () => null }),
}));

type Options = ConstructorParameters<
  Awaited<ReturnType<typeof loadYouTubeApi>>["Player"]
>[1];
const video = { id: "123456789ab", start: 0 };
const track = {
  referenceId: "video-ref",
  listenerId: "me",
  referenceTitle: "Jig",
  url: "https://youtu.be/123456789ab",
  video,
};
const key = 'tt:youtube:["me","video-ref","123456789ab"]';
const snapshot = () =>
  JSON.parse(localStorage.getItem(key) ?? "null") as AudioSnapshot;
let clock = 0;

let duration = 0;
let events: Options["events"];
const pause = vi.fn();
const rate = vi.fn();
class Player {
  constructor(_host: HTMLElement, config: Options) {
    events = config.events;
    queueMicrotask(events.onReady);
  }
  getDuration = () => duration;
  getCurrentTime = () => clock;
  getAvailablePlaybackRates = () => [0.5, 0.75, 1];
  getPlaybackRate = () => 1;
  setPlaybackRate = rate;
  seekTo = (time: number) => {
    clock = Math.floor(time);
  };
  pauseVideo = pause;
  playVideo = vi.fn();
  destroy = vi.fn();
}
beforeEach(() => {
  duration = 0;
  clock = 0;
  vi.stubGlobal("YT", { Player });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(key);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
const click = (name: string) =>
  fireEvent.click(screen.getByTestId(`audio-player-${name}`));
async function mount() {
  render(() => <YouTubePracticePlayer track={track} video={video} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Tempo").hasAttribute("disabled")).toBe(false)
  );
}
async function ready() {
  duration = 75;
  await waitFor(() =>
    expect(
      screen.getByTestId("audio-player-play-toggle").hasAttribute("disabled")
    ).toBe(false)
  );
}

it("flushes early zoom after restoring marks and saves requested tempo before confirmation", async () => {
  const initial = JSON.stringify({
    settings: {
      playbackRate: 0.5,
      zoomPercent: 100,
      zoomLevel: 0,
      loopEnabled: false,
    },
    regions: [{ id: "a", kind: "beat", start: 2, label: "Downbeat" }],
    positions: { chosenStart: 2, playhead: 2 },
  });
  localStorage.setItem(key, initial);
  await mount();
  expect(rate).toHaveBeenCalledWith(0.5);
  fireEvent.change(screen.getByTestId("audio-player-zoom-input"), {
    target: { value: "300" },
  });
  expect(localStorage.getItem(key)).toBe(initial);
  await ready();
  expect(snapshot().regions[0].label).toBe("Downbeat");
  expect(snapshot().settings).toMatchObject({
    zoomPercent: 300,
    playbackRate: 0.5,
  });
  fireEvent.change(screen.getByLabelText("Tempo"), {
    target: { value: "0.75" },
  });
  expect(snapshot().settings.playbackRate).toBe(0.75);
  events.onPlaybackRateChange({ data: 1 });
  expect(snapshot().settings.playbackRate).toBe(1);
});
it("pauses native playback on pagehide before duration arrives", async () => {
  await mount();
  events.onStateChange({ data: 1 });
  fireEvent(globalThis.window, new Event("pagehide"));
  expect(pause).toHaveBeenCalledOnce();
  await ready();
  expect(screen.getByTestId("audio-player-play-toggle").textContent).toContain(
    "Play"
  );
});
it("tracks a paused native scrub after an exact timeline cue", async () => {
  await mount();
  await ready();
  clock = 6.375;
  click("add-beat-button");
  fireEvent.click(screen.getByRole("button", { name: /^Beat 1/ }));
  expect(clock).toBe(6);
  clock = 16.25;
  await waitFor(() => expect(snapshot().positions.playhead).toBe(16.25));
  click("add-section-button");
  expect(snapshot().regions.find((r) => r.kind === "section")?.start).toBe(
    16.25
  );
});
it("confirms both keyboard and individual removal with the saved name", async () => {
  await mount();
  await ready();
  click("add-beat-button");
  const id = snapshot().regions[0].id;
  click(`region-remove-${id}`);
  expect(screen.getByText(/permanently removes.*Beat 1/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: /^Beat 1/ }));
  fireEvent.keyDown(globalThis.window, { key: "Delete" });
  expect(snapshot().regions).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Delete annotation" }));
  expect(snapshot().regions).toHaveLength(0);
});
