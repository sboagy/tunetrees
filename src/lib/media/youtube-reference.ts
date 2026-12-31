/** Recognize individual videos without passing arbitrary URLs to the embed. */
export function youtubeReference(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password
  )
    return;
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname.replace(/\/$/, "");
  let id: string | null | undefined;
  if (host === "youtu.be") id = path.slice(1);
  else if (
    [
      "youtube.com",
      "m.youtube.com",
      "music.youtube.com",
      "youtube-nocookie.com",
    ].includes(host)
  ) {
    id =
      path === "/watch"
        ? url.searchParams.get("v")
        : /^\/(?:embed|shorts|live)\/(.+)$/.exec(path)?.[1];
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return;
  const time =
    url.searchParams.get("t") ??
    url.searchParams.get("start") ??
    url.hash.slice(1).replace(/^t=/, "");
  const parts = /^(?:(\d{1,4})h)?(?:(\d{1,6})m)?(?:(\d{1,8})s?)?$/.exec(time);
  const start =
    Number(parts?.[1] ?? 0) * 3600 +
    Number(parts?.[2] ?? 0) * 60 +
    Number(parts?.[3] ?? 0);
  return { id, start };
}
