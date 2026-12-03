/** Wait for each operation before starting the next. A failure stops the sequence. */
export function runInOrder<T>(
  items: Iterable<T>,
  operation: (item: T) => Promise<void>
): Promise<void> {
  let completed = Promise.resolve();
  for (const item of items) {
    completed = completed.then(() => operation(item));
  }
  return completed;
}
