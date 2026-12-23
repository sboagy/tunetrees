/** Build a fresh environment for each tool without inheriting the calling job's credentials. */
const runtime = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "TERM",
  "CI",
  "NO_COLOR",
  "FORCE_COLOR",
  "NODE_ENV",
];

export const cloudflare = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "WRANGLER_SEND_METRICS",
  "DO_NOT_TRACK",
];

export function toolEnv(names = [], source = process.env) {
  return Object.fromEntries(
    [...runtime, ...names]
      .filter((name) => source[name] !== undefined)
      .map((name) => [name, source[name]])
  );
}

export function supabaseOrigin(value) {
  try {
    const url = new URL(value);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    )
      return url.origin;
  } catch {
    /* URL errors can include credentials. */
  }
  throw new Error("Expected a Supabase HTTP(S) origin without credentials");
}

export const workerSecrets = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "OOSYNC_CURSOR_SECRET",
  "GOOGLE_CLIENT_SECRET",
];
export const devNames = [
  "SUPABASE_JWT_SECRET",
  ...workerSecrets,
  "DATABASE_URL",
  "BYPASS_HYPERDRIVE",
  "WORKER_DEBUG",
  "WORKER_DEBUG_PERF",
  "WORKER_DEBUG_PERF_MIN_MS",
  "SYNC_DIAGNOSTICS",
  "SYNC_DIAGNOSTICS_USER_ID",
];

// CI resolves exactly these settings for the standalone staging smoke job.
export const stagingSmoke = [
  "STAGING_BASE_URL",
  "VITE_WORKER_URL",
  "VITE_SUPABASE_URL",
  "SUPABASE_URL",
  "VITE_SUPABASE_ANON_KEY",
  "ALICE_TEST_PASSWORD",
];

const scopes = {
  vite: [
    "GITHUB_SHA",
    "GITHUB_REF_NAME",
    "CI_COMMIT_SHA",
    "CI_COMMIT_REF_NAME",
    "npm_package_version",
  ],
  dev: [
    ...devNames,
    ...cloudflare,
    "SUPABASE_URL",
    "VITE_SUPABASE_URL",
    "WRANGLER_LOG_PATH",
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
  ],
  staging: [...workerSecrets, ...cloudflare, "SUPABASE_URL"],
  dry: [...cloudflare, "SUPABASE_URL"],
  production: [...workerSecrets, ...cloudflare, "SUPABASE_JWT_SECRET"],
  pages: cloudflare,
  cors: [
    ...cloudflare,
    "RHYTHM_ASSETS_CORS_ORIGINS",
    "RHYTHM_ASSETS_CORS_SAMPLE_PATH",
    "VITE_R2_AUDIO_BASE_URL",
    "RHYTHM_ASSETS_BUCKET",
  ],
  r2: [
    "CLOUDFLARE_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "RHYTHM_ASSETS_SOURCE_BUCKET",
    "RHYTHM_ASSETS_TARGET_BUCKET",
    "TUNETREES_VAULT_SOURCE_BUCKET",
    "TUNETREES_VAULT_TARGET_BUCKET",
  ],
  schema: [
    "DATABASE_URL",
    "SUPABASE_URL",
    "VITE_SUPABASE_URL",
    "GITHUB_STEP_SUMMARY",
  ],
  db: ["DATABASE_URL"],
  localCodegen: [
    "OOSYNC_DATABASE_URL",
    "OOSYNC_CODEGEN_CONFIG",
    "DATABASE_URL",
  ],
  stagingCodegen: ["PGMAX_PIPELINE", "OOSYNC_CODEGEN_CONFIG"],
  backup: [
    "RHIZOME_REPO_PATH",
    "RHIZOME_DB_BACKUP_SCHEMAS",
    "DATABASE_URL",
    "SUPABASE_ACCESS_TOKEN",
    "SUPABASE_DB_PASSWORD",
    "DOCKER_HOST",
  ],
  refresh: [
    "SOURCE_ENV",
    "TARGET_ENV",
    "PRODUCTION_DATABASE_URL",
    "STAGING_DATABASE_URL",
    "STAGING_INVITEES_JSON",
    "SUPABASE_URL",
    "PRODUCTION_SUPABASE_URL",
    "STAGING_WHITELIST_PATH",
    "STAGING_TEST_USER_PASSWORD",
    "ALICE_TEST_PASSWORD",
    "SUPABASE_SMTP_HOST",
    "STAGING_SMTP_SAFE_HOST_PATTERN",
  ],
  stagingSmoke: [...stagingSmoke, "GITHUB_STEP_SUMMARY"],
  productionSmoke: [
    "GITHUB_STEP_SUMMARY",
    "PRODUCTION_BASE_URL",
    "VITE_WORKER_URL",
    "VITE_SUPABASE_URL",
    "SUPABASE_URL",
    "VITE_SUPABASE_ANON_KEY",
  ],
  linked: ["SUPABASE_ACCESS_TOKEN", "SUPABASE_DB_PASSWORD", "DOCKER_HOST"],
  localDb: ["DOCKER_HOST"],
};

export function scopedEnv(scope, source = process.env) {
  if (!Object.hasOwn(scopes, scope))
    throw new Error("Unknown command environment");
  const env = toolEnv(scopes[scope], source);
  if (scope === "vite") {
    for (const key of Object.keys(source))
      if (key.startsWith("VITE_")) env[key] = source[key];
  }
  if (scope === "stagingCodegen") {
    if (!source.DATABASE_URL) throw new Error("Missing staging DATABASE_URL");
    env.OOSYNC_DATABASE_URL = source.DATABASE_URL;
  }
  return env;
}
