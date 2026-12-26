/** Verify staging-specific recovery copy, private URL handling and note rendering. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import {
  attachMediaAuthTokenToUrl,
  buildMediaViewUrl,
} from "@/components/notes/media-auth";
import { NoteMediaFeedback } from "@/components/notes/NoteMediaFeedback";
import { mediaLoadError } from "@/lib/media/media-load-error";

const url = `${buildMediaViewUrl("users/owner/audio/track.mp3")}&token=runtime`;
const fetchMock = vi.fn<typeof fetch>();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

it.each([
  [404, "staging", "Staging can’t access production files"],
  [404, "", "couldn’t be found"],
  [403, "", "don’t have access"],
  [401, "", "Sign in again"],
  [500, "", "Try again"],
] as const)(
  "explains a managed %i failure (%s)",
  async (status, environment, expected) => {
    vi.stubGlobal(
      "fetch",
      fetchMock.mockResolvedValue(
        new Response(null, {
          status,
          headers: { "X-TuneTrees-Media": environment },
        })
      )
    );
    const message = await mediaLoadError(url, "recording");
    expect(fetchMock).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: "HEAD", redirect: "error" })
    );
    expect(message).toContain(expected);
    expect(message).not.toContain("runtime");
  }
);

it("never probes an external URL even with a managed-looking path", async () => {
  vi.stubGlobal("fetch", fetchMock);
  expect(
    await mediaLoadError(
      "https://outside.invalid/api/media/view?key=other",
      "recording"
    )
  ).toContain("Try again");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("shows managed image failures outside the note and retries without rewriting the locator", async () => {
  vi.stubGlobal(
    "fetch",
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 404,
        headers: { "X-TuneTrees-Media": "staging" },
      })
    )
  );
  render(() => (
    <NoteMediaFeedback>
      <div data-testid="note">
        <img src={url} alt="Sheet" />
      </div>
    </NoteMediaFeedback>
  ));
  const image = screen.getByAltText("Sheet");
  const note = screen.getByTestId("note");
  const html = note.innerHTML;
  fireEvent.error(image);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "attachment isn’t available in staging"
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "attachment isn’t available"
  );
  expect(
    screen.getByRole("button", { name: "Retrying…" }).hasAttribute("disabled")
  ).toBe(true);
  fireEvent.load(image);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(note.innerHTML).toBe(html);
});

it("routes legacy URLs through this Worker even before a session is available", () => {
  const previous =
    "https://production.invalid/api/media/view?key=old&token=expired";
  expect(attachMediaAuthTokenToUrl(previous, undefined)).toBe(
    buildMediaViewUrl("old")
  );
});

it("explains offline playback without a network request", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  vi.stubGlobal("fetch", fetchMock);
  expect(await mediaLoadError(url, "recording")).toContain("offline");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps other failed attachments actionable as images retry, change or leave the note", async () => {
  vi.stubGlobal(
    "fetch",
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 404 })
    )
  );
  render(() => (
    <NoteMediaFeedback>
      <img src={url} alt="First" />
      <img src={url} alt="Second" />
      <img src={url} alt="Third" />
    </NoteMediaFeedback>
  ));
  const [first, second, third] = screen.getAllByRole("img");
  fireEvent.error(first);
  fireEvent.error(second);
  fireEvent.error(third);
  await vi.waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(3));
  fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[1]);
  fireEvent.error(second);
  await vi.waitFor(() =>
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(3)
  );
  second.setAttribute("src", "/replacement.png");
  third.remove();
  await vi.waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
  expect(screen.getByRole("alert").textContent).toContain("First");
  expect(
    screen.getByRole("button", { name: "Retry" }).hasAttribute("disabled")
  ).toBe(false);
});
