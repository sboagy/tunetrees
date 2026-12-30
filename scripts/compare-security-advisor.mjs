// Compare two dashboard exports from the same project and filter settings.
// Ignore observation time, but surface changed policies on the same table.
import { readFileSync } from "node:fs";

function loadExport(path, excludeCubeFSRS) {
  const rows = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(rows))
    throw new Error("Expected a JSON array of findings");
  const findings = new Map();
  for (const row of rows) {
    if (excludeCubeFSRS && row.metadata?.schema === "cubefsrs") continue;
    const { cache_key: key, name, level, detail, remediation } = row;
    if (
      ![key, name, level].every(
        (value) => typeof value === "string" && value.length > 0
      ) ||
      findings.has(key)
    ) {
      throw new Error("Expected unique Advisor cache keys, names and levels");
    }
    findings.set(key, JSON.stringify([name, level, detail, remediation]));
  }
  return findings;
}

const paths = process.argv.slice(2);
const excludeCubeFSRS = paths[0] === "--exclude-cubefsrs";
if (excludeCubeFSRS) paths.shift();
if (paths.length !== 2 || paths.some((path) => path.startsWith("--"))) {
  throw new Error(
    "Usage: node scripts/compare-security-advisor.mjs [--exclude-cubefsrs] baseline.json current.json"
  );
}
const baseline = loadExport(paths[0], excludeCubeFSRS);
const current = loadExport(paths[1], excludeCubeFSRS);
if (excludeCubeFSRS) console.log("Excluding schema cubefsrs from both exports");
let unchanged = 0;
for (const [key, value] of current) {
  if (baseline.get(key) === value) {
    unchanged++;
    continue;
  }
  console.log(baseline.has(key) ? "CHANGED" : "NEW", key);
  process.exitCode = 1;
}
for (const key of baseline.keys()) {
  if (!current.has(key)) console.log("REMOVED", key);
}
console.log(
  `${baseline.size} before, ${current.size} now, ${unchanged} unchanged`
);
