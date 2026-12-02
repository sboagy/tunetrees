import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ByosPlaybackError } from "@/components/references/ByosPlaybackError";

afterEach(cleanup);

describe("BYOS playback error recovery", () => {
  it("does not suggest reconnecting after a temporary failure", () => {
    render(() => (
      <ByosPlaybackError
        message="This audio is unavailable on this device."
        reconnecting={false}
        onReconnect={vi.fn()}
      />
    ));
    expect(
      screen.getByText("This audio is unavailable on this device.")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Reconnect storage" })
    ).toBeNull();
  });

  it("offers reconnect only when authorization is required", () => {
    const reconnect = vi.fn();
    render(() => (
      <ByosPlaybackError
        message="Google Drive needs to be connected again on this device."
        providerId="google-drive"
        reconnecting={false}
        onReconnect={reconnect}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Reconnect storage" }));
    expect(reconnect).toHaveBeenCalledWith("google-drive");
  });
});
