/** Delegate remote backups with only the selected database or linked project credentials. */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { toolEnv } from "./lib/tool-env.mjs";

function repoHasPackageJson(dirPath) {
  return existsSync(path.join(dirPath, "package.json"));
}

function findRhizomeRepo(repoRoot) {
  const envPath = process.env.RHIZOME_REPO_PATH;
  if (envPath) {
    return path.resolve(envPath);
  }

  const parent = path.resolve(repoRoot, "..");
  const grandparent = path.resolve(repoRoot, "..", "..");
  const directCandidates = [
    path.join(repoRoot, "rhizome"),
    path.join(parent, "rhizome"),
    path.join(grandparent, "rhizome"),
  ];

  for (const candidate of directCandidates) {
    if (repoHasPackageJson(candidate)) {
      return candidate;
    }
  }

  const worktreesDir = path.join(grandparent, "rhizome.worktrees");
  if (existsSync(worktreesDir)) {
    const worktreeCandidates = readdirSync(worktreesDir)
      .map((entry) => path.join(worktreesDir, entry))
      .filter(repoHasPackageJson);
    if (worktreeCandidates.length === 1) {
      return worktreeCandidates[0];
    }
  }

  throw new Error(
    "Unable to locate the rhizome repository. Set RHIZOME_REPO_PATH to the rhizome repo root."
  );
}

function main() {
  const repoRoot = process.cwd();
  const rhizomeRepo = findRhizomeRepo(repoRoot);
  const forwardedArgs = process.argv.slice(2);

  console.log(
    `[tunetrees] Delegating remote DB backup to rhizome at ${rhizomeRepo}`
  );

  const script = path.join(
    rhizomeRepo,
    "scripts",
    "backup-supabase-linked.mjs"
  );
  if (!existsSync(path.join(rhizomeRepo, "scripts", "postgres-tools.mjs"))) {
    throw new Error(
      "Select a Rhizome checkout with credential-safe backup scripts using RHIZOME_REPO_PATH."
    );
  }
  const result = spawnSync(process.execPath, [script, ...forwardedArgs], {
    cwd: rhizomeRepo,
    env: toolEnv([
      "RHIZOME_DB_BACKUP_SCHEMAS",
      ...(process.env.DATABASE_URL
        ? ["DATABASE_URL"]
        : ["SUPABASE_ACCESS_TOKEN", "SUPABASE_DB_PASSWORD", "DOCKER_HOST"]),
    ]),
    stdio: "inherit",
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

main();
