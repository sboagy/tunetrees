/**
 * pg_dump knows foreign-key dependencies, but not dependencies inside triggers.
 * Queue goal visibility also reads repertoire, which can be dumped after queue.
 * Defer queue COPY until all other COPY blocks finish, retaining dump settings,
 * sequence resets and psql restriction boundaries in their original positions.
 */
export function orderStagingCopyBlocks(sql) {
  const blocks = [
    ...sql.matchAll(/^COPY [^\n]+ FROM stdin;\r?\n[\s\S]*?^\\\.\r?$/gm),
  ];
  const queue = blocks.find((block) =>
    /^COPY (?:public|"public")\.(?:daily_practice_queue|"daily_practice_queue")\s/.test(
      block[0]
    )
  );
  const last = blocks.at(-1);
  if (!queue || queue === last) return sql;

  const queueEnd = queue.index + queue[0].length;
  const lastEnd = last.index + last[0].length;
  return (
    sql.slice(0, queue.index) +
    sql.slice(queueEnd, lastEnd) +
    "\n" +
    queue[0] +
    sql.slice(lastEnd)
  );
}
