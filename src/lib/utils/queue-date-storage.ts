/** Store exact queue selections and device-only empty windows per musician and repertoire. */
import { type QueueWindow, storedDayLabel } from "./practice-day";
import { normalizePracticeTimestamp as utc } from "./practice-history";

// A preference failure must never replay a queue mutation that already reached SQLite.
const pendingPreferences = new Map<string, string>();

export function writePreference(key: string, value: string) {
  try {
    globalThis.localStorage.setItem(key, value);
    pendingPreferences.delete(key);
  } catch {
    if (!pendingPreferences.has(key))
      console.warn(
        "Queue preference is available for this session. Saving it will be retried when it is next read."
      );
    pendingPreferences.set(key, value);
  }
}
function readPreference(key: string) {
  const pending = pendingPreferences.get(key);
  if (pending !== undefined) {
    writePreference(key, pending);
    return pending;
  }
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
export function readJson(key: string): unknown {
  try {
    return JSON.parse(readPreference(key) ?? "null");
  } catch {
    return null;
  }
}
export const queueSelectionKey = (owner: string, repertoire: string) =>
  `TT_QUEUE_SELECTION:${owner}:${repertoire}`;

export function readSelection(owner: string, repertoire: string) {
  const value = readJson(queueSelectionKey(owner, repertoire));
  if (
    value &&
    typeof value === "object" &&
    "start" in value &&
    typeof value.start === "string"
  )
    return {
      start: value.start,
      manual: "manual" in value && value.manual === true,
    };
  return null;
}
export function saveSelection(
  owner: string,
  repertoire: string,
  window: QueueWindow,
  manual: boolean
) {
  writePreference(
    queueSelectionKey(owner, repertoire),
    JSON.stringify({ start: utc(window.windowStartUtc), manual })
  );
}
export function validWindow(value: unknown): value is QueueWindow {
  if (
    !value ||
    typeof value !== "object" ||
    !("queueDate" in value) ||
    typeof value.queueDate !== "string" ||
    !storedDayLabel(value.queueDate)
  )
    return false;
  if (
    !("queueTimeZone" in value) ||
    !(
      value.queueTimeZone === null || typeof value.queueTimeZone === "string"
    ) ||
    !("tzOffsetMinutesSnapshot" in value) ||
    !(
      value.tzOffsetMinutesSnapshot === null ||
      typeof value.tzOffsetMinutesSnapshot === "number"
    )
  )
    return false;
  try {
    return (
      "windowStartUtc" in value &&
      typeof value.windowStartUtc === "string" &&
      "windowEndUtc" in value &&
      typeof value.windowEndUtc === "string" &&
      utc(value.windowStartUtc) < utc(value.windowEndUtc) &&
      "createdAt" in value &&
      typeof value.createdAt === "string" &&
      !!utc(value.createdAt)
    );
  } catch {
    return false;
  }
}
export function readEmptyWindows(
  owner: string,
  repertoire: string
): QueueWindow[] {
  const list = readJson(`TT_EMPTY_WINDOWS:${owner}:${repertoire}`);
  if (Array.isArray(list)) return list.filter(validWindow);
  // Old clients persisted local noon as an instant and generated its UTC-midnight window.
  const legacy = readPreference(`TT_EMPTY_QUEUE_WINDOW:${owner}:${repertoire}`);
  if (!legacy || !Number.isFinite(Date.parse(legacy))) return [];
  const label = new Date(legacy).toISOString().slice(0, 10);
  const start = `${label}T00:00:00Z`;
  return [
    {
      queueDate: label,
      queueTimeZone: null,
      windowStartUtc: start,
      windowEndUtc: new Date(Date.parse(start) + 86400000).toISOString(),
      tzOffsetMinutesSnapshot: null,
      createdAt: legacy,
    },
  ];
}
export function recordQueueResult(
  owner: string,
  repertoire: string,
  window: QueueWindow,
  empty: boolean
) {
  const rest = readEmptyWindows(owner, repertoire).filter(
    (w) => utc(w.windowStartUtc) !== utc(window.windowStartUtc)
  );
  if (empty) rest.push(window);
  writePreference(
    `TT_EMPTY_WINDOWS:${owner}:${repertoire}`,
    JSON.stringify(rest)
  );
}

/** An empty queue's marker is its only copy. A session-only preference write
 * would incorrectly report success and bring the queue back on reload. */
export function forgetQueue(owner: string, repertoire: string, start: string) {
  const selection = readSelection(owner, repertoire);
  const markers = readEmptyWindows(owner, repertoire);
  const remaining = markers.filter((w) => utc(w.windowStartUtc) !== utc(start));
  try {
    if (remaining.length !== markers.length) {
      // Keep [] to suppress the legacy single-window fallback.
      const key = `TT_EMPTY_WINDOWS:${owner}:${repertoire}`;
      globalThis.localStorage.setItem(key, JSON.stringify(remaining));
      pendingPreferences.delete(key);
    }
    // Keep the user's selection intact if the marker write above fails.
    if (selection?.start === utc(start)) {
      const key = queueSelectionKey(owner, repertoire);
      globalThis.localStorage.removeItem(key);
      pendingPreferences.delete(key);
    }
  } catch (cause) {
    throw new Error(
      "Could not remove the saved queue from this device. Check browser storage and try again.",
      { cause }
    );
  }
}
