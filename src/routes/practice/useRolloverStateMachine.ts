import {
  type Accessor,
  createMemo,
  createSignal,
  onCleanup,
  type Resource,
} from "solid-js";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { dayLabel, deviceTimeZone } from "../../lib/utils/practice-day";

interface RolloverStatus {
  ready: boolean;
  showBanner: boolean;
  dateChanged: boolean;
  wallClockDate: Date;
}

export interface RolloverStateMachineProps {
  dateLabel: Accessor<string>;
  isManual: Accessor<boolean>;
  queueReady: Resource<true>;
  hasWindow: Accessor<boolean>;
}

export interface RolloverStateMachineState {
  deviceZone: Accessor<string>;
  rolloverStatus: Accessor<RolloverStatus>;
  wallClockDate: Accessor<Date>;
}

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

export function useRolloverStateMachine(
  props: RolloverStateMachineProps
): RolloverStateMachineState {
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

  const rolloverStatus = createMemo<RolloverStatus>(() => {
    const ready = props.queueReady.state === "ready";
    const manual = props.isManual();
    const queueDay = props.dateLabel();
    const today = wallClockDate();
    const todayLabel = dayLabel(today, deviceZone());
    const dateChanged = queueDay !== todayLabel;

    if (!ready) {
      return {
        ready: false,
        showBanner: false,
        dateChanged: false,
        wallClockDate: today,
      };
    }

    return {
      ready,
      // A retained queue from a later local date stays usable during travel.
      showBanner: props.hasWindow() && !manual && queueDay < todayLabel,
      dateChanged,
      wallClockDate: today,
    };
  });

  return { deviceZone, rolloverStatus, wallClockDate };
}
