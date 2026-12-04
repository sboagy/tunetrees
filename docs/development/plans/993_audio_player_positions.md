# #993 — Remember where audio playback started

Plan for independent review and owner approval. Source baseline `3801b2c6` on `993_audioplayer_starts`. [GitHub issue #993](https://github.com/sboagy/tunetrees/issues/993)

## What happens today

- In `src/components/audio/WaveformAudioPlayer.tsx`, `stopAndRewind` pauses and sets the waveform and displayed time to zero. `restartPlayback` calls it before playing, so the current position is already lost. The player tracks elapsed time and pause state, but has no separate record of where playback began.
- Starting a selected loop, clicking a waveform region, resuming after Pause, and automatically wrapping a loop reach different playback paths. A saved mark or region in the list can also seek without starting playback. The button and keyboard handlers share transport functions but have different readiness checks.
- `AudioPlayerOverlay.tsx` mounts a fresh player for each reference. Close, Escape and the backdrop await the player's save callback. Unmount also pauses the media and releases its source. Today the save callback flushes pending annotation and setting changes. Listening alone does not mark those dirty.
- `ReferencesPanel.tsx` looks up a fresh media asset on open and also opens URL-only references. The version-2 `regionsJson` payload holds marks, tempo, zoom and the loop setting. A URL-only reference can have no asset row for `updateMediaAssetByReferenceId` to update.

## Practice workflow

Choose the beginning of the passage once. **Restart (.)** plays from that point every time. **Stop (/)** returns there in silence.

There are two positions. The **chosen start** is the point the musician sets on the waveform or by selecting a saved mark or region. The **playhead** is the time displayed on the player. Pausing holds the playhead in place. To practice a different phrase, choose its start explicitly.

### Primary button label sequence

The primary button names the action its **next press** will perform. Starting at a chosen mark, click the button or press comma four times, then press the separate **Stop (/)** button.

**Play (,)** → **Pause (,)** → **Resume (,)** → **Pause (,)** → **Resume (,)** → *(press Stop)* → **Play (,)**

After **Stop**, the player is silent at the chosen start, ready to **Play**. After **Restart**, playback is already running from that start, so the primary button reads **Pause (,)**. When the recording ends naturally, the label returns to **Play (,)**. Pressing it plays again from the chosen start.

### Transport state table

Each cell is an independent choice from the state in the first column. The example uses a mark at **0:20**. Both positions default to zero on a new recording.

| State before pressing a button | Primary button (,) | Restart (.) | Stop (/) |
| --- | --- | --- | --- |
| Audio is loading or unavailable | Disabled | Disabled | Disabled |
| First open at 0:00 | **Play** from 0:00. | Play from 0:00. | Stay silent at 0:00. |
| Ready or stopped at the chosen start, 0:20 | **Play** from 0:20. | Play from 0:20. | Stay silent at 0:20. |
| Playing at 0:35 | **Pause** here. The playhead stays at 0:35. | Immediately play again from 0:20. | Return to 0:20 and stay silent. |
| Paused at 0:35 | **Resume** from 0:35. | Play from 0:20. | Return to 0:20 and stay silent. |
| Playing at 0:42 after resuming | **Pause** here. The playhead stays at 0:42. | Immediately play again from 0:20. | Return to 0:20 and stay silent. |
| Reopened silent at a saved playhead of 0:42 | **Resume** from 0:42. | Play from 0:20. | Return to 0:20 and stay silent. |
| Recording reached the end | **Play** again from the chosen start, 0:20. | Play from 0:20. | Return to 0:20 and stay silent. |

For example, start at 0:20, then pause at 0:35. Comma continues the phrase at 0:35. Period immediately repeats the phrase from 0:20. Slash takes you back to 0:20 and waits for you to play.

### Seeking, looping and reopening

| Event | What happens |
| --- | --- |
| Seek to 0:50 on the waveform or choose a saved mark or region at 0:50 in the list | Set both the chosen start and playhead to 0:50. Keep playing if already playing. Otherwise stay silent with **Play** available. |
| Click a loop directly on the waveform, spanning 0:20–0:50 | Set the chosen start to 0:20 and play the region. With repetition off, fall silent at 0:50 after one pass. |
| Pause at 0:35 inside the repeating 0:20–0:50 loop | **Resume** plays the rest of the loop from 0:35. **Restart** plays the whole loop from 0:20. Subsequent wraps start at 0:20. |
| Playback advances, wraps a loop or reaches the end | Only the playhead moves. At the end of the recording, **Play** starts another pass at the chosen start. If the chosen start is the end itself, choose an earlier point to hear audio. |
| Close a reference with position persistence | Save the chosen start and actual playhead. Reopen silently, including on another device after sync. Show **Resume** when reopening partway through a passage and **Play** at its start or at the end. |
| Close before audio is ready or after a load failure | Keep any saved positions for the next successful open. |

## Implementation sequence

### 1. Make transport actions explicit

- [ ] Keep the chosen start beside the existing playhead in `src/components/audio/WaveformAudioPlayer.tsx`. Set it on deliberate waveform seeks and explicit mark/region seeks. Preserve existing region audition and list selection behavior. A playback tick, Pause, Resume, loop wrap, restore or teardown must never redefine the chosen start.
- [ ] Use the actual media time for Pause and Resume. Restart seeks to the chosen start and plays in one action, including while already playing. Stop seeks to that same start and stays silent. Keep the existing shortcuts and test IDs. Update the primary button's visible and accessible name to Play, Pause or Resume as shown in the table.
- [ ] Keep the selected loop end when resuming partway through a loop. A deliberate seek outside an active loop releases it and establishes the new chosen start. Verify Restore and Stop preserve silence even when media events fire during the seek.
- [ ] Share readiness checks between buttons and shortcuts. Allow Restart from zero when ready. Preserve keyboard and touch operation.

### 2. Save the chosen start and playhead for each recording

**Approved.** Extend the existing JSON in `media_asset.regions_json` with the **chosen start** (where Restart plays from) and the **playhead** (where playback was when the player closed). These values sync across the musician’s devices the same way tempo does today. If a tune has two recordings, each remembers its own positions. This uses the existing media-asset table and requires no database migration. [Player settings writer](../../../src/components/audio/WaveformAudioPlayer.tsx) · [Asset ownership and sync query](../../../supabase/migrations/20260424220000_create_media_asset_table.sql)

- [ ] Add the two positions as optional fields in the version-2 payload. Read existing version-2 records and legacy region arrays with default positions of zero. Older clients can still use the marks and tempo, although saving from an older player can drop the new fields when it rewrites the JSON.
- [ ] Use the existing debounced writer and awaited close callback. For a position-only save, preserve the latest locally stored marks and settings. When a playable reference has no media asset for the listener, including a pasted audio URL, keep both positions in memory for that open player session.

- [ ] Read fresh local state for the active listener and reference when opening. On readiness, restore the playhead without autoplay. Default invalid positions to zero and clamp each to the decoded duration. Keep audio authorization and the per-session loop selection as they work today. An unavailable recording or a close before readiness must leave an existing position intact.
- [ ] Save both positions together on meaningful transport changes and at close if the playhead advanced. Coalesce intermediate drag updates. Elapsed-time ticks stay in memory. Snapshot the current media time before teardown. Await local durability on explicit close, alongside the existing annotation flush, and retain pending state if saving fails. Serialize pending writes so an older completion cannot replace a newer snapshot or write into another account after a switch.
- [ ] Let the standard outbox sync the snapshot when online. Concurrent practice uses the existing last-write-wins policy on the row holding the positions. Opening and closing without movement must not overwrite a newer position from another device. Apply newly synced positions on the next open so background sync cannot interrupt an active phrase.

### 3. Prove the practice workflow

- [ ] Assert the visible label and accessible name after each step in the primary button sequence above. Also verify that Restart shows **Pause (,)** and that natural completion shows **Play (,)** and the next press starts playback at the chosen nonzero mark.
- [ ] In `tests/components/audio/waveform-audio-player.test.tsx`, give the WaveSurfer mock a controllable clock. Test the example rows above, including repeated Restart while playing and Restart after Pause. Cover the waveform, a saved mark, a loop wrap, keyboard/button parity, natural finish and close while playing. Keep setup seeks distinct from real user gestures.
- [ ] Round-trip both positions alongside tempo, zoom and marks, including older payloads. Exercise an offline save, failed-save retry, close during load, a no-op close and transport on a URL with no asset. Verify that two uploaded recordings for the same tune retain independent positions.
- [ ] Update `e2e/tests/refs-003-audio-player-persistence.spec.ts`. Its current assertion that Stop returns to zero immediately after a deliberate nonzero seek changes under this plan. Keep the valid zero-start case and the real loop-wrap, mark, tempo and zoom assertions. Use its deterministic WAV fixture and observed playback transitions to assert Resume at the paused time and Restart at the chosen start. Update the post-Pause button assertion to expect Resume.
- [ ] Prove cross-device behavior with two independent browser contexts for the same account. On A, use the existing uploaded-audio fixture, change tempo, set a nonzero chosen start and a distinct playhead, close, and wait for successful sync. On B, start with fresh local storage, sign in, authorize access to the recording, wait for download, then verify tempo and the restored playhead. Resume from there, Restart from the chosen start and Stop silently at that same start.
- [ ] Run the focused suites from the repository root with the existing E2E environment.

```sh
npx vitest run tests/components/audio/waveform-audio-player.test.tsx
npm run test:e2e -- e2e/tests/refs-003-audio-player-persistence.spec.ts --project=chromium --project='Mobile Chrome' --workers=1
```

## Review and verification

- [x] Inspect the issue, player, reference-opening path, persistence and current regression coverage.
- [x] Confirm Stop returns to the deliberately selected start and positions should follow the musician across devices.
- [x] Confirm the primary button label sequence through Stop and the end-of-recording rule. Play after natural completion starts again at the chosen mark.
- [x] Establish the pre-fix baseline. The repository gate passed at `3801b2c6`, including 1,571 unit tests. The new transport scenarios still need implementation and runtime verification.
- [x] Confirm that the chosen start and playhead belong in each recording’s existing JSON and sync with its tempo.
- [ ] Independent plan review, followed by the owner's final read-through and approval.
- [ ] Implement the approved behavior and run focused component and browser tests.
- [ ] Record runtime acceptance against this plan using the [design system's §12 protocol](../../design/tunetrees-design-system.md). Exercise pointer, touch and keyboard, shortcut/disabled-state parity, visible playback state, silent reopen and focus on close (R2–R4). Record environment, tested paths and any remaining gaps.
- [ ] Before implementation handoff, run the full repository gate from the root.

```sh
npm run lint && npm run check && npm run typecheck && npm run codegen:schema:check && npm run test:unit
```
