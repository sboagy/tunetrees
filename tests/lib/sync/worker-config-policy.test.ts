/**
 * Check queue deletes, tag edits and draft visibility against the generated
 * Worker policy. Keep personal replicas outside catalog refresh and expiry.
 */

import { describe, expect, it } from "vitest";
import { WORKER_SYNC_CONFIG } from "../../../worker/src/generated/worker-config.generated";

describe("worker delete policy overrides", () => {
  it("allows hard deletes for daily_practice_queue", () => {
    expect(
      WORKER_SYNC_CONFIG.push.tableRules.daily_practice_queue?.denyDelete
    ).toBe(false);
  });
});

it("allows tag text renames without making tag ownership or tune editable", () => {
  expect(
    WORKER_SYNC_CONFIG.push.tableRules.tag.upsert.mutableNaturalKeyProps
  ).toEqual(["tagText"]);
});

import { SYNCABLE_TABLES } from "../../../shared/table-meta";
import {
  catalogTables,
  protectedOutboxTables,
} from "../../../src/lib/sync/catalog-scope";

it("keeps both personal replicas outside catalog pulls and failed upload expiry", () => {
  expect(protectedOutboxTables().sort()).toEqual([
    "daily_practice_queue",
    "table_transient_data",
  ]);
  expect(catalogTables()).toEqual(
    SYNCABLE_TABLES.filter((t) => !protectedOutboxTables().includes(t))
  );
  expect(WORKER_SYNC_CONFIG.collections.draftTuneIds).toEqual({
    serverOnly: true,
    table: "table_transient_data",
    idColumn: "tune_id",
    ownerColumn: "user_id",
  });
  expect(WORKER_SYNC_CONFIG.pull.tableRules.tune).toMatchObject({
    operator: "or",
    rules: [
      {
        operator: "and",
        rules: [
          {
            operator: "or",
            rules: [
              { collection: "selectedGenres" },
              { collection: "draftTuneIds" },
            ],
          },
          { kind: "publicOnly", column: "private_for" },
        ],
      },
      { kind: "eqUserId", column: "private_for" },
    ],
  });
});
