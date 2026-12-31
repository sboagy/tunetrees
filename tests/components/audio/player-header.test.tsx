/** Exercise the header through the real overlay, independent of media loading. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { AudioPlayerOverlay } from "@/components/audio/AudioPlayerOverlay";

const state = vi.hoisted(() => ({
  video: false,
  prepareTrackChange: vi.fn(async () => {}),
  closeTrack: vi.fn(),
}));
vi.mock("@/components/audio/AudioPlayerContext", () => ({
  useAudioPlayer: () => {
    const track = {
      referenceTitle: "Jig",
      video: state.video ? { id: "123456789ab", start: 0 } : undefined,
    };
    return {
      currentTrack: () => track,
      prepareTrackChange: state.prepareTrackChange,
      closeTrack: state.closeTrack,
      sessionPositions: () => undefined,
    };
  },
}));
vi.mock("@/components/audio/WaveformAudioPlayer", () => ({
  default: () => null,
}));
vi.mock("@/components/audio/YouTubePracticePlayer", () => ({
  default: () => null,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it.each(["audio", "youtube"])(
  "opens Help beside Close in the %s header",
  async (player) => {
    state.video = player === "youtube";
    render(() => <AudioPlayerOverlay />);
    const overlay = screen.getByTestId(
      "audio-player-overlay"
    ) as HTMLDialogElement;
    for (const element of document.querySelectorAll("dialog")) {
      element.showModal = () => {
        element.open = true;
      };
      element.close = () => {
        element.open = false;
        element.dispatchEvent(new Event("close"));
      };
    }
    await waitFor(() => expect(overlay.open).toBe(true));
    const close = screen.getByTestId(`${player}-player-close-button`);
    const header = close.closest("header");
    if (!header) throw Error("Missing header");
    const help = within(header).getByRole("button", {
      name: "Help with marks and loops",
    });
    expect(help.querySelector("svg")).toBeTruthy();
    expect(
      help.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(help);
    const dialog = screen.getByRole("dialog", { name: "Marks and loops" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close player help" })
    );
    expect(overlay.open).toBe(true);
    expect(document.activeElement).toBe(help);
    expect(state.prepareTrackChange).not.toHaveBeenCalled();
    expect(state.closeTrack).not.toHaveBeenCalled();
    fireEvent.click(close);
    await waitFor(() => expect(state.closeTrack).toHaveBeenCalledOnce());
    expect(overlay.open).toBe(false);
  }
);
