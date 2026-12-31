/** Recording snapshots and field-level merging of local player edits into the latest stored row. */
export type AudioAnnotationKind =
  | "loop"
  | "marker"
  | "beat"
  | "measure"
  | "section";

export interface StoredAudioRegion {
  id: string;
  start: number;
  end?: number | null;
  label?: string | null;
  color?: string | null;
  kind?: AudioAnnotationKind | null;
}

export interface AudioPositions {
  chosenStart: number;
  playhead: number;
}

export interface AudioSnapshot {
  regions: StoredAudioRegion[];
  settings: {
    playbackRate: number;
    /** Legacy pixels per second, used until the musician edits zoom. */
    zoomLevel: number;
    zoomPercent?: number;
    loopEnabled: boolean;
  };
  positions: AudioPositions;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function readAudioPositions(value: unknown): AudioPositions {
  const { chosenStart, playhead } = record(value);
  return {
    chosenStart:
      typeof chosenStart === "number" && Number.isFinite(chosenStart)
        ? chosenStart
        : 0,
    playhead:
      typeof playhead === "number" && Number.isFinite(playhead) ? playhead : 0,
  };
}

function changedFields<T extends object>(before: T, after: T) {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => before[key as keyof T] !== value
    )
  );
}

// The two snapshots describe local intent. The stored row may already contain
// another device's edits, including fields this version does not understand.
export function mergeAudioState(
  json: string | null,
  before: AudioSnapshot,
  after: AudioSnapshot
): string | null {
  const parsed: unknown = json ? JSON.parse(json) : null;
  const stored = Array.isArray(parsed) ? { regions: parsed } : record(parsed);
  const result = { ...stored };
  const settingChanges = changedFields(before.settings, after.settings);
  if (Object.keys(settingChanges).length) {
    result.settings = { ...record(stored.settings), ...settingChanges };
  }
  if (
    before.positions.chosenStart !== after.positions.chosenStart ||
    before.positions.playhead !== after.positions.playhead
  ) {
    result.positions = { ...record(stored.positions), ...after.positions };
  }
  const previous = new Map(before.regions.map((r) => [r.id, r]));
  const next = new Map(after.regions.map((r) => [r.id, r]));
  const storedRegions: unknown[] = Array.isArray(stored.regions)
    ? stored.regions
    : [];
  const rows = storedRegions.flatMap((raw): unknown[] => {
    const row = record(raw);
    const old = typeof row.id === "string" ? previous.get(row.id) : undefined;
    if (!old) return [raw];
    const edit = next.get(old.id);
    if (!edit) return [];
    const patch = changedFields(old, edit);
    const merged = { ...row, ...patch };
    if (
      ("start" in patch || "end" in patch) &&
      typeof merged.end === "number" &&
      typeof merged.start === "number" &&
      merged.end <= merged.start
    ) {
      // Concurrent endpoint edits crossed. Apply the musician's valid interval as a pair.
      if (typeof edit.end === "number" && edit.end > edit.start) {
        merged.start = edit.start;
        merged.end = edit.end;
      } else {
        delete patch.start;
        delete patch.end;
        return [{ ...row, ...patch }];
      }
    }
    return [merged];
  });
  for (const region of after.regions) {
    if (
      !previous.has(region.id) &&
      !rows.some((row) => record(row).id === region.id)
    )
      rows.push(region);
  }
  if (JSON.stringify(rows) !== JSON.stringify(storedRegions))
    result.regions = rows;
  if (JSON.stringify(result) === JSON.stringify(stored)) return json;
  return JSON.stringify({ version: 2, regions: [], ...result });
}
