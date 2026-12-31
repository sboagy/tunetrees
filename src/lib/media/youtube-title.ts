/** Prefer a matching link's text on drop. URL-only drags can use public oEmbed metadata. */
import type { DefaultTreeAdapterTypes as Tree } from "parse5";
import { youtubeReference } from "./youtube-reference";

// Traverse data only. Dropped markup must never become browser DOM, even
// temporarily. Bound the work and fall back to metadata for oversized drags.
function* descendants(root: Tree.ParentNode) {
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if ("tagName" in node) {
      if (["script", "style", "template", "noscript"].includes(node.tagName))
        continue;
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push(node.childNodes[i]);
    }
    yield node;
  }
}

function attr(node: Tree.Element, name: string) {
  return node.attrs.find((a) => a.name === name)?.value;
}

function linkTitle(anchor: Tree.Element) {
  const text: string[] = [];
  let alt: string | undefined;
  for (const node of descendants(anchor)) {
    if ("value" in node) text.push(node.value);
    if ("tagName" in node && node.tagName === "img") alt ??= attr(node, "alt");
  }
  for (const candidate of [attr(anchor, "title"), text.join(""), alt]) {
    const title = candidate?.replace(/\s+/g, " ").trim();
    if (title && !/^https?:\/\//i.test(title) && !/^\d+(:\d+)+$/.test(title))
      return title;
  }
}

export function droppedYouTubeTitle(
  url: string,
  transfer: Pick<DataTransfer, "getData">
) {
  const video = youtubeReference(url);
  if (!video) return;
  const html = transfer.getData("text/html");
  if (!html || html.length > 131072) return;
  return import("parse5")
    .then(({ parseFragment }) => {
      for (const node of descendants(parseFragment(html))) {
        if (!("tagName" in node) || node.tagName !== "a") continue;
        const href = attr(node, "href") ?? "";
        const link = href.startsWith("/")
          ? `https://www.youtube.com${href}`
          : href;
        if (youtubeReference(link)?.id !== video.id) continue;
        const title = linkTitle(node);
        if (title) return title;
      }
    })
    .catch(() => undefined);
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
