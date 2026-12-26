/** Exercise the deployment preflight against local Wrangler fixtures without binding to Cloudflare. */
// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const script = resolve("scripts/verify-worker-staging-bindings.mjs");
const source = readFileSync("worker/wrangler.toml", "utf8");
const bucket = 'bucket_name = "tunetrees-vault-staging"';

function check(config: string) {
  const cwd = mkdtempSync(resolve(tmpdir(), "tt-bindings-"));
  try {
    writeFileSync(resolve(cwd, "wrangler.toml"), config);
    return spawnSync(process.execPath, [script], {
      cwd,
      encoding: "utf8",
      env: { SUPABASE_URL: "https://stage.invalid", HOME: cwd },
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it("accepts the checked-in staging vault with production kept separate", () => {
  const result = check(source);
  expect(result.status, result.stderr).toBe(0);
});
it.each([
  ["production target", 'bucket_name = "tunetrees-vault"'],
  ["production preview", `${bucket}\npreview_bucket_name = "tunetrees-vault"`],
  [
    "extra alias",
    `${bucket}\n  [[env.staging.r2_buckets]]\nbinding = "OTHER"\nbucket_name = "tunetrees-vault"`,
  ],
])("rejects a %s", (_, replacement) => {
  const result = check(source.replace(bucket, replacement));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Staging must bind only");
});

it("rejects missing staging storage", () => {
  const config = source.replace(
    /\[\[env\.staging\.r2_buckets\]\][\s\S]*?\[env\.staging\.vars\]/,
    "[env.staging.vars]"
  );
  expect(check(config).status).toBe(1);
});
it("still requires staging session checks", () => {
  const result = check(
    source.replace(
      'REQUIRE_LIVE_SESSION = "true"',
      'REQUIRE_LIVE_SESSION = "false"'
    )
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("live Supabase sessions");
});
