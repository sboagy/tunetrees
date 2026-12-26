/** Diagnose failed managed media without displaying a token or probing arbitrary URLs. */
const worker = import.meta.env.VITE_WORKER_URL || "http://localhost:8787";

export function isManagedMedia(url: string) {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === new URL(worker).origin &&
      parsed.pathname === "/api/media/view" &&
      !!parsed.searchParams.get("key")
    );
  } catch {
    return false;
  }
}

export async function mediaLoadError(
  url: string,
  kind: "recording" | "attachment"
) {
  const generic = `Couldn’t load this ${kind}. Try again.`;
  if (!navigator.onLine)
    return `This ${kind} isn’t available offline. Reconnect and try again.`;
  if (!isManagedMedia(url)) return generic;
  try {
    // Native image and audio error events omit the HTTP status.
    const response = await fetch(url, {
      method: "HEAD",
      redirect: "error",
      cache: "no-store",
    });
    if (response.status === 401) return `Sign in again to access this ${kind}.`;
    if (response.status === 403)
      return `You don’t have access to this ${kind}.`;
    if (response.status === 404) {
      if (response.headers.get("X-TuneTrees-Media") === "staging") {
        return `This ${kind} isn’t available in staging. Staging can’t access production files. Try opening it in production.`;
      }
      return `This ${kind} couldn’t be found.`;
    }
  } catch {
    return generic;
  }
  return generic;
}
