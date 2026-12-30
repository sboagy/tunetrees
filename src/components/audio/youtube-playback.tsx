/** Online playback adapter for the shared recording editor. Only the visible
 * iframe plays media. WaveSurfer renders a time ruler and editable regions. */
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-solid";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { PlayerSelectCaret } from "@/components/player/PlayerNumberField";
import { Button } from "@/components/ui/button";
import type { AudioSnapshot } from "@/lib/media/audio-player-state";
import { loadYouTubeApi, type VideoPlayer } from "@/lib/media/youtube-player";
import type { AudioPlayerTrack } from "./AudioPlayerContext";
import type { createAudioTransport, PlaybackSource } from "./audio-transport";

type Transport = ReturnType<typeof createAudioTransport>;
type Video = NonNullable<AudioPlayerTrack["video"]>;

function videoTime(seconds: number, fractions = true) {
  const cs = Math.round(seconds * 100);
  const minutes = Math.floor(cs / 6000);
  const whole = String(Math.floor(cs / 100) % 60).padStart(2, "0");
  const digits = fractions ? `.${String(cs % 100).padStart(2, "0")}` : "";
  return `${minutes}:${whole}${digits}`;
}

export function createVideo(
  track: AudioPlayerTrack,
  video: Video,
  retry: () => void
) {
  const [sample, setSample] = createSignal(0);
  const [collapsed, setCollapsed] = createSignal(false);
  const [large, setLarge] = createSignal(false);
  const [error, setError] = createSignal("");
  const [rates, setRates] = createSignal([1]);
  const [rate, setRate] = createSignal(1);
  const [ready, setReady] = createSignal(false);
  const [available, setAvailable] = createSignal(false);
  const [saved, setSaved] = createSignal(Boolean(track.listenerId));
  const key =
    "tt:youtube:" +
    JSON.stringify([track.listenerId, track.referenceId, video.id]);
  let initial: string | null = null;
  let writable = Boolean(track.listenerId);
  try {
    if (writable) initial = localStorage.getItem(key);
    if (initial) {
      const data = JSON.parse(initial);
      if (!Array.isArray(data) && !Array.isArray(data?.regions))
        throw new Error("Invalid marks");
    }
  } catch {
    writable = false;
    setSaved(false);
  }
  function save(snapshot: AudioSnapshot) {
    if (!writable) return;
    try {
      localStorage.setItem(key, JSON.stringify(snapshot));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }

  let host!: HTMLDivElement;
  let player: VideoPlayer | undefined;
  let disposed = false;
  let timer: ReturnType<typeof globalThis.setInterval> | undefined;
  let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
  let transport: Transport;
  let running = false;
  let length = 0;
  // A paused timeline edit belongs to the chosen time, even if the iframe
  // snaps its preview to a nearby keyframe. Resume follows the real clock.
  let cue: number | undefined;
  let deferredStart: number | undefined;
  let pending: { from: number; to: number; until: number } | undefined;
  let requestedRate = 1;
  let notifySettings: () => void;
  let previewTime = 0;

  const read = () => player?.getCurrentTime() ?? 0;
  // seekTo is asynchronous. Ignore stale samples at the previous loop end,
  // but let the actual player clock take over as soon as the seek lands.
  function clock() {
    const time = read();
    if (!running && cue !== undefined) {
      if (collapsed() || !available() || time === previewTime) return cue;
      // A seek can settle on a nearby keyframe after pauseVideo returns.
      // Accept that first preview, then treat subsequent scrubs as native.
      if (
        pending &&
        performance.now() < pending.until &&
        Math.abs(time - cue) <= 2
      ) {
        pending = undefined;
        previewTime = time;
        return cue;
      }
      cue = undefined;
      pending = undefined;
      deferredStart = undefined;
    }
    if (
      pending &&
      performance.now() < pending.until &&
      Math.abs(time - pending.from) < Math.abs(time - pending.to)
    )
      return pending.to;
    pending = undefined;
    return time;
  }
  function seek(to: number) {
    const from = read();
    pending = { from, to, until: performance.now() + 1000 };
    player?.seekTo(to, true);
  }
  function followIframe() {
    if (!available() || !running) return;
    if (collapsed() || document.visibilityState === "hidden") {
      source.pause();
      return;
    }
    const start = deferredStart;
    deferredStart = undefined;
    cue = undefined;
    if (start !== undefined) seek(start);
    transport.followPlayback(clock());
  }
  const source: PlaybackSource = {
    getCurrentTime: clock,
    isPlaying: () => running,
    setTime(time) {
      previewTime = read();
      pending = undefined;
      cue = available() || time > 0 ? time : undefined;
      deferredStart = undefined;
      if (time === length && transport.mode() === "completed") return;
      // A seek from YouTube's cued state starts playback. Restoring the
      // timeline must not start and immediately pause the thumbnail.
      if (!available() || collapsed()) {
        if (collapsed() || time !== video.start) deferredStart = time;
        return;
      }
      seek(time);
      const preview = read();
      if (preview !== previewTime || preview === time) pending = undefined;
      previewTime = preview;
      if (!running) player?.pauseVideo();
    },
    async play(time) {
      if (collapsed()) {
        setCollapsed(false);
        host.scrollIntoView?.({ block: "nearest" });
      }
      cue = undefined;
      const restoring = deferredStart !== undefined;
      deferredStart = undefined;
      if (restoring || Math.abs(clock() - time) > 0.01) seek(time);
      player?.playVideo();
    },
    pause() {
      running = false;
      if (ready()) player?.pauseVideo();
    },
  };
  function fail(message: string) {
    if (disposed) return;
    clearTimeout(timeout);
    clearInterval(timer);
    if (transport.running()) transport.pause();
    setReady(false);
    setError(message);
  }
  function changeRate(speed: number) {
    requestedRate = speed;
    notifySettings();
    player?.setPlaybackRate(speed);
  }
  function refreshRates() {
    if (!player) return;
    const list = player.getAvailablePlaybackRates();
    if (list.length) setRates(list);
    if (
      list.includes(requestedRate) &&
      player.getPlaybackRate() !== requestedRate
    )
      player.setPlaybackRate(requestedRate);
  }

  async function connect(
    controls: Transport,
    end: () => number | undefined,
    speed: number,
    changed: () => void
  ) {
    transport = controls;
    requestedRate = speed;
    notifySettings = changed;

    const api = await loadYouTubeApi();
    if (disposed) return;
    const node = document.createElement("div");
    host.replaceChildren(node);
    return new Promise<number>((resolve) => {
      function tick() {
        if (!player || disposed || !ready()) return;
        if (!length) {
          const seconds = player.getDuration();
          if (!(seconds > 0 && Number.isFinite(seconds))) return;
          length = seconds;
          resolve(length);
        }
        if (!available()) return;
        const t = clock();
        setSample(t);
        if (!running) {
          if (
            !pending &&
            cue === undefined &&
            t !== transport.head() &&
            !collapsed()
          )
            transport.followPausedSeek(t);
          return;
        }
        const stop = end();
        if (stop !== undefined && t >= stop) transport.passageEnd();
        else transport.timeUpdate(t);
      }
      timeout = globalThis.setTimeout(
        () =>
          fail("YouTube didn’t respond. Check your connection and try again."),
        15000
      );
      player = new api.Player(node, {
        width: "100%",
        height: "100%",
        videoId: video.id,
        playerVars: {
          origin: location.origin,
          playsinline: 1,
          start: video.start,
        },
        events: {
          onReady() {
            if (disposed || !player || error()) return;
            clearTimeout(timeout);
            setReady(true);
            setRate(player.getPlaybackRate());
            refreshRates();
            tick();
            timer = globalThis.setInterval(tick, 40);
          },
          onStateChange({ data }) {
            if (disposed || !player || error()) return;
            if (data === 1) {
              if (
                collapsed() ||
                document.visibilityState === "hidden" ||
                transport.mode() === "counting"
              ) {
                source.pause();
                return;
              }
              running = true;
              refreshRates();
              followIframe();
              tick();
            } else if (data === 2 || data === 0) {
              running = false;
              if (!available()) return;
              if (data === 0) transport.finish();
              else transport.mediaPause(false);
            }
          },
          onPlaybackRateChange({ data }) {
            if (disposed) return;
            requestedRate = data;
            setRate(data);
            changed();
          },
          onAutoplayBlocked() {
            if (!disposed) transport.mediaPause(false);
          },
          onError({ data }) {
            fail(
              data === 101 || data === 150
                ? "The owner has disabled embedded playback."
                : `YouTube couldn’t play this video (error ${data}).`
            );
          },
        },
      });
    });
  }
  onCleanup(() => {
    disposed = true;
    clearTimeout(timeout);
    clearInterval(timer);
    player?.destroy();
    player = undefined;
  });

  return {
    initial,
    save,
    source,
    requestedRate: () => requestedRate,
    clock,
    sample,
    large,
    collapsed,
    error,
    connect,
    // Each canvas covers a slice of the zoomed timeline. Derive all ticks from
    // absolute seconds so scrolling doesn't restart the ruler at a tile edge.
    drawRuler(ctx: CanvasRenderingContext2D, width: number) {
      if (!width || !length) return;
      const pixels = width / length;
      const step =
        [
          0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800,
          3600,
        ].find((n) => n * pixels >= 70) ?? Math.ceil(70 / pixels);
      const canvasWidth = Number.parseFloat(ctx.canvas.style.width);
      if (!canvasWidth) return;
      const offset = Number.parseFloat(ctx.canvas.style.left) || 0;
      const scale = ctx.canvas.width / canvasWidth;
      // Keep the compact ruler between the Start caption and the loop button.
      const baseline = ctx.canvas.height / scale <= 88 ? 41 : 94;
      const spacing = (step * pixels) / 5;
      ctx.save();
      ctx.scale(scale, scale);
      ctx.font = "12px system-ui";
      for (
        let i = Math.floor(offset / spacing);
        i * spacing < offset + canvasWidth;
        i++
      ) {
        const x = Math.round(i * spacing - offset);
        const major = i % 5 === 0;
        ctx.globalAlpha = major ? 0.35 : 0.55;
        ctx.fillRect(x, major ? 0 : baseline - 12, 1, major ? baseline : 12);
        if (major) {
          ctx.globalAlpha = 1;
          ctx.fillText(videoTime((i * step) / 5, step < 1), x + 4, baseline);
        }
      }
      ctx.restore();
    },
    formatTime: videoTime,
    loaded() {
      setAvailable(true);
      followIframe();
    },
    fail,
    storageNotice: () => (
      <Show
        when={saved()}
        fallback={
          <p role="alert" class="text-sm text-destructive">
            Changes only last until you close this player.
          </p>
        }
      >
        <p class="text-xs text-muted-foreground">Saved in this browser only.</p>
      </Show>
    ),
    tempo: () => (
      <div class="row-span-2 grid min-w-0 grid-rows-subgrid text-sm">
        <div class="flex items-end gap-1 self-end">
          <label for="youtube-tempo" class="min-w-0 flex-1">
            <span class="mb-1 block font-medium">Tempo</span>
            <span class="relative block">
              <select
                id="youtube-tempo"
                class="h-[var(--control-height)] w-full cursor-pointer appearance-none rounded-md border border-muted-foreground bg-background pl-1 pr-6 text-right tabular-nums hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                disabled={!ready()}
                onChange={(e) => changeRate(Number(e.currentTarget.value))}
              >
                <For each={rates()}>
                  {(value) => (
                    <option value={value} selected={value === rate()}>
                      {Math.round(value * 100)}%
                    </option>
                  )}
                </For>
              </select>
              <PlayerSelectCaret />
            </span>
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-[var(--control-height)] px-1"
            disabled={!ready()}
            aria-label="Reset Tempo to 100%"
            onClick={() => changeRate(1)}
          >
            Reset
          </Button>
        </div>
      </div>
    ),
    display: () => (
      <div class="min-w-0" data-testid="youtube-practice-player">
        <div
          ref={host}
          id="youtube-video"
          hidden={collapsed()}
          class="relative mx-auto aspect-video min-h-[200px] min-w-[200px] w-full bg-muted [&_iframe]:absolute [&_iframe]:inset-0 [&_iframe]:size-full"
          classList={{ "max-w-3xl": large(), "max-w-[22.25rem]": !large() }}
        />
        <div class="flex items-center justify-between gap-1 text-xs">
          <a
            href={track.url}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 text-primary underline [@media(any-pointer:coarse)]:min-h-11"
          >
            Open on YouTube <ExternalLink aria-hidden="true" class="size-4" />
          </a>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            class="hidden min-h-11 px-0 @[32rem]:inline-flex"
            classList={{ "hidden!": collapsed() }}
            onClick={() => setLarge(!large())}
          >
            {large() ? "Compact Video" : "Enlarge Video"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="min-h-11 gap-1 px-1"
            aria-controls="youtube-video"
            aria-expanded={!collapsed()}
            disabled={!available()}
            onClick={() => {
              if (!collapsed()) {
                if (transport.running()) transport.pause();
                else source.pause();
              }
              setCollapsed(!collapsed());
            }}
          >
            <Show
              when={collapsed()}
              fallback={<ChevronUp aria-hidden="true" class="size-4" />}
            >
              <ChevronDown aria-hidden="true" class="size-4" />
            </Show>
            {collapsed() ? "Show Video" : "Collapse Video"}
          </Button>
        </div>
        <Show when={!available() && !error()}>
          <output class="text-sm text-muted-foreground">
            {ready()
              ? "Play the video to load its timeline."
              : "Loading YouTube…"}
          </output>
        </Show>
        <Show when={error()}>
          <p role="alert" class="text-sm text-destructive">
            {error()}
          </p>
          <Button variant="outline" onClick={retry}>
            Retry
          </Button>
        </Show>
      </div>
    ),
  };
}

export type YouTubePlayback = ReturnType<typeof createVideo>;
