/** Run the shared editor and real WaveSurfer regions against a controllable iframe clock. */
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
let events: Options["events"];
const seek = vi.fn((time: number) => {
  clock = time;
});
const play = vi.fn(() => events.onStateChange({ data: 1 }));
const pause = vi.fn(() => events.onStateChange({ data: 2 }));
class Player {
  constructor(_node: HTMLElement, options: Options) {
    events = options.events;
    queueMicrotask(events.onReady);
  }
  getCurrentTime = () => clock;
  getDuration = () => 71.25;
  getAvailablePlaybackRates = () => [0.5, 1];
  getPlaybackRate = () => 1;
  setPlaybackRate = (data: number) => events.onPlaybackRateChange({ data });
  seekTo = seek;
  playVideo = play;
  pauseVideo = pause;
  destroy = vi.fn();
}
beforeEach(() => {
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

const button = (id: string) => screen.getByTestId(`audio-player-${id}`);
const click = (id: string) => fireEvent.click(button(id));
async function open() {
  render(() => <YouTubePracticePlayer track={track} video={video} />);
  await waitFor(() =>
    expect(button("play-toggle").hasAttribute("disabled")).toBe(false)
  );
}
function mark(t: number, kind = "beat") {
  clock = t;
  click(`add-${kind}-button`);
}

it("locks saved marks until the video timeline has been restored", async () => {
  await open();
  mark(3);
  const id = snapshot().regions[0].id;
  cleanup();
  render(() => <YouTubePracticePlayer track={track} video={video} />);
  const disabled = () =>
    ["rename", "type", "remove"].map((action) =>
      button(`region-${action}-${id}`).hasAttribute("disabled")
    );
  expect(disabled()).toEqual([true, true, true]);
  await waitFor(() => expect(disabled()).toEqual([false, false, false]));
});

it("returns focus to the invoking mark or a surviving action after deletion", async () => {
  await open();
  mark(3);
  const remove = button(`region-remove-${snapshot().regions[0].id}`);
  fireEvent.click(remove);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(document.activeElement).toBe(remove));
  fireEvent.click(remove);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(remove));
  fireEvent.click(remove);
  fireEvent.click(screen.getByRole("button", { name: "Delete annotation" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(button("add-region-button"))
  );
});

it("keeps the same fractional section through rename, retyping, zoom, resize and reopening", async () => {
  let width = 980;
  const draw = vi.fn();
  const resize = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly notify: () => void;
      constructor(notify: () => void) {
        this.notify = notify;
      }
      observe() {
        resize.add(this.notify);
      }
      disconnect() {
        resize.delete(this.notify);
      }
      unobserve() {
        this.disconnect();
      }
    }
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    () => width
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement) {
      return {
        canvas: this,
        drawImage: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        fillRect: vi.fn(),
        fillText: draw,
      } as unknown as CanvasRenderingContext2D;
    }
  );
  await open();
  mark(12.345);
  const id = snapshot().regions[0].id;
  fireEvent.change(button(`region-type-${id}`), {
    target: { value: "section" },
  });
  vi.spyOn(globalThis, "prompt").mockReturnValue("B part");
  click(`region-rename-${id}`);
  fireEvent.change(button("zoom-input"), { target: { value: "200" } });
  fireEvent.click(screen.getByText("Enlarge Video"));
  expect(screen.getByText("Compact Video")).toBeTruthy();
  draw.mockClear();
  width = 320;
  for (const notify of resize) notify();
  await waitFor(() => expect(draw).toHaveBeenCalled());
  expect(snapshot().settings.zoomPercent).toBe(200);
  expect(snapshot().regions[0]).toMatchObject({
    kind: "section",
    label: "B part",
    start: 12.345,
  });
  cleanup();
  await open();
  fireEvent.click(screen.getByRole("button", { name: /^B part/ }));
  expect(seek).toHaveBeenLastCalledWith(12.345, true);
});

it("builds a single-pass passage from selected marks and stops at its exact end", async () => {
  await open();
  mark(5.125, "measure");
  mark(9.875, "section");
  fireEvent.click(screen.getByRole("button", { name: /^Measure 1/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Section 1/ }), {
    shiftKey: true,
  });
  click("add-region-button");
  expect(snapshot().regions.find((r) => r.kind === "loop")).toMatchObject({
    start: 5.125,
    end: 9.875,
  });
  fireEvent.click(screen.getByRole("button", { name: /^Loop 1/ }));
  click("play-toggle");
  clock = 10;
  await waitFor(() => expect(snapshot().positions.playhead).toBe(9.875));
  expect(snapshot().positions.chosenStart).toBe(5.125);
  expect(pause).toHaveBeenCalled();
});

it("keeps Pause and Resume independent of Stop and Restart", async () => {
  await open();
  mark(3.75);
  fireEvent.click(screen.getByRole("button", { name: /^Beat 1/ }));
  click("play-toggle");
  clock = 12.625;
  click("play-toggle");
  expect(snapshot().positions).toEqual({ chosenStart: 3.75, playhead: 12.625 });
  cleanup();
  clock = 0;
  await open();
  expect(button("play-toggle").textContent).toContain("Resume");
  click("play-toggle");
  expect(clock).toBe(12.625);
  click("stop-button");
  expect(clock).toBe(3.75);
  expect(play).toHaveBeenCalledTimes(2);
  click("restart-button");
  expect(play).toHaveBeenCalledTimes(3);
});

it("does not chase a stale iframe clock with repeated seeks at a loop boundary", async () => {
  await open();
  mark(4);
  click("add-region-button");
  fireEvent.click(button("loop-toggle"));
  click("play-toggle");
  seek.mockClear();
  seek.mockImplementationOnce(() => {});
  clock = 8.2;
  await waitFor(() => expect(seek).toHaveBeenCalledWith(4, true));
  fireEvent.keyDown(window, { key: "s" });
  expect(snapshot().regions.find((r) => r.kind === "section")?.start).toBe(4);
  expect(seek).toHaveBeenCalledTimes(1);
});

it("preserves the prototype's browser marks and supports multi-delete", async () => {
  localStorage.setItem(
    key,
    JSON.stringify([
      { id: "first", kind: "section", label: "First", start: 3.123 },
      { id: "last", kind: "beat", label: "Last", start: 8 },
    ])
  );
  await open();
  fireEvent.click(screen.getByRole("button", { name: /^First/ }));
  fireEvent.click(screen.getByRole("button", { name: /^Last/ }), {
    shiftKey: true,
  });
  click("remove-region-button");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(snapshot().regions).toHaveLength(2);
  click("remove-region-button");
  fireEvent.click(screen.getByRole("button", { name: "Delete annotations" }));
  expect(snapshot().regions).toEqual([]);
});

it("retries a denied embed with fresh controls", async () => {
  await open();
  events.onError({ data: 150 });
  expect(button("play-toggle").hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() =>
    expect(button("play-toggle").hasAttribute("disabled")).toBe(false)
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps a paused cue exact when the iframe previews an earlier frame", async () => {
  await open();
  mark(6.375);
  seek.mockImplementationOnce(() => {
    clock = 6;
  });
  fireEvent.click(screen.getByRole("button", { name: /^Beat 1/ }));
  fireEvent.keyDown(window, { key: "m" });
  expect(snapshot().regions.find((r) => r.kind === "measure")?.start).toBe(
    6.375
  );
});

it("pauses on tab hide and checkpoints the native video clock", async () => {
  await open();
  clock = 15.25;
  events.onStateChange({ data: 1 });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  expect(pause).toHaveBeenCalledOnce();
  expect(snapshot().positions.playhead).toBe(15.25);
  expect(button("play-toggle").textContent).toContain("Resume");
});
