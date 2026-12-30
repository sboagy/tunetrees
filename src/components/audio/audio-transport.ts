/** Recording transport. Explicit starts can count in, while seeks, ordinary
 * resumes and automatic loop wraps go directly to their playback position.
 */

import { createSignal } from "solid-js";
import { getAudioContextConstructor } from "@/lib/services/rhythm-service/audio-helpers";
import { playCountIn } from "@/lib/services/rhythm-service/count-in";

type Mode =
  | "stopped"
  | "playing"
  | "paused"
  | "completed"
  | "counting"
  | "count-paused";
type Loop = { start: number; end: number };
const POSITION_TOLERANCE = 0.01;

function samePosition(a: number, b: number) {
  const rounding = Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= POSITION_TOLERANCE + rounding;
}

export interface PlaybackSource {
  play(start: number, end?: number): Promise<void>;
  pause(): void;
  isPlaying(): boolean;
  getCurrentTime(): number;
  setTime(time: number): void;
}

export function createAudioTransport(
  player: () => PlaybackSource | null,
  duration: () => number,
  loop: () => Loop | null,
  repeat: () => boolean,
  onError: (message: string) => void,
  checkpoint: () => void,
  countInEnabled: () => boolean
) {
  const [mode, setMode] = createSignal<Mode>("stopped");
  const [start, setStart] = createSignal(0);
  const [head, setHead] = createSignal(0);
  const [announcement, announce] = createSignal("");
  const [countInPulse, setCountInPulse] = createSignal(0);
  let context: AudioContext | undefined;
  let count: AbortController | undefined;
  let reachedLoopEnd: number | null = null;
  let request = 0;
  let disposed = false;

  const atFileEnd = (time: number) =>
    time >= duration() || samePosition(time, duration());
  const running = () => mode() === "playing" || mode() === "counting";
  const paused = () => mode() === "paused" || mode() === "count-paused";
  const canStop = () =>
    running() || mode() === "count-paused" || !samePosition(head(), start());
  const canRestart = () => !atFileEnd(start());
  const canPlay = () => running() || !atFileEnd(paused() ? head() : start());

  function cancelCount() {
    count?.abort();
    count = undefined;
    setCountInPulse(0);
  }

  function hold(time: number, next: Mode) {
    cancelCount();
    ++request;
    reachedLoopEnd = null;
    setMode(next);
    setHead(time);
    player()?.setTime(time);
  }

  function playFrom(time: number) {
    const wave = player();
    if (!wave || disposed || atFileEnd(time)) return;
    const previous = mode();
    const previousHead = head();
    const id = ++request;
    reachedLoopEnd = null;
    setHead(time);
    setMode("playing");
    // play(start, end) seeks synchronously and re-arms WaveSurfer after a pause.
    const end = loop()?.end;
    void wave.play(time, end).then(
      () => {
        if (disposed || mode() !== "playing") return;
        // WaveSurfer installs its end after native play() resolves. A later
        // gesture may already have released or changed this passage.
        if (end !== undefined && end !== loop()?.end) {
          if (loop()) playFrom(wave.getCurrentTime());
          else wave.setTime(wave.getCurrentTime());
        }
        if (request === id) announce("Playing");
      },
      (error: unknown) => {
        if (disposed || request !== id) return;
        hold(previousHead, previous === "playing" ? "paused" : previous);
        checkpoint();
        onError(error instanceof Error ? error.message : String(error));
      }
    );
  }

  async function countBeforePlay(signal: AbortSignal) {
    try {
      if (!context) {
        const Audio = getAudioContextConstructor();
        if (!Audio)
          throw new Error("Count-in is unavailable. Turn it off to play.");
        context = new Audio();
      }
      if (context.state === "suspended") await context.resume();
      if (signal.aborted) return;
      await playCountIn(context, {
        signal,
        signature: { numerator: 4, denominator: 4 },
        measures: 1,
        tempoQpm: 80,
        onPulse: setCountInPulse,
      });
      if (signal.aborted) return;
      count = undefined;
      setCountInPulse(0);
      setMode("stopped");
      playFrom(head());
    } catch (error) {
      if (signal.aborted) return;
      hold(head(), "stopped");
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function begin(time: number) {
    if (disposed || !player()) return;
    if (countInEnabled()) {
      hold(time, "counting");
      player()?.pause();
      count = new AbortController();
      announce("Four-beat count-in");
      void countBeforePlay(count.signal);
    } else {
      if (mode() === "counting") hold(time, "stopped");
      playFrom(time);
    }
    checkpoint();
  }

  function play() {
    if (!canPlay() || running()) return;
    if (mode() === "paused") {
      playFrom(head());
      checkpoint();
    } else {
      begin(paused() ? head() : start());
    }
  }

  function pause() {
    if (mode() === "counting") {
      hold(head(), "count-paused");
      announce("Count-in paused");
      return;
    }
    if (mode() !== "playing") return;
    const wave = player();
    if (!wave) return;
    ++request;
    setHead(wave.getCurrentTime());
    setMode("paused");
    wave.pause();
    announce("Paused");
    checkpoint();
  }

  function stop() {
    if (!canStop()) return;
    hold(start(), "stopped");
    player()?.pause();
    checkpoint();
    announce("Stopped");
  }

  function choose(time: number) {
    if (!Number.isFinite(time)) return;
    const position = Math.min(duration(), Math.max(0, time));
    setStart(position);
    if (mode() === "playing" && !atFileEnd(position)) {
      playFrom(position);
    } else {
      if (mode() === "playing") player()?.pause();
      hold(position, "stopped");
    }
    checkpoint();
  }

  function followEditedLoop(region: Loop) {
    const playing = mode() === "playing";
    const time = playing ? (player()?.getCurrentTime() ?? head()) : head();
    const inside = time >= region.start && time < region.end;
    setStart(region.start);
    if (playing) playFrom(inside ? time : region.start);
    else if (mode() !== "paused" || !inside) hold(region.start, "stopped");
    checkpoint();
  }

  function complete(time: number) {
    const region = loop();
    if (region && repeat()) {
      playFrom(region.start);
      return;
    }
    hold(time, "completed");
    player()?.pause();
    checkpoint();
    announce(region ? "Passage finished" : "Recording finished");
  }

  function timeUpdate(time: number) {
    // Silent positions come from the command or the actual Pause. A late seek
    // completion must not shift the marker or re-enable Stop.
    if (disposed || mode() !== "playing") return;
    const end = loop()?.end;
    if (end !== undefined && time >= end) {
      // The ended event can report file duration after a repeat already sought back.
      if ((player()?.getCurrentTime() ?? 0) < end) return;
      reachedLoopEnd = end;
    }
    setHead(time);
  }

  function mediaPause(ended: boolean) {
    const wave = player();
    if (disposed || mode() !== "playing" || !wave || wave.isPlaying()) return;
    const time = wave.getCurrentTime();
    const region = loop();
    if (
      ended ||
      (region && (time >= region.end || reachedLoopEnd === region.end))
    ) {
      complete(region?.end ?? duration());
      return;
    }
    ++request;
    setMode("paused");
    setHead(time);
    announce("Paused");
    checkpoint();
  }

  function mediaPlay() {
    const wave = player();
    if (disposed || !wave?.isPlaying() || mode() === "playing") return;
    if (mode() === "counting") {
      wave.pause();
      return;
    }
    if (canPlay()) play();
    else {
      wave.pause();
      hold(start(), "stopped");
    }
  }

  function finish() {
    if (mode() === "playing" && !player()?.isPlaying()) {
      complete(loop()?.end ?? duration());
    }
  }

  return {
    start,
    head,
    mode,
    running,
    paused,
    countInPulse,
    announcement,
    canPlay,
    canStop,
    canRestart,
    play,
    pause,
    stop,
    choose,
    followEditedLoop,
    restart() {
      if (!canRestart()) return;
      begin(start());
    },
    restore(chosenStart: number, playhead: number) {
      const clamp = (time: number) => Math.min(duration(), Math.max(0, time));
      const restoredStart = clamp(chosenStart);
      const restoredHead = clamp(playhead);
      setStart(restoredStart);
      let next: Mode = "paused";
      if (atFileEnd(restoredHead)) next = "completed";
      else if (samePosition(restoredHead, restoredStart)) next = "stopped";
      hold(restoredHead, next);
    },
    mediaPlay,
    mediaPause,
    // An embedded player's own controls can start or scrub the video. Adopt
    // its clock without issuing a second play/seek back to the chosen start.
    followPlayback(time: number) {
      if (disposed || mode() === "counting") return;
      cancelCount();
      setMode("playing");
      timeUpdate(time);
    },
    followPausedSeek(time: number) {
      if (disposed || running() || !Number.isFinite(time)) return;
      setMode("paused");
      setHead(Math.max(0, Math.min(duration(), time)));
      checkpoint();
    },
    passageEnd() {
      const region = loop();
      if (!disposed && region && mode() === "playing") complete(region.end);
    },
    finish,
    timeUpdate,
    dispose() {
      disposed = true;
      cancelCount();
      if (context && context.state !== "closed") {
        void context.close().catch(() => {});
      }
      ++request;
      player()?.pause();
    },
  };
}
