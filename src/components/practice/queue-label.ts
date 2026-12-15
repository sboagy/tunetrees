import {
  type ActiveQueueWindowSummary,
  sameQueueDestination,
} from "../../lib/services/practice-queue";
import { normalizePracticeTimestamp } from "../../lib/utils/practice-history";

export function creationTime(window: ActiveQueueWindowSummary) {
  return new Date(normalizePracticeTimestamp(window.createdAt)).toLocaleString(
    undefined,
    {
      timeZone: window.queueTimeZone ?? "UTC",
      timeZoneName: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }
  );
}

export function ambiguousCreation(
  window: ActiveQueueWindowSummary,
  windows: readonly ActiveQueueWindowSummary[]
) {
  return windows.some(
    (other) =>
      other.queueDate === window.queueDate &&
      !sameQueueDestination(window, other) &&
      window.queueTimeZone === other.queueTimeZone &&
      creationTime(window) === creationTime(other)
  );
}

export function queueLabel(
  window: ActiveQueueWindowSummary | null | undefined,
  windows: readonly ActiveQueueWindowSummary[]
) {
  if (!window) return "Select Practice Queue";
  const date = new Date(`${window.queueDate}T12:00:00`).toLocaleDateString(
    undefined,
    { weekday: "short", month: "short", day: "numeric" }
  );
  const siblings = windows.filter(
    (other) =>
      other.queueDate === window.queueDate &&
      !sameQueueDestination(window, other)
  );
  const label = `Practice Queue · ${date}`;
  if (!siblings.length) return label;
  const zone = window.queueTimeZone ?? "timezone unknown";
  if (!siblings.some((other) => other.queueTimeZone === window.queueTimeZone))
    return `${label} · ${zone}`;
  const detail = ambiguousCreation(window, siblings)
    ? normalizePracticeTimestamp(window.windowStartUtc)
    : creationTime(window);
  return `${label} · ${detail} · ${zone}`;
}
