# Audio and rhythm player controls

Feature verification for [#1042](https://github.com/sboagy/tunetrees/issues/1042), [#1031](https://github.com/sboagy/tunetrees/issues/1031) and [#1011](https://github.com/sboagy/tunetrees/issues/1011). Scope is the audio reference dialog, toolbar and section shortcut opened from References. Base `205caf5c` plus worktree edits.

## Saved loops and interruptible count-ins

Checked locally on `eab10441` plus worktree changes. The isolated Chromium fixture used the real player dialogs, WaveSurfer, Web Audio, rhythm service and ABC timing with a seekable 12-second WAV and a 4/4 sample pattern at 110 QPM. Output was muted. The tests used local fixtures for identity, media and rhythm pattern data.

| Surface and entry | Rules | Finding and reproduction | Change and retest |
| --- | --- | --- | --- |
| Audio → Saved Marks & Regions | F3, R2, R4 | P2. The old toolbar switch separated the repeat setting from the passage it applied to. | **Pass.** Turn on Loop for one saved passage, then another. Only the second switch stays on. Its start becomes the chosen start. Turning it off leaves the passage cued for one pass. The waveform guide reads Repeat or Play once. Point marks have no switch. |
| Audio → toolbar or More | V3a, F3, R1a | P2. Musicians needed time to get into position before a recording starts. | **Pass.** The optional 4-beat count-in starts off for each recording. Four clicks at 80 BPM give three seconds before Play or Restart, independent of playback rate. The waveform footer shows each beat. Loop wraps and normal Resume do not count in. |
| Both players → transport during count-in | R2, R3, R4 | P1. Rhythm controls were unavailable during the count and a pending start could outlive Stop. | **Pass.** Pause cancels the count. Resume after that pause and Restart begin a fresh count. Stop and Close cancel pending playback. Checked buttons and comma, period and slash shortcuts in Chromium. Touch emulation showed four audio pulses over 3 seconds and a rhythm bar over 2.18 seconds. Tests cover stale starts and resuming the selected section. |

**Layout and scope.** Checked both dialogs at 1280 and 320 CSS pixels in dark mode, including More, the saved list and touch targets. The existing recording format is unchanged. The count-in is a session control. Cross-device sync and draft editing are outside this change. **Not tested** with a physical audio output, screen reader, mobile keyboard or the authenticated end-to-end suite.

## Original audio player checks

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

## Shared window and toolbar checks

The local follow-up to `43cb99c8` covers References → audio and tune type → rhythm. The [shared window and display](../../src/components/player/PlayerWindow.tsx), [toolbar](../../src/components/player/PlayerToolbar.tsx) and [number field](../../src/components/player/PlayerNumberField.tsx) own the common layout. Each player keeps its own playback, persistence and dialog lifecycle.

On macOS with Node 26.13.1, an isolated Chromium page loaded the real Solid components, WaveSurfer and abcjs from the running Vite server. It used a generated 12-second WAV, a sample reel and stand-ins for auth, storage and the rhythm playback service. The checks opened the dialogs directly with browser sound muted.

| Surface and entry | Rules | Finding and reproduction | Change and retest |
| --- | --- | --- | --- |
| Both players → toolbar | V2–V4, A2, R1 | P2. Different headers and control groupings shifted the transport and tempo between players. | **Pass.** At 320, 390, 430, 667, 768 and 1280 CSS pixels, desktop and touch-emulated Chromium measured matching window, toolbar, Play and numeric input bounds, plus matching left, top and right display edges. The score uses available height. The waveform leaves room for marks. Reviewed light and dark screenshots. |
| Tune type → rhythm → resize | L2, R1, R5 | P2. Minimum dimensions exceeded smaller screens and full-width notation could extend below the window. | **Pass.** Both windows resized from 1024 × 768 to 728 × 577 by dragging. Expand and Restore preserved the dragged size, pause state and field values. The [fitted SVG](../../src/components/tunes/AbcNotation.tsx) scales on both axes. The final pattern action remained reachable at 667 × 320. |
| Both players → input and exit | F1–F3, L4, R2, R3 | P2. Rhythm tempo silently clamped invalid values. Its grid trigger also lost focus on dismissal. | **Pass.** Invalid tempo showed an error. Escape restored the value and kept the dialog open. Enter, Reset, Fit, Play, Pause and Stop worked. Close, Escape and backdrop dismissal returned focus to the opener. Cancel in the nested pattern editor kept rhythm open. [Rhythm component tests](../../src/components/rhythm/RhythmPlayer.test.tsx) cover validation, resize state and live swing. |
| References → audio → saved marks | L2, R1 | P2. A long list in the two-column layout stretched both panels and scrolled the waveform away. | **Pass.** With 20 marks at 1280 × 800, the [marks panel](../../src/components/audio/WaveformAudioPlayer.tsx) scrolled 996px of list content within 214px. The waveform stayed visible at the last row. Narrow windows stacked the panels. |

- **Pass** — Component tests cover audio save failure and retry, teardown, selection, pattern changes and keyboard handling. Browser checks included empty and populated marks, a long filename, multiple pattern options and a 320px landscape height.
- **Not tested** — Authenticated E2E on these edits, real rhythm samples, cross-device sync, hardware keyboards on mobile, the on-screen keyboard, assistive technology, measured contrast, 200% browser zoom, Safari and Firefox. The user-reported E2E pass predates these edits.
- **N/A** — Filter, bulk and staged-save workflows. The shared controls apply playback changes directly. Custom pattern storage and editing policy are outside this layout change.

## Compact toolbar follow-up

The same isolated Chromium setup checked both players at 320, 390, 430, 667, 722, 768, 1026 and 1280 CSS pixels with fine and emulated touch input. The authenticated suites and other platforms listed above remain untested on this revision.

| Surface and entry | Rules | Finding and reproduction | Change and retest |
| --- | --- | --- | --- |
| Both players → toolbar | V3, V3a, F2 | P2. Playback buttons sat above the bottom of the numeric fields. A second settings row reduced space for music. | **Pass.** At 1280 × 800 both toolbars measured 990 × 74px with a fine pointer. Buttons, selects and numeric fields shared top and bottom edges at 32px high, or 44px on touch. Entering 270 for Tempo displayed an error without shifting those controls. |
| Both players → narrow window → More | R1a, F3, F4, R2 | P2. The rhythm settings need to fit between the transport and tempo without squeezing either group. | **Pass.** With 12px between the middle controls, the full row fits from 61rem of panel width. Below that width, More reveals the secondary controls in place. The collapsed summary shows their current values. Changing metronome and count-in, pressing Escape and reopening preserved both choices and returned focus to More on collapse. A separate resize check with Resume visible covered 21 widths from 320 to 1280px. |
| Both players → numeric fields | F1a, F2, R3 | P2. Browser spinners crowded the editable value. | **Pass.** Tempo, Zoom and Swing share a spinner-free numeric field. In both players, Escape reverted invalid Tempo. Enter committed 125 and Arrow Up followed by Tab committed 126. |
| References → audio → waveform footer | E4, B1, R1, R4 | P3. A separate offline banner pushed the annotation tools down. | **Pass.** The [audio player](../../src/components/audio/WaveformAudioPlayer.tsx) shows “Available offline” or “Unavailable offline” between Waveform and the filename. Network playback leaves the status blank. In isolated Chromium with simulated source states, the footer stayed one 44px row at 320, 390, 667, 768 and 1280px. Long filenames truncated without hiding the status. Authenticated Dropbox playback and screen reader announcements remain untested on this revision. |

## Favorite reference playback

On the local changes after `43cb99c8`, a disposable Chromium profile used TuneTrees SQLite, the sidebar editor, all three grid layouts, the audio player and the audio save handler. The setup supplied a test identity, a cached private recording and a URL recording with synthetic audio. It used no provider credentials or remote sync.

| Surface and entry | Rules | Finding and reproduction | Change and retest |
| --- | --- | --- | --- |
| References → edit → Mark as favorite → Save | T2a, F3, E4 | P2. Saving a favorite left the previous choice active. | **Pass.** [Reference writes](../../src/lib/db/queries/references.ts) replace the same listener’s previous favorite for that tune. The [upload queue](../../src/lib/byos/upload-queue.ts) applies the choice when it creates the reference. Replaying an existing upload preserves a later choice. [SQLite tests](../../tests/lib/db/shared-visibility.test.ts) cover ownership, clearing, deleted rows and older duplicates. |
| Catalog, Repertoire and Practice → tune title | T2, T2a, R2, R3 | P2. The grid treated recordings as external links or lacked a favorite URL. | **Pass.** [Title actions](../../src/components/grids/TuneTitle.tsx) use the [same player entry point](../../src/components/references/ReferenceProvider.tsx) as the sidebar. A web favorite changed to a cached recording, then a URL recording, without a grid reload. Clearing restored the original tune link. At 1280 and 390px, clicking or pressing Enter opened the selected recording without activating the row. Closing returned focus to the title. The cached recording reopened at its saved 75% tempo after page reloads. |

Existing duplicate favorites resolve by most recent modification, then reference ID. Reading them makes no changes. The next explicit favorite save clears the other active choices. This uses existing columns and ordinary sync writes. Simultaneous offline edits can still produce multiple favorite flags.

**Not tested** on this revision — authenticated [REFS-003](../../e2e/tests/refs-003-audio-player-persistence.spec.ts), remote storage and cross-device sync, Safari, Firefox and screen readers.
