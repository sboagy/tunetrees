/** Exercise reference routing and practice controls with a deterministic IFrame API clock. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AudioPlayerProvider } from "@/components/audio/AudioPlayerContext";
import { AudioPlayerOverlay } from "@/components/audio/AudioPlayerOverlay";
import { useReferences } from "@/components/references/ReferenceContext";
import { ReferenceProvider } from "@/components/references/ReferenceProvider";
import { loadYouTubeApi } from "@/lib/media/youtube-player";
import { youtubeReference } from "@/lib/media/youtube-reference";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "listener" }),
    localDb: () => undefined,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId: () => "jig" }),
}));

const url = "https://www.youtube.com/shorts/fIrXTu3Y26c";
const reference = {
  id: "ref",
  tuneRef: "jig",
  title: "Shannon/Matt Hags Purse",
  url,
  refType: "video",
};
type Options = ConstructorParameters<
  Awaited<ReturnType<typeof loadYouTubeApi>>["Player"]
>[1];
let options: Options;
let clock = 0;
const destroy = vi.fn();
const speed = vi.fn();
const seek = vi.fn((t: number) => {
  clock = t;
});
class FakePlayer {
  constructor(_node: HTMLElement, config: Options) {
    options = config;
    queueMicrotask(config.events.onReady);
  }
  getCurrentTime = () => clock;
  getDuration = () => 71;
  getPlaybackRate = () => 1;
  getAvailablePlaybackRates = () => [0.5, 1];
  setPlaybackRate = speed;
  playVideo = () => options.events.onStateChange({ data: 1 });
  pauseVideo = () => options.events.onStateChange({ data: 2 });
  seekTo = seek;
  destroy = destroy;
}
function Open() {
  const refs = useReferences();
  return (
    <button
      type="button"
      onClick={(e) => refs.openReference(reference, e.currentTarget, {})}
    >
      Open reference
    </button>
  );
}
async function show() {
  render(() => (
    <AudioPlayerProvider>
      <ReferenceProvider>
        <Open />
        <AudioPlayerOverlay />
      </ReferenceProvider>
    </AudioPlayerProvider>
  ));
  fireEvent.click(screen.getByText("Open reference"));
  await waitFor(() =>
    expect(screen.getByText("Set A").hasAttribute("disabled")).toBe(false)
  );
}
const dialog = HTMLDialogElement.prototype;
const descriptors = Object.getOwnPropertyDescriptors(dialog);
beforeEach(() => {
  clock = 0;
  vi.stubGlobal("YT", { Player: FakePlayer });
  Object.defineProperties(dialog, {
    showModal: {
      configurable: true,
      value() {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value() {
        this.open = false;
      },
    },
  });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem('tt:youtube:["listener","ref","fIrXTu3Y26c"]');
  vi.unstubAllGlobals();
  for (const method of ["showModal", "close"] as const) {
    if (descriptors[method])
      Object.defineProperty(dialog, method, descriptors[method]);
    else Reflect.deleteProperty(dialog, method);
  }
  vi.clearAllMocks();
});

it("loads the SDK once on demand and allows a retry after a network failure", async () => {
  vi.stubGlobal("YT", undefined);
  const selector = 'script[src="https://www.youtube.com/iframe_api"]';
  expect(document.querySelector(selector)).toBeNull();
  const first = loadYouTubeApi();
  expect(loadYouTubeApi()).toBe(first);
  document.querySelector(selector)?.dispatchEvent(new Event("error"));
  await expect(first).rejects.toThrow("YouTube did not load");
  expect(document.querySelector(selector)).toBeNull();
  const retry = loadYouTubeApi();
  vi.stubGlobal("YT", { Player: FakePlayer });
  (
    window as Window & { onYouTubeIframeAPIReady?: () => void }
  ).onYouTubeIframeAPIReady?.();
  expect((await retry).Player).toBe(FakePlayer);
  document.querySelector(selector)?.remove();
});

it.each([
  "https://youtu.be/fIrXTu3Y26c?t=1m2s",
  "https://m.youtube.com/watch?v=fIrXTu3Y26c&start=62",
  "https://www.youtube.com/embed/fIrXTu3Y26c#t=62",
])("preserves the start of %s", (link) => {
  expect(youtubeReference(link)).toEqual({ id: "fIrXTu3Y26c", start: 62 });
});
it.each([
  "https://youtube.com.example.com/watch?v=fIrXTu3Y26c",
  "https://youtube.com/playlist?list=fIrXTu3Y26c",
  "https://youtu.be/bad",
  "https://vimeo.com/fIrXTu3Y26c",
])("keeps %s external", (link) => {
  expect(youtubeReference(link)).toBeUndefined();
});

it("opens a Short in the player, offers supported rates and closes cleanly", async () => {
  await show();
  expect(options.videoId).toBe("fIrXTu3Y26c");
  expect(screen.getByText(reference.title)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Tempo"), {
    target: { value: "0.5" },
  });
  expect(speed).toHaveBeenCalledWith(0.5);
  fireEvent.click(
    screen.getByRole("button", { name: "Close YouTube Practice Player" })
  );
  await waitFor(() => expect(destroy).toHaveBeenCalledOnce());
  expect(document.activeElement).toBe(screen.getByText("Open reference"));
});

it("stores a section at the live clock and cues it after reopening", async () => {
  await show();
  clock = 12.3;
  fireEvent.keyDown(window, { key: "s" });
  cleanup();
  await show();
  fireEvent.click(screen.getByRole("button", { name: /^Section 1/ }));
  expect(seek).toHaveBeenCalledWith(12.3, true);
});

it("wraps playback at B and releases the loop when stopped", async () => {
  await show();
  clock = 5;
  fireEvent.click(screen.getByText("Set A"));
  clock = 10;
  const end = screen.getByText("Set B and Loop");
  await waitFor(() => expect(end.hasAttribute("disabled")).toBe(false));
  fireEvent.click(end);
  expect(seek).toHaveBeenCalledWith(5, true);
  fireEvent.click(screen.getByRole("button", { name: /^Play/ }));
  clock = 10.1;
  await waitFor(() => expect(seek).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByText("Stop Looping"));
  options.events.onStateChange({ data: 0 });
  expect(seek).toHaveBeenCalledTimes(2);
});

it("offers the original URL if embedding is denied", async () => {
  await show();
  options.events.onError({ data: 150 });
  expect(screen.getByRole("alert").textContent).toContain(
    "disabled embedded playback"
  );
  expect(screen.getByText("Open on YouTube").getAttribute("href")).toBe(url);
});
