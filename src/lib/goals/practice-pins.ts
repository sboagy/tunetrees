/** Device-local practice pins. Scope each preference to its owner and repertoire.
 * Only active members in the allocator's candidate set can enter a queue. */
function key(userId: string, repertoireId: string) {
  return `TT_PRACTICE_PINS:${userId}:${repertoireId}`;
}

export function readPracticePins(userId: string, repertoireId: string) {
  const stored = globalThis.localStorage?.getItem(key(userId, repertoireId));
  const ids: unknown = JSON.parse(stored ?? "[]");
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
    throw new Error("Cannot read practice pins on this device.");
  return new Set<string>(ids);
}

/** Keep practice usable if the browser cannot read a preference. The pin
 * control still reports the problem and won't overwrite the unreadable value. */
export function pinsForAllocation(userId: string, repertoireId: string) {
  try {
    return readPracticePins(userId, repertoireId);
  } catch {
    return new Set<string>();
  }
}

export function setPracticePin(
  userId: string,
  repertoireId: string,
  tuneId: string,
  pinned: boolean
) {
  const ids = readPracticePins(userId, repertoireId);
  if (pinned) ids.add(tuneId);
  else ids.delete(tuneId);
  localStorage.setItem(key(userId, repertoireId), JSON.stringify([...ids]));
}
