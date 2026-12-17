/** WaveSurfer overlay for the draggable start flag and selected passage's bounds and repeat state. */
import WaveSurfer from "wavesurfer.js";

export const WaveformGuides = WaveSurfer.definePlugin(
  "waveform-guides",
  (
    { wavesurfer, scope },
    options: {
      onWaveformDrag: (time: number) => void;
      onMoveStart: (time: number) => void;
      formatTime: (time: number) => string;
    }
  ) => {
    const line = document.createElement("div");
    line.setAttribute("part", "start-line");
    line.style.cssText =
      "position:absolute;inset-block:0;left:0;pointer-events:none;z-index:6;border-left:2px dashed #0284c7";
    const flag = document.createElement("span");
    const caption = document.createElement("span");
    caption.setAttribute("part", "start-caption");
    caption.textContent = "Start ↔";
    flag.appendChild(caption);
    flag.setAttribute("part", "start-flag");
    flag.dataset.testid = "audio-player-start-slider";
    flag.setAttribute("role", "slider");
    flag.setAttribute("aria-label", "Chosen start");
    flag.setAttribute("aria-valuemin", "0");
    flag.title =
      "Drag to move Start. Use the arrow keys to adjust by one second.";
    flag.tabIndex = -1;
    line.appendChild(flag);
    const wrapper = wavesurfer.getWrapper();
    wrapper.appendChild(line);
    let position = 0;
    let duration = 0;
    scope.add(
      wavesurfer.getRenderer().dragEventsSignal.subscribe((event) => {
        if (event?.type === "move")
          options.onWaveformDrag(event.relativeX * duration);
      })
    );
    let drag: {
      id: number;
      downX: number;
      offset: number;
      moved: boolean;
    } | null = null;
    let suppressClick = false;

    function drawStart(time: number) {
      const fraction = duration > 0 ? time / duration : 0;
      line.style.left = `clamp(0px, ${fraction * 100}%, calc(100% - 2px))`;
      flag.style.transform = fraction > 0.5 ? "translateX(-100%)" : "";
      flag.setAttribute("aria-valuenow", String(time));
      flag.setAttribute("aria-valuetext", options.formatTime(time));
    }

    const clampTime = (time: number) => Math.max(0, Math.min(duration, time));
    function pointerTime(clientX: number) {
      const rect = wrapper.getBoundingClientRect();
      return rect.width
        ? ((clientX - rect.left) * duration) / rect.width
        : position;
    }

    // Claim a press before either WaveSurfer or a saved region starts a drag.
    // Below the flag, the region's resize handle owns its actual hit area.
    const signal = scope.abortSignal();
    wrapper.addEventListener(
      "pointerdown",
      (event) => {
        if (!event.isPrimary || event.button !== 0 || !duration || drag) return;
        suppressClick = false;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (
          !flag.contains(target) &&
          (target.closest('button, [part~="region-handle"]') ||
            Math.abs(event.clientX - line.getBoundingClientRect().left) > 4)
        )
          return;
        event.stopImmediatePropagation();
        event.preventDefault();
        flag.focus({ preventScroll: true });
        flag.setPointerCapture(event.pointerId);
        drag = {
          id: event.pointerId,
          downX: event.clientX,
          offset: pointerTime(event.clientX) - position,
          moved: false,
        };
        suppressClick = true;
      },
      { capture: true, signal }
    );

    // An exposed line can lie over a region body with native touch panning.
    // Suppress that default only for a touch already claimed by the marker.
    wrapper.addEventListener(
      "touchstart",
      (event) => {
        if (drag && event.cancelable) event.preventDefault();
      },
      { capture: true, passive: false, signal }
    );
    flag.addEventListener(
      "pointermove",
      (event) => {
        if (drag?.id !== event.pointerId) return;
        if (Math.abs(event.clientX - drag.downX) >= 3) drag.moved = true;
        if (drag.moved)
          drawStart(clampTime(pointerTime(event.clientX) - drag.offset));
      },
      { signal }
    );
    flag.addEventListener(
      "pointerup",
      (event) => {
        if (drag?.id !== event.pointerId) return;
        const { moved, offset } = drag;
        drag = null;
        if (moved)
          options.onMoveStart(clampTime(pointerTime(event.clientX) - offset));
        drawStart(position);
      },
      { signal }
    );
    flag.addEventListener(
      "lostpointercapture",
      () => {
        drag = null;
        drawStart(position);
      },
      { signal }
    );
    wrapper.addEventListener(
      "click",
      (event) => {
        if (!suppressClick || event.detail === 0) return;
        suppressClick = false;
        event.stopImmediatePropagation();
      },
      { capture: true, signal }
    );

    flag.addEventListener(
      "keydown",
      (event) => {
        const destinations: Record<string, number> = {
          ArrowLeft: position - 1,
          ArrowDown: position - 1,
          ArrowRight: position + 1,
          ArrowUp: position + 1,
          Home: 0,
          End: duration,
        };
        const next = destinations[event.key];
        if (
          typeof next !== "number" ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          drag
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (clampTime(next) !== position) options.onMoveStart(clampTime(next));
      },
      { signal }
    );
    const guide = document.createElement("div");
    guide.setAttribute("part", "loop-guide");
    guide.setAttribute("aria-hidden", "true");
    guide.hidden = true;
    const frame = document.createElement("div");
    frame.setAttribute("part", "active-loop-frame");
    const label = document.createElement("span");
    label.setAttribute("part", "active-loop-label");
    frame.appendChild(label);
    guide.appendChild(frame);
    wrapper.appendChild(guide);
    scope.add(() => guide.remove());
    scope.add(() => line.remove());
    return {
      setActiveLoop(
        loop: { start: number; end: number } | null,
        duration: number,
        repeating: boolean
      ) {
        if (!loop || duration <= 0) {
          guide.hidden = true;
          return;
        }
        guide.hidden = false;
        label.textContent = repeating ? "Repeat" : "Play once";
        // Keep the badge on the waveform even for a very short passage at an edge.
        frame.style.justifyContent =
          loop.start > duration / 2 ? "flex-end" : "flex-start";
        guide.style.setProperty(
          "--loop-start",
          `${(100 * loop.start) / duration}%`
        );
        guide.style.setProperty(
          "--loop-end",
          `${(100 * loop.end) / duration}%`
        );
      },
      setPosition(time: number, length: number) {
        position = time;
        duration = length;
        flag.tabIndex = length > 0 ? 0 : -1;
        flag.setAttribute("aria-valuemax", String(length));
        if (!drag) drawStart(time);
      },
    };
  }
);
