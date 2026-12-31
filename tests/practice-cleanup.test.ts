/** Validate local fixture routing before the Postgres driver can open a connection. */

import postgres from "postgres";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { localFixtureSql } from "../e2e/helpers/practice-cleanup";

vi.mock("postgres", () => ({ default: vi.fn() }));

const database = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
describe("E2E practice cleanup target", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it.each([
    { DATABASE_URL: "postgres://example.invalid/postgres", CI: "1" },
    { DATABASE_URL: `${database}?host=example.invalid` },
    { DATABASE_URL: database.replace("54322", "5432") },
    {
      DATABASE_URL: database.replace("127.0.0.1", "localhost,example.invalid"),
    },
    { DATABASE_URL: "postgres:///postgres?host=/var/run/postgresql" },
    { DATABASE_URL: database.replace(/postgres$/, "other") },
    { VITE_SUPABASE_URL: "https://example.invalid" },
    { SUPABASE_URL: "http://example.invalid@localhost:54321" },
    { SUPABASE_URL: "http://localhost:54321/?target=other" },
  ])("rejects conflicting settings before connecting %#", (env) => {
    expect(() => localFixtureSql(env)).toThrow("local TuneTrees fixture");
    expect(postgres).not.toHaveBeenCalled();
  });
  it("pins the driver to the fixed local database", () => {
    localFixtureSql({
      DATABASE_URL: database.replace("127.0.0.1", "localhost"),
      VITE_SUPABASE_URL: "http://localhost:54321/",
    });
    expect(postgres).toHaveBeenCalledWith(
      database,
      expect.objectContaining({ max: 1 })
    );
  });
});
