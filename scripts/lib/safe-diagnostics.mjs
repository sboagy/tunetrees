/** Emit only known fields from complete tool output lines. Drop everything else. */
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";

export function summarizeLines(stream, classify, write = console.log) {
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", (line) => {
    const message = classify(stripVTControlCharacters(line).trim());
    if (message) write(message);
  });
}

const categories = [
  [
    /EADDRINUSE|port is already allocated|address already in use/i,
    "port already in use",
  ],
  [
    /authentication error|unauthorized|authentication failed|invalid api token/i,
    "authentication failed",
  ],
  [/forbidden|permission denied|not authorized/i, "permission denied"],
  [
    /certificate verify failed|certificate has expired/i,
    "TLS verification failed",
  ],
  [/connection refused|ECONNREFUSED/i, "connection refused"],
  [/ENOTFOUND|EAI_AGAIN/i, "DNS lookup failed"],
  [/timed out|ETIMEDOUT/i, "timeout"],
  [/docker daemon|docker is not running/i, "Docker unavailable"],
  [/unhealthy|health check failed/i, "health check failed"],
  [/migration failed|failed to apply migration/i, "migration failed"],
  [/build failed|failed to build/i, "build failed"],
  [/rate limit exceeded/i, "rate limit exceeded"],
];

export function failureCategory(line) {
  return categories.find(([pattern]) => pattern.test(line))?.[1];
}

export function workerSummary(line) {
  if (/ready on|listening on/i.test(line)) return "[worker-launcher] ready";
  const http =
    /^(?:\[wrangler:info\] )?(GET|POST|HEAD|OPTIONS|PUT|DELETE) (\/health|\/api\/(?:sync|media\/(?:upload|view)|byos\/google\/token))(?:\?\S*)? ([1-5]\d\d)\b/.exec(
      line
    );
  if (http) {
    const ms = /\((\d{1,8})ms\)$/.exec(line)?.[1];
    return (
      "[HTTP] " +
      http[1] +
      " " +
      http[2] +
      " " +
      http[3] +
      (ms ? ` ${ms}ms` : "")
    );
  }
  const push =
    /^\[PUSH\] (Processing|Completed processing) (\d{1,8}) changes\b/.exec(
      line
    );
  if (push) return `[PUSH] ${push[1]} ${push[2]} changes`;
  const sync =
    /^\[SYNC\] === Completed (full|initial|incremental) sync: returning (\d{1,8}) changes\b/.exec(
      line
    );
  if (sync) return `[SYNC] ${sync[1]} returned ${sync[2]} changes`;
  const perf =
    /^\[PERF\] (http\.sync\.(?:request\.(?:total|failed)|handle)|auth|push|pull)\b.* durationMs=(\d{1,8})$/.exec(
      line
    );
  if (perf) return `[PERF] ${perf[1]} ${perf[2]}ms`;
  if (line.startsWith("[HTTP] Sync completed successfully"))
    return "[HTTP] Sync completed";
  if (line.startsWith("[HTTP] Sync error:")) return "[HTTP] Sync failed";
  if (line.startsWith("[AUTH] JWT verification failed"))
    return "[AUTH] JWT verification failed";
  const failure = failureCategory(line);
  return failure && `[worker] ${failure}`;
}

export function sqlSummary(line) {
  const match = /^(DELETE|UPDATE|INSERT 0|COPY) (\d{1,12})$/.exec(line);
  if (match) return `${match[1]} ${match[2]}`;
  if (line === "ROLLBACK" || line === "COMMIT") return line;
}

export function seedSummary(line) {
  const match =
    /^(genre_tune_type rows updated|seed rhythm_patterns|distinct genres seeded|distinct tune types seeded)\s*\|\s*(\d{1,12})$/.exec(
      line.trim()
    );
  if (match) return `[seed] ${match[1]} = ${match[2]}`;
  if (line === "ROLLBACK" || line === "COMMIT") return `[seed] ${line}`;
}
