import assert from "node:assert/strict";
import { test } from "node:test";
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
