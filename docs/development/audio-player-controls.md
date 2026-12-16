# Audio player controls

Feature verification for [#1042](https://github.com/sboagy/tunetrees/issues/1042), [#1031](https://github.com/sboagy/tunetrees/issues/1031) and [#1011](https://github.com/sboagy/tunetrees/issues/1011). Scope is the audio reference dialog, toolbar and section shortcut opened from References. Base `205caf5c` plus worktree edits.

## Checks

See the [design system](../design/tunetrees-design-system.md#12-audit-and-acceptance-protocol) for the acceptance matrix.

Tested on macOS with Node 26.13.1. The isolated Chromium fixture rendered the actual Solid dialog, WaveSurfer and save lifecycle with a 12-second WAV, a test listener and an in-memory recording row. It used no app server, provider credentials or live recording. Browser playback was muted.

| Surface and entry | Rules | Finding and reproduction | Change and retest |
| --- | --- | --- | --- |
| References → audio → toolbar | V1, F1–F3, C2, R3 | P2. Sliders below the waveform prevented direct entry and limited slowdown to half speed. | [#1011](https://github.com/sboagy/tunetrees/issues/1011) and [#1042](https://github.com/sboagy/tunetrees/issues/1042) pass. Enter 25 for Tempo and 200 for Zoom. Enter or leaving the field commits valid input. Chromium reported rate 0.25, pitch preservation enabled and twice the fitted width. Reset and Fit return to 100%. Invalid entries leave the applied setting intact. |
| References → audio → playing or paused | R2, R3 | P1. S was advertised but missing from the shortcut handler. | [#1031](https://github.com/sboagy/tunetrees/issues/1031) passes. Press S during playback and reopen to see Section 1. Component tests check the timestamp and ignore modified, composing, repeated and input-field keystrokes. |
| References → audio → resize | L2, L4, R1, R5 | P2. Fixed dimensions limited usable waveform width. The original two-column layout also depended on browser width when the dialog narrowed. | [#1042](https://github.com/sboagy/tunetrees/issues/1042) passes. Drag the lower-right corner or use Expand and Restore. Width changes preserve percentage zoom. Narrow windows stack the marks panel. Closing by button or Escape restored focus. |
| References → audio → old recording | E4, B1 | P2 risk. Interpreting legacy pixels per second as percentages would change saved views. | [#1011](https://github.com/sboagy/tunetrees/issues/1011) passes in component tests. The player renders legacy zoomLevel unchanged until the first zoom edit. The optional zoomPercent setting then takes priority. Older clients ignore it and still clamp playback to at least 50%. No migration is required. |

- **Pass** — [Component tests](../../tests/components/audio/waveform-audio-player.test.tsx) cover pre-load changes, valid and invalid values, keyboard handling, saves, retries, teardown and resize without a write.
- **Pass** — Chromium layout checks at 320, 390, 640, 720, 768 and 1280 CSS pixels, including 320px landscape height, long titles, light and dark themes. The toolbar and waveform fit without horizontal page overflow.
- **Not tested** — Full authenticated [REFS-003](../../e2e/tests/refs-003-audio-player-persistence.spec.ts) setup, two-device sync, real-device sound quality, Safari, Firefox, assistive technology, contrast measurements, 200% browser zoom and the on-screen keyboard. Existing annotation editor controls outside the toolbar still need the [whole-app audit](https://github.com/sboagy/tunetrees/issues/600), including touch target sizing.
- **N/A** — Staged form submission, discard confirmation, filtering and bulk operations. Playback controls act directly on the current recording.
- **Pass** — The [REFS-003 player interaction sequence](../../e2e/tests/refs-003-audio-player-persistence.spec.ts) ran against the isolated fixture in desktop and touch-emulated mobile Chromium. Both runs covered loop playback, adding marks, closing and reopening, zoom ratios and dragging the loop edge and start flag.
