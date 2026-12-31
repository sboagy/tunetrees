/**
 * Exercise development, schema, refresh and deployment commands with synthetic
 * values. Only executable stand-ins in the temporary directory are reachable.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { scopedEnv } from "./lib/tool-env.mjs";

const worker = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_JWT_SECRET: "synthetic-jwt",
  GOOGLE_CLIENT_SECRET: "synthetic-google",
  OOSYNC_CURSOR_SECRET: "synthetic-cursor",
  SUPABASE_SERVICE_ROLE_KEY: "synthetic-role",
};

function fixtureConnection(address, marker) {
  const url = new URL(address);
  url.password = marker;
  return url.href;
}

const connection = fixtureConnection(
  "postgresql://dbuser@db.stage.supabase.co:6543/stage?sslmode=require",
  "synthetic-stage@pw"
);

function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "credential-check-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync("worker/wrangler.toml", join(cwd, "wrangler.toml"));
  function stub(name, source) {
    writeFileSync(
      join(cwd, name),
      `#!${process.execPath}
const fs=require("node:fs");
const args=process.argv.slice(2);
const env=process.env;
const check=(ok)=>{if(!ok)process.exit(88)};
check(!JSON.stringify(args).includes("synthetic-"));
check(!env.UNRELATED_SECRET && !env.OP_SERVICE_ACCOUNT_TOKEN);
fs.appendFileSync("calls",JSON.stringify(args)+"\\n");
${source}
`,
      { mode: 0o755 }
    );
  }
  function run(script, args = [], env = {}) {
    const result = spawnSync(process.execPath, [resolve(script), ...args], {
      cwd,
      env: {
        PATH: cwd,
        UNRELATED_SECRET: "synthetic-extra",
        OP_SERVICE_ACCOUNT_TOKEN: "synthetic-op",
        ...env,
      },
      encoding: "utf8",
      timeout: 15000,
    });
    assert.ifError(result.error);
    const logs = result.stdout + result.stderr;
    assert.doesNotMatch(logs, /synthetic-|postgres(ql)?:\/\//i);
    return { status: result.status, logs };
  }
  const calls = () =>
    readFileSync(join(cwd, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { cwd, run, stub, calls };
}

for (const exit of [0, 7])
  test(`Worker dev declares only supplied settings and hides child output, exit ${exit}`, (t) => {
    const f = fixture(t);
    f.stub(
      "npx",
      `
    check(args[0]==="wrangler" && args[1]==="dev" && args.includes("--local"));
    check(!args.includes("--var") && !env.ALICE_TEST_PASSWORD);
    const config=fs.readFileSync(args[args.indexOf("--config")+1],"utf8");
    check(!config.includes("synthetic-") && !config.includes("localConnectionString ="));
    const names=JSON.parse(config.match(/^required = (.+)$/m)[1]);
    for(const [name,value] of Object.entries(${JSON.stringify(worker)}))check(env[name]===value && names.includes(name)===(name!=="SUPABASE_URL"));
    check(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE.includes("127.0.0.1:54322"));
    console.log(env.GOOGLE_CLIENT_SECRET);
    console.error(env.SUPABASE_JWT_SECRET);
    process.exit(${exit});
  `
    );
    const result = f.run("worker/scripts/run-wrangler-dev.mjs", ["--local"], {
      ...worker,
      ALICE_TEST_PASSWORD: "synthetic-test",
    });
    assert.equal(result.status, exit, result.logs);
    assert.match(result.logs, /exited pid=\d+ code=/);
    assert.equal(
      readdirSync(f.cwd).filter((file) => file.endsWith(".toml")).length,
      1
    );
  });

test("Worker dev accepts just the Vite URL without manufacturing secrets", (t) => {
  const f = fixture(t);
  f.stub(
    "npx",
    'check(env.SUPABASE_URL==="http://localhost:54321" && !env.GOOGLE_CLIENT_SECRET && !env.SUPABASE_JWT_SECRET);'
  );
  assert.equal(
    f.run("worker/scripts/run-wrangler-dev.mjs", [], {
      VITE_SUPABASE_URL: "http://localhost:54321",
    }).status,
    0
  );
});

for (const target of ["production", "staging"])
  test(`${target} deploy isolates each input and excludes database access`, (t) => {
    const f = fixture(t);
    f.stub(
      "npx",
      `
    check(env.CLOUDFLARE_API_TOKEN==="synthetic-cloud" && !env.DATABASE_URL);
    for (const name of Object.keys(${JSON.stringify(worker)})) check(!env[name]);
    const input=fs.readFileSync(0,"utf8");
    check(input===(${JSON.stringify(worker)}[args[3]]||""));
    console.error(input,env.CLOUDFLARE_API_TOKEN);
  `
    );
    const deployEnv = {
      ...worker,
      SUPABASE_URL: "https://stage.supabase.co",
      CLOUDFLARE_API_TOKEN: "synthetic-cloud",
      DATABASE_URL: connection,
    };
    assert.equal(scopedEnv(target, deployEnv).SUPABASE_JWT_SECRET, undefined);
    const result = f.run("worker/scripts/deploy.mjs", [target], deployEnv);
    assert.equal(result.status, 0, result.logs);
    const calls = f.calls();
    const expected = [
      "SUPABASE_SERVICE_ROLE_KEY",
      "OOSYNC_CURSOR_SECRET",
      "GOOGLE_CLIENT_SECRET",
    ];
    assert.deepEqual(
      calls.slice(0, -1).map((args) => args[3]),
      expected
    );
    for (const args of calls)
      assert.equal(args.includes("staging"), target === "staging");
    assert.equal(calls.at(-1)[1], "deploy");
  });

test("a failed secret upload fails closed without showing the value", (t) => {
  const f = fixture(t);
  f.stub("npx", 'console.error(fs.readFileSync(0,"utf8"));process.exit(5);');
  const result = f.run("worker/scripts/deploy.mjs", ["production"], worker);
  assert.equal(result.status, 1);
  assert.match(result.logs, /exit 5/);
  assert.equal(f.calls().length, 1);
});

test("staging dry run never uploads a secret", (t) => {
  const f = fixture(t);
  f.stub("npx", 'check(args.includes("--dry-run") && !args.includes("put"));');
  assert.equal(
    f.run("worker/scripts/deploy.mjs", ["staging", "--dry-run"], {
      SUPABASE_URL: "https://stage.supabase.co",
    }).status,
    0
  );
  assert.equal(f.calls().length, 1);
});

test("CI staging schema validation uses the selected database, never local fallback", (t) => {
  const f = fixture(t);
  f.stub(
    "tsx",
    `check(env.OOSYNC_DATABASE_URL===${JSON.stringify(connection)} && !env.DATABASE_URL && !env.PRODUCTION_DATABASE_URL && env.PGMAX_PIPELINE==="1");`
  );
  assert.equal(
    f.run(
      "scripts/run-with-env.mjs",
      [
        ".env.staging.template",
        "--scope=stagingCodegen",
        "--",
        "tsx",
        "schema.ts",
        "--check",
      ],
      {
        CI: "true",
        TUNETREES_LOADED_ENV: join(f.cwd, ".env.staging.template"),
        PGMAX_PIPELINE: "1",
        DATABASE_URL: connection,
        PRODUCTION_DATABASE_URL: "synthetic-prod",
      }
    ).status,
    0
  );
  assert.throws(() => scopedEnv("stagingCodegen", {}), /Missing staging/);
});

test("schema preflight refuses a mismatched project before opening a connection", (t) => {
  const f = fixture(t);
  const result = f.run(
    "scripts/run-supabase-schema-push.mjs",
    ["--env", "staging", "--preflight-only"],
    { DATABASE_URL: connection, SUPABASE_URL: "https://different.supabase.co" }
  );
  assert.equal(result.status, 1);
  assert.match(result.logs, /does not appear to target/);
});

for (const exit of [0, 6])
  test(`refresh isolates production reads from staging writes, exit ${exit}`, (t) => {
    const f = fixture(t);
    const expectedCa = resolve("config/supabase-prod-ca-2021.crt");
    const checkTls = `
    check(env.PGSSLMODE==="verify-full");
    check(env.PGSSLROOTCERT===${JSON.stringify(expectedCa)});
    check(fs.existsSync(env.PGSSLROOTCERT));
    `;
    writeFileSync(join(f.cwd, "allowed.json"), "[]");
    mkdirSync(join(f.cwd, "sql_scripts"));
    writeFileSync(join(f.cwd, "sql_scripts/seed_goal_configuration.sql"), "");
    f.stub(
      "pg_dump",
      String.raw`
    ${checkTls}
    check(env.PGPASSWORD==="synthetic-production" && env.PGHOST==="db.prod.supabase.co" && !env.STAGING_DATABASE_URL && !env.PRODUCTION_DATABASE_URL && !env.ALICE_TEST_PASSWORD);
    check(env.PGUSER==="tt_refresh_reader" && !env.STAGING_INVITEES_JSON);
    check(args[args.indexOf("-n")+1]==="public" && !args.includes("-t"));
    fs.writeFileSync(args[args.indexOf("--file")+1],"COPY public.user_profile (id, email) FROM stdin;\n00000000-0000-4000-8000-000000000001\tfixture@example.org\n\\.\n");
    console.error(env.PGPASSWORD);
  `
    );
    f.stub(
      "psql",
      `
    ${checkTls}
    const file=args[args.indexOf("--file")+1];
    check(!env.STAGING_INVITEES_JSON && !env.ALICE_TEST_PASSWORD && !env.STAGING_DATABASE_URL);
    if (file.endsWith("check_refresh_reader.sql")) {
      check(env.PGUSER==="tt_refresh_reader" && env.PGPASSWORD==="synthetic-production" && env.PGHOST==="db.prod.supabase.co");
      process.exit(0);
    }
    if (file.endsWith("combined.sql")) {
      const sql=fs.readFileSync(file,"utf8");
      check(args.includes("--single-transaction") && args.includes("--set=ON_ERROR_STOP=1"));
      check(sql.includes("INSERT INTO auth.users") && !sql.includes("COPY auth.users"));
      check(sql.includes("UPDATE public.user_profile") && sql.includes("Unexpected staging login state"));
      check(sql.includes("INSERT INTO auth.identities") && sql.includes("@staging.invalid"));
      check(!sql.includes("synthetic-") && !sql.includes("COMMIT;"));
    }
    check(env.PGPASSWORD==="synthetic-stage@pw" && env.PGPORT==="6543" && !env.PRODUCTION_DATABASE_URL && !env.DATABASE_URL && !env.ALICE_TEST_PASSWORD);
    console.log(env.PGPASSWORD);
    process.exit(${exit});
  `
    );
    const result = f.run("scripts/refresh-staging-db.mjs", [], {
      TMPDIR: f.cwd,
      SOURCE_ENV: "production",
      TARGET_ENV: "staging",
      STAGING_DATABASE_URL: connection,
      PRODUCTION_DATABASE_URL: fixtureConnection(
        "postgres://tt_refresh_reader@db.prod.supabase.co/prod?sslmode=require&sslrootcert=system",
        "synthetic-production"
      ),
      SUPABASE_URL: "https://stage.supabase.co",
      PRODUCTION_SUPABASE_URL: "https://prod.supabase.co",
      SUPABASE_SMTP_HOST: "smtp.invalid",
      STAGING_SMTP_SAFE_HOST_PATTERN: "^smtp[.]invalid$",
      STAGING_INVITEES_JSON: "[]",
      STAGING_WHITELIST_PATH: "allowed.json",
      ALICE_TEST_PASSWORD: "synthetic-alice",
    });
    assert.equal(result.status, exit === 0 ? 0 : 1, result.logs);
    const operations = f
      .calls()
      .map((args) => args[args.indexOf("--file") + 1].split("/").at(-1));
    const initial = [
      "check_refresh_reader.sql",
      "public.sql",
      "schema-preflight.sql",
    ];
    assert.deepEqual(
      operations,
      exit
        ? initial
        : [...initial, "combined.sql", "seed_goal_configuration.sql"]
    );
    if (exit) assert.match(result.logs, /psql, exit 6/);
  });
test("installed Wrangler resolves the declared local bindings without starting a Worker", (t) => {
  const f = fixture(t);
  const wrangler = resolve("worker/node_modules/wrangler");
  f.stub(
    "npx",
    `
    const {unstable_readConfig,unstable_getVarsForDev}=require(${JSON.stringify(wrangler)});
    const file=args[args.indexOf("--config")+1];
    const config=unstable_readConfig({config:file});
    const vars=unstable_getVarsForDev(file,[args[args.indexOf("--env-file")+1]],config.vars,undefined,true,config.secrets);
    check(vars.SUPABASE_URL.value===env.SUPABASE_URL && vars.SYNC_DIAGNOSTICS.value==="true");
    check(vars.GOOGLE_CLIENT_SECRET.type==="secret_text" && vars.GOOGLE_CLIENT_SECRET.value===env.GOOGLE_CLIENT_SECRET);
    check(!vars.PATH && !vars.CLOUDFLARE_API_TOKEN && !vars.OOSYNC_CURSOR_SECRET);
  `
  );
  const result = f.run("worker/scripts/run-wrangler-dev.mjs", ["--local"], {
    HOME: f.cwd,
    SYNC_DIAGNOSTICS: "true",
    SUPABASE_URL: worker.SUPABASE_URL,
    GOOGLE_CLIENT_SECRET: worker.GOOGLE_CLIENT_SECRET,
    CLOUDFLARE_API_TOKEN: "synthetic-token",
    WRANGLER_SEND_METRICS: "false",
  });
  assert.equal(result.status, 0, result.logs);
});

test("seed preview sends SQL through stdin and protects connection details", (t) => {
  const f = fixture(t);
  f.stub(
    "psql",
    `check(env.PGPASSWORD==="synthetic-stage@pw" && !env.DATABASE_URL);
    check(fs.readFileSync(0,"utf8").includes("ROLLBACK;"));
    console.error(env.PGPASSWORD);`
  );
  assert.equal(
    f.run("scripts/apply-genre-rhythm-seed.ts", ["--rollback"], {
      DATABASE_URL: connection,
    }).status,
    0
  );
  assert.equal(f.calls().length, 1);
});

test("misspelled read-only option is rejected before connecting", (t) => {
  const f = fixture(t);
  const result = f.run("scripts/run-supabase-schema-push.mjs", [
    "--env",
    "production",
    "--preflight-onl",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.logs, /Usage:/);
});

test("local template is resolved once and Vite receives only public values", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.cwd, ".env.local.template"), "");
  f.stub(
    "op",
    `check(args[0]==="run" && args[2]==="--" && !env.DATABASE_URL);
    const child=require("node:child_process").spawnSync(args[3],args.slice(4),{env:{...env,DATABASE_URL:"synthetic-db", VITE_PUBLIC:"yes",OP_SERVICE_ACCOUNT_TOKEN:"synthetic-op"},stdio:"inherit"});
    process.exit(child.status??1);`
  );
  f.stub("vite", 'check(!env.DATABASE_URL && env.VITE_PUBLIC==="yes");');
  const result = f.run(
    "scripts/run-with-env.mjs",
    [".env.local.template", "--scope=vite", "--", "vite"],
    { OP_SERVICE_ACCOUNT_TOKEN: undefined, UNRELATED_SECRET: undefined }
  );
  assert.equal(result.status, 0, result.logs);
  assert.equal(f.calls().length, 2);
});

test("auth reset stops before invoking legacy Rhizome", (t) => {
  const f = fixture(t);
  f.stub("bash", "process.exit(88);");
  const result = f.run("scripts/run-rhizome-auth-reset.mjs", ["--all"], {
    RHIZOME_REPO_PATH: f.cwd,
  });
  assert.equal(result.status, 1);
  assert.match(result.logs, /updated Rhizome/);
  assert.ok(!readdirSync(f.cwd).includes("calls"));
});

test("CI captures only selected Supabase fields and drops failure diagnostics", (t) => {
  const f = fixture(t);
  f.stub("supabase", 'console.error("synthetic-status");process.exit(2);');
  const result = f.run(
    "scripts/bootstrap-ci-env.mjs",
    [".env.local.template", "--local-status"],
    { GITHUB_ENV: join(f.cwd, "job-env") }
  );
  assert.equal(result.status, 1);
  assert.match(result.logs, /Could not read local Supabase status/);
});

function migrationFixture(t, rows, allowSetup = false) {
  const f = fixture(t);
  const dir = join(f.cwd, "supabase/migrations");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "20261111101010_example.sql"), "");
  const script = join(f.cwd, "preflight.mjs");
  copyFileSync("scripts/run-supabase-schema-push.mjs", script);
  const mock = join(f.cwd, "node_modules/postgres");
  mkdirSync(mock, { recursive: true });
  writeFileSync(
    join(mock, "index.js"),
    `module.exports=function(connection,options){
    if(connection!==process.env.DATABASE_URL || options.prepare!==false)process.exit(88);
    async function sql(parts){
      const query=parts[0].trim();
      if(query.startsWith("SELECT to_regclass"))return [{name:"history"}];
      if(query.startsWith("SELECT version, name"))return ${JSON.stringify(rows)};
      if(${allowSetup} && /^(CREATE SCHEMA|CREATE TABLE|ALTER TABLE)/.test(query))return [];
      process.exit(88);
    }
    sql.unsafe=async()=>process.exit(88);
    sql.end=async()=>{};
    return sql;
  };`
  );
  return { f, script };
}

test("read-only migration check compares versions without writing or invoking a CLI", (t) => {
  const { f, script } = migrationFixture(t, [{ version: "20251010101010" }]);
  const summary = join(f.cwd, "summary");
  const result = f.run(script, ["--env", "staging", "--preflight-only"], {
    DATABASE_URL: connection,
    SUPABASE_URL: "https://stage.supabase.co",
    GITHUB_STEP_SUMMARY: summary,
  });
  assert.equal(result.status, 0, result.logs);
  assert.match(result.logs, /Pending: 20261111101010/);
  assert.match(result.logs, /Remote only: 20251010101010/);
  const report = readFileSync(summary, "utf8");
  assert.doesNotMatch(report, /synthetic-|postgresql:\/\//);
  assert.match(report, /preflight only/);
});

const stagedHistory = [
  { version: "20261111101010", name: "example" },
  { version: "20260315000001", name: "cubefsrs_schema" },
  { version: "20260323000002", name: "enable_incremental_sync" },
  { version: "20260707120000", name: "enable_anonymous_sign_ins" },
];

test("staging recognizes reviewed migration pairs without replaying them", (t) => {
  const { f, script } = migrationFixture(t, stagedHistory, true);
  const result = f.run(
    script,
    ["--env", "staging", "--require-known-history"],
    {
      DATABASE_URL: connection,
      SUPABASE_URL: "https://stage.supabase.co",
    }
  );
  assert.equal(result.status, 0, result.logs);
  assert.match(result.logs, /Pending: none/);
  assert.match(result.logs, /Remote only: none/);
  assert.match(
    result.logs,
    /Reviewed staging history: 20260315000001, 20260323000002, 20260707120000/
  );
});

for (const row of [
  { version: "20260315000001", name: "enable_incremental_sync" },
  { version: "20260323000002", name: null },
  { version: "20260707120000", name: "synthetic-wrong" },
  { version: "20261223112345", name: "cubefsrs_schema" },
]) {
  test(`reject unreviewed staging history ${row.version} before writes`, (t) => {
    const { f, script } = migrationFixture(t, [row]);
    const result = f.run(
      script,
      ["--env", "staging", "--require-known-history"],
      {
        DATABASE_URL: connection,
        SUPABASE_URL: "https://stage.supabase.co",
      }
    );
    assert.equal(result.status, 1, result.logs);
    assert.ok(result.logs.includes(`Remote only: ${row.version}`));
    assert.match(result.logs, /Reconcile remote-only/);
  });
}

test("staging smoke resolves and masks only the required staging fields", (t) => {
  const f = fixture(t);
  const template = ".env.staging.template";
  const path = join(f.cwd, template);
  const contents = readFileSync(template, "utf8");
  writeFileSync(path, contents);
  // Unlike the downstream command stubs, the vault reader needs its token.
  writeFileSync(
    join(f.cwd, "op"),
    `#!${process.execPath}
const [command, ref] = process.argv.slice(2);
if (command !== "read" || process.env.OP_SERVICE_ACCOUNT_TOKEN !== "synthetic-op"
    || process.env.UNRELATED_SECRET) process.exit(88);
require("node:fs").appendFileSync("calls", JSON.stringify(ref) + "\\n");
console.log("fixture-" + ref.split("/").at(-1));
`,
    { mode: 0o700 }
  );
  const job = join(f.cwd, "job-env");
  const run = () =>
    f.run("scripts/bootstrap-ci-env.mjs", [template, "--staging-smoke"], {
      GITHUB_ENV: job,
    });
  const result = run();
  assert.equal(result.status, 0, result.logs);
  const root = "op://TuneTrees-Staging/shared-staging/";
  const expected = [
    "Supabase/SUPABASE_URL",
    "Supabase/VITE_SUPABASE_ANON_KEY",
    "Test/ALICE_TEST_PASSWORD",
    "Vite/VITE_WORKER_URL_TUNETREES",
  ].map((field) => root + field);
  assert.deepEqual(f.calls().sort(), expected);
  const output = readFileSync(job, "utf8");
  assert.deepEqual(
    Array.from(output.matchAll(/^(\w+)<</gm), (match) => match[1]).sort(),
    [
      "ALICE_TEST_PASSWORD",
      "STAGING_BASE_URL",
      "SUPABASE_URL",
      "TUNETREES_LOADED_ENV",
      "VITE_SUPABASE_ANON_KEY",
      "VITE_SUPABASE_URL",
      "VITE_WORKER_URL",
    ]
  );
  for (const ref of expected) {
    const value = `fixture-${ref.split("/").at(-1)}`;
    assert.ok(output.includes(value));
    assert.ok(result.logs.includes(`::add-mask::${value}\n`));
  }
  writeFileSync(path, contents.replaceAll(root, "op://other/staging/"));
  const rejected = run();
  assert.equal(rejected.status, 1);
  assert.match(rejected.logs, /Unexpected staging vault reference/);
  assert.deepEqual(f.calls().sort(), expected);
});

test("local CI registers masks without exporting unrelated Supabase settings", (t) => {
  const f = fixture(t);
  f.stub(
    "supabase",
    `console.log(JSON.stringify({API_URL:"http://localhost:54321",JWT_SECRET:"fixture-jwt",SERVICE_ROLE_KEY:"fixture-role",ANON_KEY:"public",DB_URL:"synthetic-db"}));`
  );
  const job = join(f.cwd, "job-env");
  const result = f.run(
    "scripts/bootstrap-ci-env.mjs",
    [".env.local.template", "--local-status"],
    { GITHUB_ENV: job }
  );
  assert.equal(result.status, 0, result.logs);
  assert.equal(
    result.logs.trim(),
    "::add-mask::fixture-jwt\n::add-mask::fixture-role"
  );
  const output = readFileSync(job, "utf8");
  assert.doesNotMatch(output, /synthetic-|DB_URL/);
  assert.match(output, /SUPABASE_JWT_SECRET<</);
  assert.match(output, /SUPABASE_SERVICE_ROLE_KEY<</);
});
