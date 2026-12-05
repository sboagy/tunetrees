import { describe, expect, it } from "vitest";
import { summarizeWindows } from "@/lib/services/practice-queue";
import { createQueueWindow, dayLabel } from "@/lib/utils/practice-day";
import { schedulingFloor } from "@/lib/utils/scheduling-windows";

const now = new Date("2026-01-12T18:00:00Z");
describe("practice day boundaries", () => {
  it.each([
    ["America/New_York", "2026-03-08", "2026-03-08T05:00:00", 23, -300],
    ["America/New_York", "2026-11-01", "2026-11-01T04:00:00", 25, -240],
    ["Europe/Paris", "2026-01-13", "2026-01-12T23:00:00", 24, 60],
    ["Europe/Paris", "2026-07-13", "2026-07-12T22:00:00", 24, 120],
    ["Australia/Sydney", "2026-01-13", "2026-01-12T13:00:00", 24, 660],
    ["Australia/Sydney", "2026-07-13", "2026-07-12T14:00:00", 24, 600],
    ["Pacific/Pago_Pago", "2026-01-13", "2026-01-13T11:00:00", 24, -660],
    ["UTC", "2026-01-13", "2026-01-13T00:00:00", 24, 0],
    ["Asia/Kathmandu", "2026-01-12", "2026-01-11T18:15:00", 24, 345],
    ["Pacific/Kiritimati", "2026-01-12", "2026-01-11T10:00:00", 24, 840],
    ["America/Santiago", "2024-09-08", "2024-09-08T04:00:00", 23, -180],
    ["Asia/Beirut", "2024-03-31", "2024-03-30T22:00:00", 23, 180],
    ["America/Havana", "2024-03-10", "2024-03-10T05:00:00", 23, -240],
    ["America/Havana", "2024-11-03", "2024-11-03T04:00:00", 25, -240],
  ] as const)("%s on %s", (zone, date, start, hours, offset) => {
    const window = createQueueWindow(date, zone, now);
    expect(window.windowStartUtc).toBe(start);
    expect(window.tzOffsetMinutesSnapshot).toBe(offset);
    expect(
      Date.parse(`${window.windowEndUtc}Z`) - Date.parse(`${start}Z`)
    ).toBe(hours * 3600000);
  });
  it("rejects a skipped date and counts delinquency in civil days", () => {
    expect(() =>
      createQueueWindow("2011-12-30", "Pacific/Apia", now)
    ).toThrow();
    expect(
      schedulingFloor(
        createQueueWindow("2026-03-09", "America/New_York", now),
        1
      ).toISOString()
    ).toBe("2026-03-08T05:00:00.000Z");
  });
  it.each(["America/Santiago", "Asia/Beirut", "America/Havana"])(
    "starts at the first valid local hour in %s",
    (zone) => {
      const label =
        zone === "America/Santiago"
          ? "2024-09-08"
          : zone === "Asia/Beirut"
            ? "2024-03-31"
            : "2024-03-10";
      const start = createQueueWindow(label, zone, now).windowStartUtc;
      expect(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(new Date(`${start}Z`))
      ).toBe("01:00");
    }
  );
  it("orders same-date queues by creation then exact start, including newer legacy queues", () => {
    const row = (zone: string, generatedAt: string) => ({
      ...createQueueWindow("2026-01-13", zone, now),
      id: zone,
      generatedAt,
      active: 1,
      completedAt: null,
    });
    const earlier = "2026-01-13T07:00:00Z",
      later = "2026-01-13T08:00:00Z";
    const paris = row("Europe/Paris", later);
    const legacy = { ...row("UTC", earlier), queueTimeZone: null };
    expect(
      summarizeWindows([legacy, paris]).map((w) => w.queueTimeZone)
    ).toEqual(["Europe/Paris", null]);
    expect(
      summarizeWindows([paris, { ...legacy, generatedAt: later }]).map(
        (w) => w.queueTimeZone
      )
    ).toEqual([null, "Europe/Paris"]);
    expect(
      summarizeWindows([
        paris,
        { ...legacy, generatedAt: "2026-01-13T08:00:01Z" },
      ])[0].queueTimeZone
    ).toBeNull();
  });
  it("ranks a Paris Tuesday above an old client's newly created Monday and canonicalizes old additions", () => {
    const paris = createQueueWindow("2026-01-13", "Europe/Paris", now);
    const legacy = createQueueWindow("2026-01-12", "UTC", now);
    const named = {
      ...paris,
      id: "named",
      queueDate: "2026-01-13 00:00:00",
      generatedAt: now.toISOString(),
      active: 0,
      completedAt: null,
    };
    const old = {
      ...named,
      id: "legacy addition",
      queueDate: "2026-01-12",
      queueTimeZone: null,
      active: 1,
      generatedAt: "2026-01-14T00:00:00Z",
    };
    const monday = { ...old, ...legacy, queueTimeZone: null, id: "wrong date" };
    const [first, second] = summarizeWindows([old, monday, named]);
    expect(first).toMatchObject({
      queueDate: "2026-01-13",
      queueTimeZone: "Europe/Paris",
      rowCount: 1,
      createdAt: named.generatedAt,
      conflictingMetadata: false,
    });
    expect(second.queueDate).toBe("2026-01-12");
    expect(
      dayLabel(new Date(`${paris.windowStartUtc}Z`), "America/Los_Angeles")
    ).toBe("2026-01-12");
  });
});
