/** Run SQLite immediately and deliver its result or exception through the public promise API. */
export function sqliteResult<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    return Promise.reject(error);
  }
}
