/** A drag can contain arbitrary markup. No browser HTML sink is needed. */
import { afterEach, expect, it, vi } from "vitest";
import { droppedYouTubeTitle } from "@/lib/media/youtube-title";

const url = "https://youtu.be/123456789ab";
afterEach(() => vi.restoreAllMocks());

it("extracts matching text without assigning dropped markup to browser elements", async () => {
  const sink = vi.spyOn(Element.prototype, "innerHTML", "set");
  const html = `<a href="https://example.org/watch?v=123456789ab">Ignore</a>
 <a href="/watch?v=123456789ab"><script>ignored</script><style>ignored</style><b>Matt &amp; Shannon</b><img alt="thumbnail"></a>`;
  expect(await droppedYouTubeTitle(url, { getData: () => html })).toBe(
    "Matt & Shannon"
  );
  expect(sink).not.toHaveBeenCalled();
});

it("uses plain thumbnail alt text when a matching link contains only a duration", async () => {
  expect(
    await droppedYouTubeTitle(url, {
      getData: () => `<a href="${url}"><img alt="The Hag&#39;s Purse">1:11</a>`,
    })
  ).toBe("The Hag's Purse");
});
