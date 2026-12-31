/** Exercise YouTube drops through the sidebar, including draft races and saving. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReferencesPanel } from "@/components/references/ReferencesPanel";
import { createReference } from "@/lib/db/queries/references";

vi.mock("@/lib/db/queries/references", async (original) => ({
  ...(await original<typeof import("@/lib/db/queries/references")>()),
  createReference: vi.fn(),
}));
vi.mock("@/lib/db/client-sqlite", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    user: () => ({ id: "me" }),
    localDb: () => null,
    remoteSyncDownCompletionVersion: () => 0,
  }),
}));
vi.mock("@/lib/context/CurrentTuneContext", () => ({
  useCurrentTune: () => ({ currentTuneId: () => "jig" }),
}));
vi.mock("@/components/references/ReferenceContext", () => ({
  useReferences: () => ({
    favoriteFor: () => undefined,
    refreshFavorites: vi.fn(),
  }),
}));
vi.mock("@/contexts/UserSettingsDialogContext", () => ({
  useUserSettingsDialog: () => ({}),
}));
vi.mock("@/lib/context/UIPreferencesContext", () => ({
  useUIPreferences: () => ({ sidebarFontSize: () => "medium" }),
  getSidebarFontClasses: () => ({}),
}));
vi.mock("@/lib/byos/draft-store", () => ({
  listAudioDrafts: async () => [],
  registerReferenceDraftCapture: () => () => {},
}));

const fetchTitle = vi.fn<typeof fetch>();
const url = "https://www.youtube.com/watch?v=123456789ab&t=32&list=private";
const save = () =>
  screen.getByTestId<HTMLButtonElement>("reference-submit-button");
function drop(html = "", link = url) {
  render(() => <ReferencesPanel />);
  fireEvent.drop(screen.getByTestId("references-panel"), {
    dataTransfer: {
      types: ["text/uri-list", "text/html"],
      getData: (type: string) => (type === "text/html" ? html : link),
    },
  });
  return screen.getByTestId<HTMLInputElement>("reference-title-input");
}
beforeEach(() => vi.stubGlobal("fetch", fetchTitle));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("takes plain text from the matching link without a network request", async () => {
  const title = drop(
    '<a href="https://youtu.be/abcdefghijk">Other</a><a href="/watch?v=123456789ab"><b>Matt &amp; Shannon</b></a>'
  );
  await waitFor(() => expect(title.value).toBe("Matt & Shannon"));
  expect(fetchTitle).not.toHaveBeenCalled();
});

it("looks up only the video ID and saves the real title with the original URL", async () => {
  fetchTitle.mockImplementation(async () =>
    Response.json({ title: "The Hag’s Purse" })
  );
  const title = drop();
  expect(save().disabled).toBe(true);
  await waitFor(() => expect(title.value).toBe("The Hag’s Purse"));
  expect(fetchTitle).toHaveBeenCalledOnce();
  const endpoint = new URL(String(fetchTitle.mock.calls[0][0]));
  expect(endpoint.searchParams.get("url")).toBe(
    "https://www.youtube.com/watch?v=123456789ab"
  );
  fireEvent.click(save());
  await waitFor(() =>
    expect(createReference).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        url,
        title: "The Hag’s Purse",
        refType: "video",
      }),
      "me"
    )
  );
});

it("never overwrites a title typed during lookup", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  fetchTitle.mockReturnValue(pending);
  const title = drop();
  fireEvent.input(title, { target: { value: "My title" } });
  expect(save().disabled).toBe(false);
  expect(fetchTitle.mock.calls[0][1]?.signal?.aborted).toBe(true);
  finish(Response.json({ title: "Too late" }));
  await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
  expect(title.value).toBe("My title");
});

it("releases Save when the metadata request stalls", () => {
  vi.useFakeTimers();
  fetchTitle.mockReturnValue(new Promise<Response>(() => {}));
  const title = drop();
  vi.advanceTimersByTime(3000);
  expect(title.value).toBe("YouTube Video (123456789ab)");
  expect(fetchTitle.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(save().disabled).toBe(false);
});

it("cancels a stale request when the URL changes", async () => {
  let finishOld!: (response: Response) => void;
  const oldRequest = new Promise<Response>((resolve) => {
    finishOld = resolve;
  });
  fetchTitle
    .mockReturnValueOnce(oldRequest)
    .mockResolvedValueOnce(Response.json({ title: "New video" }));
  const title = drop();
  fireEvent.input(screen.getByTestId("reference-url-input"), {
    target: { value: "https://youtu.be/abcdefghijk" },
  });
  expect(fetchTitle.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(title.value).toBe("New video"));
  expect(fetchTitle).toHaveBeenCalledTimes(2);
  finishOld(Response.json({ title: "Old video" }));
  // Let the stale response finish parsing and run its title callback.
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(title.value).toBe("New video");
});

it("allows saving a Short offline", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(drop("", "https://www.youtube.com/shorts/123456789ab").value).toBe(
    "YouTube Video (123456789ab)"
  );
  expect(fetchTitle).not.toHaveBeenCalled();
  expect(save().disabled).toBe(false);
});
it("keeps unavailable videos editable", async () => {
  fetchTitle.mockRejectedValue(new Error("unavailable"));
  const title = drop();
  await waitFor(() => expect(title.value).toBe("YouTube Video (123456789ab)"));
  expect(save().disabled).toBe(false);
});
it("leaves ordinary link drops alone", () => {
  expect(drop("", "https://example.org/").value).toBe("");
  expect(fetchTitle).not.toHaveBeenCalled();
});
