/**
 * pg_dump knows foreign-key dependencies, but not dependencies inside triggers.
 * Queue goal visibility also reads repertoire, which can be dumped after queue.
 * Restore the queue after those dependencies, then its drafts (draft_queue_entry_fk).
 * Keep dump settings, sequence resets and psql restriction boundaries in place.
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
  if (!queue) return sql;
  const drafts = blocks.find((block) =>
    /^COPY (?:public|"public")\.(?:table_transient_data|"table_transient_data")\s/.test(
      block[0]
    )
  );
  const last = blocks.at(-1);
  if (!drafts && last === queue) return sql;
  if (last === drafts && blocks.at(-2) === queue) return sql;

  // Cut in dump order, then append in dependency order before the footer.
  let offset = 0;
  let result = "";
  for (const block of blocks) {
    if (block !== queue && block !== drafts) continue;
    result += sql.slice(offset, block.index);
    offset = block.index + block[0].length;
  }
  const lastEnd = last.index + last[0].length;
  result += `${sql.slice(offset, lastEnd)}\n${queue[0]}`;
  if (drafts) result += `\n${drafts[0]}`;
  return result + sql.slice(lastEnd);
}
