/** Load real oosync guard triggers on a fresh in-memory browser database. */
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { browserSqliteClient as client } from "@/lib/db/client-sqlite";
import { reconcileGroupAccess } from "@/lib/sync/group-access";
import { discardForeignProfileUploads } from "@/lib/sync/profile-bootstrap";
import { expectSqliteTriggerFailure } from "../../helpers/expected-console";

vi.mock("@/lib/db/oosync-browser-sqlite-hooks", () => ({
  browserSqliteHooks: { logger: console },
}));

it("removes legacy foreign pointers before guarded redaction while preserving self and unrelated edits", async () => {
  vi.stubGlobal("indexedDB", {
    open() {
      const request = {
        result: { objectStoreNames: { contains: () => false }, close() {} },
        onsuccess: () => {},
      };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
  vi.stubGlobal(
    "fetch",
    async (path: string) => new Response(readFileSync(path.slice(1), "utf8"))
  );
  try {
    const db = await client.initializeDb("self");
    const raw = await client.getSqliteInstance();
    if (!raw) throw new Error("No test database");
    raw.run(`INSERT INTO user_profile(id,name,email,last_modified_at) VALUES
 ('self','Owner','own@example.invalid','2026-01-01'),
 ('other','Other','old@example.invalid','2026-01-01'),
 ('failed','Failed','old@example.invalid','2026-01-01')`);
    raw.run("UPDATE sync_push_queue SET status='failed' WHERE row_id='failed'");
    raw.run(
      "INSERT INTO user_group(id,name,owner_user_ref,created_at,last_modified_at) VALUES ('band','Band','self','2026-01-01','2026-01-01')"
    );
    const snapshot = { subject: "self", groups: ["band"], contacts: [] };
    expectSqliteTriggerFailure("UPDATE user_profile");
    expect(() => reconcileGroupAccess(raw, "self", snapshot)).toThrow(
      /Pending local edit: user_profile/
    );
    expect(discardForeignProfileUploads(db, "self")).toBe(2);
    expect(reconcileGroupAccess(raw, "self", snapshot)).toBe(true);
    expect(
      raw.exec("SELECT id,email FROM user_profile ORDER BY id")[0].values
    ).toEqual([
      ["failed", null],
      ["other", null],
      ["self", "own@example.invalid"],
    ]);
    expect(
      raw.exec(
        "SELECT table_name,row_id FROM sync_push_queue ORDER BY row_id"
      )[0].values
    ).toEqual([
      ["user_group", "band"],
      ["user_profile", "self"],
    ]);
  } finally {
    vi.unstubAllGlobals();
    (await client.getSqliteInstance())?.close();
  }
});
