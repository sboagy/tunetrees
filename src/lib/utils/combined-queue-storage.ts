/** Device-only combined views reference existing queues. Never copy ratings, goals or practice history. */
import type {
  Instrument,
  InstrumentQueue,
  TunePlan,
} from "../goals/combined-queue";
import type { QueueWindow } from "./practice-day";
import { normalizePracticeTimestamp as utc } from "./practice-history";
import { readJson, validWindow, writePreference } from "./queue-date-storage";

const shortNameKey = (owner: string, repertoire: string) =>
  `TT_INSTRUMENT_SHORT_NAME:${owner}:${repertoire}`;
export function readShortName(owner: string, repertoire: string) {
  const name = readJson(shortNameKey(owner, repertoire));
  return typeof name === "string" ? name : "";
}
export function saveShortName(
  owner: string,
  repertoire: string,
  value: string
) {
  writePreference(
    shortNameKey(owner, repertoire),
    JSON.stringify(value.trim())
  );
}

export interface CombinedSession {
  queues: InstrumentQueue[];
  plan: TunePlan;
  choices?: TunePlan;
  limit: number;
  preferred: string;
}
type Reference = {
  repertoireId: string;
  window: QueueWindow;
  unstarted?: boolean;
};
type Saved = {
  queues: Reference[];
  plan: [string, string][];
  choices: [string, string][];
  limit: number;
  preferred: string;
};
const storageKey = (owner: string) => `TT_COMBINED_QUEUES:${owner}`;
export function combinedKey({ queues }: { queues: Reference[] }) {
  return JSON.stringify(
    queues
      .map((q) => [q.repertoireId, utc(q.window.windowStartUtc)])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}
function valid(record: unknown): record is Saved {
  if (
    !record ||
    typeof record !== "object" ||
    !("queues" in record) ||
    !Array.isArray(record.queues) ||
    !record.queues.length
  )
    return false;
  const ids = new Set<string>();
  for (const q of record.queues) {
    if (
      !q ||
      typeof q.repertoireId !== "string" ||
      ids.has(q.repertoireId) ||
      !validWindow(q.window) ||
      (q.unstarted !== undefined && typeof q.unstarted !== "boolean")
    )
      return false;
    ids.add(q.repertoireId);
  }
  const pairs = (value: unknown) =>
    Array.isArray(value) &&
    value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        ids.has(pair[1])
    );
  return (
    "limit" in record &&
    typeof record.limit === "number" &&
    Number.isSafeInteger(record.limit) &&
    record.limit > 0 &&
    "preferred" in record &&
    typeof record.preferred === "string" &&
    "choices" in record &&
    pairs(record.choices) &&
    "plan" in record &&
    pairs(record.plan)
  );
}
function read(owner: string) {
  const data = readJson(storageKey(owner));
  if (!data || typeof data !== "object")
    return { sessions: [] as Saved[], active: undefined };
  return {
    active:
      "active" in data && typeof data.active === "string"
        ? data.active
        : undefined,
    sessions:
      "sessions" in data && Array.isArray(data.sessions)
        ? data.sessions.filter(valid)
        : [],
  };
}
export function saveCombinedSession(owner: string, session: CombinedSession) {
  const active = combinedKey(session);
  const saved: Saved = {
    queues: session.queues.map(({ repertoireId, window, unstarted }) => ({
      repertoireId,
      window,
      unstarted,
    })),
    plan: [...session.plan],
    choices: [...(session.choices ?? [])].filter(([id]) =>
      session.plan.has(id)
    ),
    limit: session.limit,
    preferred: session.preferred,
  };
  const previous = read(owner).sessions.filter(
    (s) => combinedKey(s) !== active
  );
  writePreference(
    storageKey(owner),
    JSON.stringify({ active, sessions: [saved, ...previous].slice(0, 20) })
  );
}
export function leaveCombinedSession(owner: string) {
  writePreference(
    storageKey(owner),
    JSON.stringify({ sessions: read(owner).sessions })
  );
}
export function combinedHistory(owner: string, instruments: Instrument[]) {
  const { active, sessions } = read(owner);
  const available = new Map(instruments.map((i) => [i.repertoireId, i]));
  const entries = sessions.flatMap((s) => {
    const queues: InstrumentQueue[] = [];
    for (const { repertoireId, window, unstarted } of s.queues) {
      const instrument = available.get(repertoireId);
      if (!instrument) return [];
      queues.push({ ...instrument, window, unstarted });
    }
    return [
      {
        key: combinedKey(s),
        date: queues[0].window.queueDate,
        label: queues.map((q) => q.label).join(", "),
        count: s.plan.length,
        session: {
          queues,
          plan: new Map(s.plan),
          choices: new Map(s.choices),
          limit: s.limit,
          preferred: s.preferred,
        },
      },
    ];
  });
  return { active, entries };
}
