# Practice queue prototype review

This review covers [removal](https://github.com/sboagy/tunetrees/issues/955),
[pins](https://github.com/sboagy/tunetrees/issues/1047) and
[multi-instrument practice](https://github.com/sboagy/tunetrees/issues/1048).
The [practice guide](../user/practice-workflows.md) describes the interactions.
Vitest covers the queue rules with in-memory SQLite and a simulated DOM.
Playwright exercises the same controls in the running app.

## Automated checks

- [Picker and grid](../../tests/components/practice-queue-controls.test.tsx) cover starting with an existing queue, restoring an older column order, tapping a pin separately from selection and clearing selection on remount.
- [Queue commands and combined practice](../../tests/lib/db/practice-queue-features.test.tsx) use The Butterfly in flute and banjo repertoires. They cover independent drafts and practice events, stale removal, same-date queues, restoring submitted entries, retaining notes, retrying local saves and allocating pins. The combined controller tests replace the table shell.
- [Combined practice](../../tests/lib/db/combined-practice.test.tsx) exercises allocation, a smaller repertoire, overlaps, pending ratings, Add More, pins and the actual grid. A sorted desktop grid retains instrument focus. The mobile case switches from banjo to flute, changes the goal, stages Fluency and submits the flute rating. A separate test confirms that joining a repertoire leaves queue creation until rating.
- [Combined picker](../../tests/components/combined-queue-picker.test.tsx) checks the remembered workload, input validation and selected count.
- [Instrument dropdown and queue navigation](../../tests/components/combined-queue-navigation.test.tsx) cover keyboard focus, phone selection, repertoire-specific short names, device-local history and window identity.
- [Combined view resume](../../tests/components/combined-queue-resume.test.tsx) covers reload, short names, flashcard instrument switching and a round trip between single and combined queue previews with the same dialog and toolbar.
- [Practice queue browser tests](../../e2e/tests/practice-005-date-rollover-banner.spec.ts) cover canceling and confirming removal, preserving a pin in Repertoire, previewing individual and combined queues, switching instruments on desktop and mobile, and submitting a rating after switching back.
- [Read-only queue preview](../../tests/routes/practice/queue-preview-read-only.test.tsx) renders Practice over SQLite. It checks queues, drafts, notes and the outbox across navigation, combined-list resume, Submit recovery, sync during Start and travel.
- [Preview browser tests](../../e2e/tests/practice-006-queue-preview-read-only.spec.ts) exercise keyboard focus, offline browsing, reconnect, reload, both draft note fields, an independent note, a second browser, a synced arrival and Add to Review on desktop and mobile.

When the local test services are already running, use the existing-server configuration to prevent Playwright from launching them.

```sh
RESET_DB=false npm run test:e2e -- --config=playwright.existing.config.ts --project=chromium --project="Mobile Chrome" e2e/tests/practice-005-date-rollover-banner.spec.ts --grep 'removes only the selected|counts one tune across|keeps the rating on Cancel'
```

The test fixtures still clear and seed the assigned test users' practice data.

## Hands-on review still needed

1. Select flute, banjo and harmonica with **Tunes to practice** set to 10. Check that a tune shared by all three uses just one slot. Try both phone and desktop. Check title space, touch targets, focus after switching instruments, keyboard access, status announcements and light and dark themes. Try two repertoires for one instrument and one with a custom name.
2. Rate a tune on flute and banjo, then remove just the banjo entry. Check Cancel and confirm separately. Submit the remaining rating. Reopen each queue independently and verify history, notes and schedule.
3. Switch Current Repertoire while the combined grid is open. Check the active instrument and the target of Add More, Refresh and Submit. Select a single queue in the same picker, then use **X**. Check flashcards in both modes with Show Submitted on and off.
4. Check a failed save between repertoires and a later retry. Verify convergence on two devices after offline practice. Pin preferences, empty-queue markers and combined list preferences are local. Reload and check the tune order and active instruments. Switch to a single queue, reload again and reopen the list from **Combined Queues**.
