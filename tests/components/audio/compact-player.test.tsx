/** Compact practice controls preserve the editing session. */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { PlayerHelp } from "@/components/audio/PlayerHelp";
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
  referenceId: "compact",
  listenerId: "me",
  referenceTitle: "Jig",
  url: "https://youtu.be/123456789ab",
  video,
};
const key = 'tt:youtube:["me","compact","123456789ab"]';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
});

it("keeps playing in mini mode and preserves the iframe and marks on resume", async () => {
  const pause = vi.fn();
  const destroy = vi.fn();
  class Player {
    private readonly options: Options;
    constructor(_host: HTMLElement, options: Options) {
      this.options = options;
      queueMicrotask(options.events.onReady);
    }
    getCurrentTime = () => 3;
    getDuration = () => 86;
    getAvailablePlaybackRates = () => [1];
    getPlaybackRate = () => 1;
    seekTo = vi.fn();
    pauseVideo = pause;
    playVideo = () => this.options.events.onStateChange({ data: 1 });
    destroy = destroy;
  }
  vi.stubGlobal("YT", { Player });
  render(() => <YouTubePracticePlayer track={track} video={video} />);
  const toggle = screen.getByText("Mini Player");
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  const host = document.getElementById("youtube-video");
  const play = screen.getByTestId("audio-player-play-toggle");
  fireEvent.click(play);
  pause.mockClear();
  fireEvent.click(toggle);
  expect(pause).not.toHaveBeenCalled();
  expect(host?.hidden).toBe(false);
  expect(play.textContent).toContain("Pause");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Add Section Mark" }));
  fireEvent.click(play);
  expect(pause).toHaveBeenCalledOnce();
  fireEvent.click(play);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(play.textContent).toContain("Pause");
  fireEvent.click(screen.getByText("Restore Video"));
  expect(document.getElementById("youtube-video")).toBe(host);
  expect(pause).toHaveBeenCalledOnce();
  expect(screen.getByText("Section 1")).toBeTruthy();
  expect(destroy).not.toHaveBeenCalled();
});

it("isolates Help shortcuts and returns focus on dismissal", () => {
  const outer = vi.fn();
  render(() => (
    <div on:keydown={outer}>
      <PlayerHelp video={false} />
    </div>
  ));
  const trigger = screen.getByRole("button", {
    name: "Help with marks and loops",
  });
  const dialog = document.querySelector("dialog");
  if (!dialog) throw Error("Missing help");
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  };
  fireEvent.click(trigger);
  expect(dialog.open).toBe(true);
  fireEvent.keyDown(dialog, { key: "b" });
  expect(outer).not.toHaveBeenCalled();
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
});
