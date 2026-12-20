/** Check staging COPY dependencies and preservation of dump data and psql boundaries. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { orderStagingCopyBlocks } from "./staging-restore-order.mjs";

const copy = (table, data) => `COPY ${table} (id) FROM stdin;\n${data}\n\\.`;
const goal = copy("public.goal", "goal");
const queue = copy("public.daily_practice_queue", "queue-1\nqueue-2");
const repertoire = copy("public.repertoire", "repertoire");
const event = copy("public.practice_record", "event");

test("restores queue after its trigger dependencies and preserves rows and footer", () => {
  const prefix = "\\restrict fixture\nSET row_security = off;\n";
  const footer =
    "\nSELECT pg_catalog.setval('sequence', 1);\n\\unrestrict fixture\n";
  const sql = prefix + [goal, queue, repertoire, event].join("\n") + footer;
  assert.equal(
    orderStagingCopyBlocks(sql),
    prefix + [goal, "", repertoire, event, queue].join("\n") + footer
  );
});

test("preserves dumps without queue data byte for byte", () => {
  assert.equal(orderStagingCopyBlocks(goal), goal);
});

test("leaves a queue already last unchanged", () => {
  const sql = [goal, repertoire, queue].join("\n");
  assert.equal(orderStagingCopyBlocks(sql), sql);
});

test("handles quoted table identifiers and empty COPY blocks", () => {
  const quotedQueue =
    'COPY "public"."daily_practice_queue" (id) FROM stdin;\n\\.';
  assert.equal(
    orderStagingCopyBlocks(`${quotedQueue}\n${repertoire}\n`),
    `\n${repertoire}\n${quotedQueue}\n`
  );
});

test("restores nonempty drafts after their queue entries and the queue after repertoire", () => {
  const entries =
    "COPY public.daily_practice_queue (id, user_ref, repertoire_ref, tune_ref) FROM stdin;\nq1\tu1\tr1\tt1\n\\.";
  const drafts =
    "COPY public.table_transient_data (queue_entry_id, user_id, repertoire_id, tune_id) FROM stdin;\nq1\tu1\tr1\tt1\n\\.";
  const footer = "\n\\unrestrict fixture\n";
  const sql = [goal, entries, repertoire, drafts, event].join("\n") + footer;
  const ordered = orderStagingCopyBlocks(sql);
  assert.equal(
    ordered,
    [goal, "", repertoire, "", event, entries, drafts].join("\n") + footer
  );
  assert.equal(orderStagingCopyBlocks(ordered), ordered);
});

test("orders quoted drafts even when the queue is already last", () => {
  const drafts = copy('"public"."table_transient_data"', "draft");
  const sql = [repertoire, drafts, queue].join("\n");
  assert.ok(orderStagingCopyBlocks(sql).endsWith(`${queue}\n${drafts}`));
});
