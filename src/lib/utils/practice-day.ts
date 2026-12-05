import { Temporal } from "@js-temporal/polyfill";

export const deviceTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone;

export function dayLabel(instant: Date, zone = deviceTimeZone()) {
  return Temporal.Instant.fromEpochMilliseconds(instant.getTime())
    .toZonedDateTimeISO(zone)
    .toPlainDate()
    .toString();
}

export function storedDayLabel(text: string | null) {
  const label = text?.match(
    /^(\d{4}-\d\d-\d\d)(?:[ T]00:00:00(?:\.0+)?)?$/
  )?.[1];
  if (!label) return null;
  try {
    return Temporal.PlainDate.from(label).toString();
  } catch {
    return null;
  }
}

export function calendarBoundary(label: string, zone: string, days = 0) {
  return Temporal.PlainDate.from(label).add({ days }).toZonedDateTime(zone);
}

export interface QueueWindow {
  queueDate: string;
  windowStartUtc: string;
  windowEndUtc: string;
  queueTimeZone: string | null;
  tzOffsetMinutesSnapshot: number | null;
  createdAt: string;
}

export function createQueueWindow(
  label: string,
  zone: string,
  now: Date
): QueueWindow {
  const start = calendarBoundary(label, zone);
  if (start.toPlainDate().toString() !== label)
    throw new Error(`No such practice day in ${zone}: ${label}`);
  return {
    queueDate: label,
    queueTimeZone: zone,
    windowStartUtc: start
      .toInstant()
      .toString({ smallestUnit: "second" })
      .slice(0, 19),
    windowEndUtc: calendarBoundary(label, zone, 1)
      .toInstant()
      .toString({ smallestUnit: "second" })
      .slice(0, 19),
    createdAt: now.toISOString(),
    tzOffsetMinutesSnapshot: start.offsetNanoseconds / 60_000_000_000,
  };
}
