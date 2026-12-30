/** Prefer a matching link's text on drop. URL-only drags can use public oEmbed metadata. */
import { youtubeReference } from "./youtube-reference";

export function droppedYouTubeTitle(
  url: string,
  transfer: Pick<DataTransfer, "getData">
) {
  const video = youtubeReference(url);
  if (!video) return;
  const html = transfer.getData("text/html");
  if (!html) return;
  // Template contents stay inert. Only take plain text for the same video.
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const anchor of template.content.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    const link = href.startsWith("/") ? `https://www.youtube.com${href}` : href;
    if (youtubeReference(link)?.id !== video.id) continue;
    for (const candidate of [
      anchor.getAttribute("title"),
      anchor.textContent,
      anchor.querySelector("img")?.alt,
    ]) {
      const title = candidate?.replace(/\s+/g, " ").trim();
      if (title && !/^https?:\/\//i.test(title) && !/^\d+(:\d+)+$/.test(title))
        return title;
    }
  }
}

export async function lookupYouTubeTitle(id: string, signal: AbortSignal) {
  const endpoint = new URL("https://www.youtube.com/oembed");
  endpoint.searchParams.set("url", `https://www.youtube.com/watch?v=${id}`);
  endpoint.searchParams.set("format", "json");
  try {
    const response = await fetch(endpoint, {
      signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return;
    const data: unknown = await response.json();
    if (
      data &&
      typeof data === "object" &&
      "title" in data &&
      typeof data.title === "string"
    )
      return data.title.trim();
  } catch {
    // Metadata is optional. Offline, private and unavailable videos remain saveable.
    return;
  }
}
