import { createSignal } from "solid-js";
import type WaveSurfer from "wavesurfer.js";

type Mode = "stopped" | "playing" | "paused" | "completed";
type Loop = { start: number; end: number };
const POSITION_TOLERANCE = 0.01;

export function createAudioTransport(
  player: () => WaveSurfer | null,
  duration: () => number,
  loop: () => Loop | null,
  repeat: () => boolean,
  onError: (message: string) => void,
  checkpoint: () => void
) {
  const [mode, setMode] = createSignal<Mode>("stopped");
  const [start, setStart] = createSignal(0);
  const [head, setHead] = createSignal(0);
  const [announcement, announce] = createSignal("");
  let reachedLoopEnd: number | null = null;
  let request = 0;
  let disposed = false;

  function samePosition(a: number, b: number) {
    const rounding = Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
    return Math.abs(a - b) <= POSITION_TOLERANCE + rounding;
  }
  const atFileEnd = (time: number) =>
    time >= duration() || samePosition(time, duration());
  const canStop = () => mode() === "playing" || !samePosition(head(), start());
  const canRestart = () => !atFileEnd(start());
  const canPlay = () =>
    mode() === "playing" || !atFileEnd(mode() === "paused" ? head() : start());

  function hold(time: number, next: Mode) {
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

  function play() {
    if (canPlay() && mode() !== "playing") {
      playFrom(mode() === "paused" ? head() : start());
      checkpoint();
    }
  }

  function pause() {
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
      playFrom(start());
      checkpoint();
    },
    restore(chosenStart: number, playhead: number) {
      const clamp = (time: number) => Math.min(duration(), Math.max(0, time));
      const restoredStart = clamp(chosenStart);
      const restoredHead = clamp(playhead);
      setStart(restoredStart);
      const next = atFileEnd(restoredHead)
        ? "completed"
        : samePosition(restoredHead, restoredStart)
          ? "stopped"
          : "paused";
      hold(restoredHead, next);
    },
    mediaPlay,
    mediaPause,
    finish,
    timeUpdate,
    dispose() {
      disposed = true;
      ++request;
      player()?.pause();
    },
  };
}
