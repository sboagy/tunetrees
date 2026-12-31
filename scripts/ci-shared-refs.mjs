// Select immutable Rhizome and oosync commits for all browser jobs in one CI run.
// Only same-repository pull requests can opt into coordinated branch testing.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

const dependencies = [
  {
    repo: "rhizome",
    prefix: "rz",
    name: "@rhizome/core",
    source: "git+ssh://git@github.com/sboagy/rhizome.git#",
  },
  {
    repo: "oosync",
    prefix: "os",
    name: "oosync",
    source: "https://codeload.github.com/sboagy/oosync/tar.gz/",
  },
];

function requireSha(value, repo) {
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/.test(value)) {
    throw new Error(`Expected a full commit SHA for ${repo}.`);
  }
  return value;
}

function listHeads(repo, refs) {
  try {
    // Use Ubuntu's system Git and restrict helper lookups to system directories.
    return execFileSync(
      "/usr/bin/git",
      [
        "ls-remote",
        "--heads",
        `https://github.com/sboagy/${repo}.git`,
        ...refs,
      ],
      {
        encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "ignore"],
      }
    );
  } catch {
    throw new Error(`Could not check coordinated branches in ${repo}.`);
  }
}

function matchingCommit({ repo, prefix }, branch, lookup) {
  const suffix = branch.replace(/^(tt|cf|rz|os)-/, "");
  const refs = [`refs/heads/${branch}`, `refs/heads/${prefix}-${suffix}`];
  const heads = new Map();
  for (const line of lookup(repo, refs).split("\n")) {
    const [sha, ref] = line.split("\t");
    if (refs.includes(ref)) heads.set(ref, requireSha(sha, repo));
  }
  return heads.get(refs[0]) ?? heads.get(refs[1]);
}

export function sharedCommits(lock, env, lookup = listHeads) {
  const branch =
    env.GITHUB_EVENT_NAME === "pull_request" &&
    env.SAME_REPO_PR === "true" &&
    env.GITHUB_HEAD_REF;
  const commits = {};
  for (const dep of dependencies) {
    const resolved = lock.packages?.[`node_modules/${dep.name}`]?.resolved;
    if (!resolved?.startsWith(dep.source)) {
      throw new Error(`Unexpected lockfile source for ${dep.repo}.`);
    }
    const pinned = requireSha(resolved.slice(dep.source.length), dep.repo);
    const match = branch ? matchingCommit(dep, branch, lookup) : undefined;
    commits[dep.repo] = match ?? pinned;
  }
  return commits;
}

if (import.meta.main) {
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  const { rhizome, oosync } = sharedCommits(lock, process.env);
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `rhizome_sha=${rhizome}\noosync_sha=${oosync}\n`
  );
}
