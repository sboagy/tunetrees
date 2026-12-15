import { createSignal, onCleanup } from "solid-js";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { deviceTimeZone } from "../../lib/utils/practice-day";

function getRolloverIntervalMs(): number {
  if (typeof globalThis !== "undefined") {
    const override = (
      globalThis as unknown as {
        __TUNETREES_TEST_DATE_ROLLOVER_INTERVAL_MS__?: number;
      }
    ).__TUNETREES_TEST_DATE_ROLLOVER_INTERVAL_MS__;
    const parsed = Number(override);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return 60000;
}

export function usePracticeClock() {
  const [deviceZone, setZone] = createSignal(deviceTimeZone());
  const [wallClockDate, setWallClockDate] = createSignal(getPracticeDate());
  function checkClock() {
    setZone(deviceTimeZone());
    setWallClockDate(getPracticeDate());
  }
  const timer = setInterval(checkClock, getRolloverIntervalMs());
  document.addEventListener("visibilitychange", checkClock);
  window.addEventListener("pageshow", checkClock);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", checkClock);
    window.removeEventListener("pageshow", checkClock);
  });

  return { deviceZone, wallClockDate, checkClock };
}
