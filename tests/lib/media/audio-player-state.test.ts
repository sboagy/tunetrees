import { describe, expect, it } from "vitest";
import {
  type AudioSnapshot,
  mergeAudioState,
  readAudioPositions,
} from "@/lib/media/audio-player-state";

const original: AudioSnapshot = {
  regions: [
    { id: "a", start: 3, label: "A" },
    { id: "b", start: 6 },
    { id: "c", start: 8 },
  ],
  settings: { playbackRate: 1, zoomLevel: 0, loopEnabled: false },
  positions: { chosenStart: 4, playhead: 9 },
};

describe("recording state merge", () => {
  it("merges explicit mark and tempo edits with changes downloaded during playback", () => {
    const json = JSON.stringify({
      version: 2,
      extra: 42,
      positions: { chosenStart: 17, playhead: 24 },
      settings: { playbackRate: 1, zoomLevel: 90, extra: "setting" },
      regions: [
        { id: "a", start: 7, label: "A", extra: "mark" },
        { id: "b", start: 6 },
        { id: "remote", start: 11 },
      ],
    });
    const merged = mergeAudioState(json, original, {
      ...original,
      settings: { ...original.settings, playbackRate: 0.75 },
      regions: [
        { id: "a", start: 3, label: "Pick up" },
        { id: "c", start: 10 },
        { id: "new", start: 12 },
      ],
    });
    expect(JSON.parse(merged!)).toEqual({
      version: 2,
      extra: 42,
      positions: { chosenStart: 17, playhead: 24 },
      settings: { playbackRate: 0.75, zoomLevel: 90, extra: "setting" },
      regions: [
        { id: "a", start: 7, label: "Pick up", extra: "mark" },
        { id: "remote", start: 11 },
        { id: "new", start: 12 },
      ],
    });
  });

  it("merges crossed loop endpoint edits as one valid interval", () => {
    const region = { id: "loop", start: 20, end: 70 };
    const before = { ...original, regions: [region] };
    const stored = JSON.stringify({
      regions: [{ ...region, start: 60, label: "Remote label" }],
    });
    const merged = mergeAudioState(stored, before, {
      ...before,
      regions: [{ ...region, end: 50 }],
    });
    expect(JSON.parse(merged!).regions).toEqual([
      { id: "loop", start: 20, end: 50, label: "Remote label" },
    ]);
  });

  it("retains valid stored bounds when a local resize collapses the passage", () => {
    const region = { id: "loop", start: 20, end: 70 };
    const before = { ...original, regions: [region] };
    const stored = JSON.stringify({ regions: [region] });
    const merged = mergeAudioState(stored, before, {
      ...before,
      regions: [{ ...region, end: 20, label: "New label" }],
    });
    expect(JSON.parse(merged!).regions).toEqual([
      { ...region, label: "New label" },
    ]);
  });

  it("preserves legacy marks and does no migration write on a clean close", () => {
    const json = '[{"id":"x", "start": 4, "extra": 27}]';
    expect(mergeAudioState(json, original, original)).toBe(json);
    expect(
      JSON.parse(
        mergeAudioState(json, original, {
          ...original,
          positions: { chosenStart: 2, playhead: 5 },
        })!
      )
    ).toEqual({
      version: 2,
      regions: [{ id: "x", start: 4, extra: 27 }],
      positions: { chosenStart: 2, playhead: 5 },
    });
  });

  it("uses independent defaults for invalid times", () => {
    expect(readAudioPositions({ chosenStart: 7, playhead: Infinity })).toEqual({
      chosenStart: 7,
      playhead: 0,
    });
    expect(readAudioPositions({ playhead: 3 })).toEqual({
      chosenStart: 0,
      playhead: 3,
    });
  });
});
