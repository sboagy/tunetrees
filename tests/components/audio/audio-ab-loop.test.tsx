/** Exercise A–B capture with the regular audio transport and real WaveSurfer regions. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import WaveSurfer from "wavesurfer.js";
import WaveformAudioPlayer from "@/components/audio/WaveformAudioPlayer";

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ localDb: () => null, session: () => null }),
}));
vi.mock("@/lib/media/media-vault", () => ({
  getMediaVaultBlob: async () => null,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openAudio() {
  const create = WaveSurfer.create.bind(WaveSurfer);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const factory = vi
    .spyOn(WaveSurfer, "create")
    .mockImplementation((options) => {
      // Supply decoded peaks instead of loading a network recording in jsdom.
      const wave = create({
        ...options,
        media: new Audio(),
        peaks: [[0, 0]],
        duration: 60,
      });
      vi.spyOn(wave, "play").mockResolvedValue(undefined);
      return wave;
    });
  render(() => (
    <WaveformAudioPlayer
      track={{
        referenceId: "audio",
        referenceTitle: "Jig",
        url: "https://example.org/jig.mp3",
      }}
    />
  ));
  await waitFor(() =>
    expect(screen.getByText("Set A").hasAttribute("disabled")).toBe(false)
  );
  fireEvent.click(screen.getByTestId("audio-player-play-toggle"));
  return factory.mock.results[0].value as WaveSurfer;
}

it("captures fractional bounds, cues the new region and releases repeat without deleting it", async () => {
  const wave = await openAudio();
  wave.setTime(3.125);
  fireEvent.click(screen.getByText("Set A"));
  const finish = screen.getByText("Set B and Loop");
  wave.setTime(3.5);
  expect(finish.hasAttribute("disabled")).toBe(true);
  wave.setTime(8.875);
  fireEvent.click(finish);
  expect(wave.play).toHaveBeenLastCalledWith(3.125, 8.875);
  const toggle = screen.getByRole("switch", { name: "Loop: Loop 1" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByText("Stop Looping"));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText("Loop 1")).toBeTruthy();
});

it("cancels A without creating a loop", async () => {
  const wave = await openAudio();
  fireEvent.click(screen.getByText("Set A"));
  wave.setTime(1);
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.getByText("Set B and Loop").hasAttribute("disabled")).toBe(
    true
  );
  expect(screen.queryByText("Loop 1")).toBeNull();
});
