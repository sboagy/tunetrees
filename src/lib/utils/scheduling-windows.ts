import {
  calendarBoundary,
  createQueueWindow,
  dayLabel,
  type QueueWindow,
} from "./practice-day";
import { normalizePracticeTimestamp } from "./practice-history";
/**
 * Scheduling window helpers for practice queue generation and queries.
 *
 * These utilities are intentionally pure so both the query layer and the
 * queue service can share the same windowing logic without coupling.
 */

export interface SchedulingWindows {
  queueDate: string;
  queueTimeZone: string | null;
  startOfDayUtc: Date;
  endOfDayUtc: Date;
  windowFloorUtc: Date;
  startTs: string;
  endTs: string;
  windowFloorTs: string;
  tzOffsetMinutes: number | null;
  overdueFloor: (days: number) => string;
}

export function schedulingFloor(
  window: Pick<QueueWindow, "queueDate" | "queueTimeZone" | "windowStartUtc">,
  days: number
) {
  return window.queueTimeZone
    ? new Date(
        calendarBoundary(window.queueDate, window.queueTimeZone, -days)
          .epochMilliseconds
      )
    : new Date(
        Date.parse(normalizePracticeTimestamp(window.windowStartUtc)) -
          days * 86400000
      );
}

export function schedulingWindows(
  window: QueueWindow,
  days = 0
): SchedulingWindows {
  const floor = schedulingFloor(window, days);
  // Goals commonly share a lookback. Convert each civil boundary once per allocation.
  const floors = new Map([
    [days, normalizePracticeTimestamp(floor.toISOString())],
  ]);
  function overdueFloor(days: number) {
    const existing = floors.get(days);
    if (existing) return existing;
    const value = normalizePracticeTimestamp(
      schedulingFloor(window, days).toISOString()
    );
    floors.set(days, value);
    return value;
  }
  return {
    overdueFloor,
    queueDate: window.queueDate,
    queueTimeZone: window.queueTimeZone,
    startOfDayUtc: new Date(normalizePracticeTimestamp(window.windowStartUtc)),
    endOfDayUtc: new Date(normalizePracticeTimestamp(window.windowEndUtc)),
    windowFloorUtc: floor,
    startTs: window.windowStartUtc,
    endTs: window.windowEndUtc,
    windowFloorTs: floor.toISOString().slice(0, 19),
    tzOffsetMinutes: window.tzOffsetMinutesSnapshot,
  };
}

export function computeSchedulingWindows(
  date: Date,
  days: number,
  zone: string
) {
  return schedulingWindows(
    createQueueWindow(dayLabel(date, zone), zone, date),
    days
  );
}

export function classifyQueueBucket(
  coalescedRaw: string | null | undefined,
  windows: SchedulingWindows
): number {
  if (!coalescedRaw) {
    return 1;
  }

  const raw = coalescedRaw.trim();
  const norm = raw.replace("T", " ");
  const norm19 = norm.length >= 19 ? norm.substring(0, 19) : norm;

  let dt: Date | null = null;

  try {
    const matchResult =
      /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(norm19);
    if (matchResult) {
      const [, year, month, day, hour, minute, second] = matchResult;
      dt = new Date(
        Date.UTC(
          Number.parseInt(year, 10),
          Number.parseInt(month, 10) - 1,
          Number.parseInt(day, 10),
          Number.parseInt(hour, 10),
          Number.parseInt(minute, 10),
          Number.parseInt(second, 10)
        )
      );
    }
  } catch {
    dt = null;
  }

  if (!dt) {
    try {
      dt = new Date(raw);
      if (Number.isNaN(dt.getTime())) {
        dt = null;
      }
    } catch {
      dt = null;
    }
  }

  if (!dt || Number.isNaN(dt.getTime())) {
    return 1;
  }

  const dtUtc = new Date(dt.toISOString());

  if (dtUtc >= windows.startOfDayUtc && dtUtc < windows.endOfDayUtc) {
    return 1;
  }

  if (dtUtc >= windows.windowFloorUtc && dtUtc < windows.startOfDayUtc) {
    return 2;
  }

  return 4;
}
