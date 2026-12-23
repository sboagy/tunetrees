#!/usr/bin/env bash
# Coordinate optional local resets, fixture setup and Playwright reports.
set -euo pipefail

SHOW_REPORT=false
RESET_MODE="none"
RESET_ONLY=false

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"
PLAYWRIGHT="${REPO_ROOT}/node_modules/.bin/playwright"
SUPABASE_CLI="${REPO_ROOT}/node_modules/.bin/supabase"
ENV_FILE="${REPO_ROOT}/.env.local.template"
AUTH_DIR="${REPO_ROOT}/e2e/.auth"
DB_PORT="${DB_PORT:-54322}"
DB_URL="${DB_URL:-postgres://postgres:postgres@localhost:${DB_PORT}/postgres}"
DROP_PUBLIC_SQL_FILE="${REPO_ROOT}/sql_scripts/drop_public_non_extension_objects.sql"

usage() {
    cat <<EOF
Usage: $(basename "$0") [-r] [-R] [-f | -p] [-- playwright-args...]

Options:
  -r    Show Playwright HTML report after the run.
  -R    Run the selected reset and exit without starting E2E tests.
  -f    Do a full shared Supabase reset first.
        This wipes the shared local instance, including cubefsrs schemas/tables.
  -p    Do a TuneTrees-focused fresh-data reset first.
      This truncates auth.users (cascade) and removes all non-extension
      objects from the TuneTrees-owned public schema, then reseeds shared
      auth users and reapplies TuneTrees migrations/seeds.
  -h    Show this help.
EOF
}

has_rhizome_db_tools() {
    local dir_path="$1"
    [[ -f "${dir_path}/package.json" && -f "${dir_path}/scripts/postgres-tools.mjs" ]]
}

find_rhizome_repo() {
    if [[ -n "${RHIZOME_REPO_PATH:-}" ]]; then
        if ! has_rhizome_db_tools "${RHIZOME_REPO_PATH}"; then
            echo "Update RHIZOME_REPO_PATH to a checkout with credential-safe database tools." >&2
            return 1
        fi
        printf '%s\n' "${RHIZOME_REPO_PATH}"
        return 0
    fi

    local parent grandparent candidate worktrees_dir worktree_candidate
    parent="$(cd "${REPO_ROOT}/.." && pwd)"
    grandparent="$(cd "${REPO_ROOT}/../.." && pwd)"

    worktrees_dir="${grandparent}/rhizome.worktrees"
    if [[ -d "${worktrees_dir}" ]]; then
        shopt -s nullglob
        for worktree_candidate in "${worktrees_dir}"/*; do
            if has_rhizome_db_tools "${worktree_candidate}"; then
                printf '%s\n' "${worktree_candidate}"
                shopt -u nullglob
                return 0
            fi
        done
        shopt -u nullglob
    fi

    for candidate in "${parent}/rhizome" "${grandparent}/rhizome"; do
        if has_rhizome_db_tools "${candidate}"; then
            printf '%s\n' "${candidate}"
            return 0
        fi
    done

    echo "Unable to locate Rhizome with credential-safe database tools. Set RHIZOME_REPO_PATH to the rhizome repo root." >&2
    exit 1
}

pg() {
    DB_URL="${DB_URL}" node "${SCRIPT_DIR}/scripts/lib/postgres-tools.mjs" local "$@"
}

drop_public_schema_objects() {
        echo "==> Dropping non-extension objects in the public schema"
        pg -f "${DROP_PUBLIC_SQL_FILE}"
}

clear_tunetrees_migration_tracking() {
    local migration_versions=()
    local migration_file
    local version
    local versions_csv

    shopt -s nullglob
    for migration_file in "${REPO_ROOT}/supabase/migrations"/*.sql; do
        version="$(basename "${migration_file}" .sql)"
        version="${version%%_*}"
        migration_versions+=("'${version}'")
    done
    shopt -u nullglob

    if [[ "${#migration_versions[@]}" -eq 0 ]]; then
        return 0
    fi

    versions_csv="$(IFS=,; printf '%s' "${migration_versions[*]}")"
    echo "==> Clearing TuneTrees migration tracking"
    pg -c "DELETE FROM supabase_migrations.schema_migrations WHERE version IN (${versions_csv});"
}

reset_tunetrees_storage_artifacts() {
    echo "==> Resetting TuneTrees storage artifacts"
    pg <<'SQL'
DROP POLICY IF EXISTS "Users can upload their own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can update their own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete their own avatar" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can view avatars" ON storage.objects;
SQL
}

refresh_auth_state() {
    echo "==> Refreshing Playwright auth state"
    rm -rf "${AUTH_DIR}"
    FORCE_COLOR=1 op run --env-file="${ENV_FILE}" -- \
        "$PLAYWRIGHT" test --reporter=list e2e/setup/auth.setup.ts --project=setup
}

reapply_tunetrees_schema_and_seed() {
    local rhizome_repo="$1"

    echo "==> Reapplying TuneTrees migrations + seeds"
    (
        cd "${rhizome_repo}"
        ./scripts/db-push-local.sh --public-cleared "${REPO_ROOT}"
    )
}

run_full_supabase_reset() {
    local rhizome_repo
    rhizome_repo="$(find_rhizome_repo)"

    echo "==> Full shared Supabase reset via rhizome"
    echo "    WARNING: this wipes the shared local instance, including cubefsrs schemas/tables."

    (
        cd "${rhizome_repo}"
        "$SUPABASE_CLI" db reset --local
        bash ./scripts/seed-shared-auth-users-local.sh
    )

    reapply_tunetrees_schema_and_seed "${rhizome_repo}"

    refresh_auth_state
}

run_public_and_auth_reseed() {
    local rhizome_repo
    rhizome_repo="$(find_rhizome_repo)"

    echo "==> Truncating auth.users and rebuilding TuneTrees public schema"
    pg <<'SQL'
-- auth-owned tables can cascade into sequences this role does not own.
-- We only need to clear auth rows here, not renumber internal auth sequences.
TRUNCATE TABLE auth.users CASCADE;
SQL

    drop_public_schema_objects
    reset_tunetrees_storage_artifacts
    clear_tunetrees_migration_tracking

    echo "==> Reseeding shared auth users"
    (
        cd "${rhizome_repo}"
        bash ./scripts/seed-shared-auth-users-local.sh
    )

    reapply_tunetrees_schema_and_seed "${rhizome_repo}"

    refresh_auth_state
}

while getopts "rfpRh" opt; do
    case "$opt" in
        r) SHOW_REPORT=true ;;
        R) RESET_ONLY=true ;;
        f)
            if [[ "$RESET_MODE" != "none" ]]; then
                echo "Choose only one reset mode: -f or -p" >&2
                exit 1
            fi
            RESET_MODE="full"
            ;;
        p)
            if [[ "$RESET_MODE" != "none" ]]; then
                echo "Choose only one reset mode: -f or -p" >&2
                exit 1
            fi
            RESET_MODE="public"
            ;;
        h)
            usage
            exit 0
            ;;
        *) usage >&2; exit 1 ;;
    esac
done
shift $((OPTIND - 1))

# Check prerequisites before any reset can delete local data or saved sessions.
if [[ ! -x "$PLAYWRIGHT" ]]; then
    echo "Missing local Playwright CLI. Install TuneTrees dependencies first." >&2
    exit 1
fi
if [[ "$RESET_MODE" == "full" && ! -x "$SUPABASE_CLI" ]]; then
    echo "Missing local Supabase CLI. Install TuneTrees dependencies first." >&2
    exit 1
fi

mkdir -p logs

LOG_FILE="logs/test-e2e-chromium-both-html.log"
rm -f "$LOG_FILE"

case "$RESET_MODE" in
    full)
        run_full_supabase_reset
        ;;
    public)
        run_public_and_auth_reseed
        ;;
    none)
        if [[ "$RESET_ONLY" == true ]]; then
            echo "-R requires either -f or -p." >&2
            exit 1
        fi
        ;;
    *)
        echo "Invalid reset mode." >&2
        exit 1
        ;;
esac

if [[ "$RESET_ONLY" == true ]]; then
    echo "Reset completed. Skipping E2E tests."
    exit 0
fi

if [[ -n "${CODEX_SANDBOX:-}" && -z "${CI:-}" ]]; then
    # Playwright handles the proxy for its own HTTP requests. Enable Node's
    # proxy only in test workers via playwright.config.ts.
    unset NODE_USE_ENV_PROXY
    # Avoid conflicting lowercase settings inherited from a parent npm script.
    unset npm_config_offline npm_config_update_notifier
    export NPM_CONFIG_OFFLINE=true NPM_CONFIG_UPDATE_NOTIFIER=false
    # Playwright deletes its output directory before running. Keep existing
    # results intact and use a private parent for each sandboxed run.
    run_dir="$(mktemp -d "${TMPDIR:?Missing sandbox temporary directory}/tunetrees-e2e.XXXXXXXX")"
    export PLAYWRIGHT_HTML_OUTPUT_DIR="$run_dir/report" PLAYWRIGHT_HTML_OPEN=never
    set -- "$@" --output="$run_dir/results"
    echo "Playwright artifacts: $run_dir"
fi

SECONDS=0
npm run test:e2e:chromium:all:html -- "$@" 2>&1 | tee "$LOG_FILE"
# npm run test:e2e:chromium:html -- "$@" 2>&1 | tee "$LOG_FILE"
MINUTES=$(echo "scale=2; $SECONDS / 60" | bc)
echo "Test completed in ${MINUTES}m" | tee -a "$LOG_FILE"

echo "logs are in $LOG_FILE"

if [[ -n "${VSCODE_IPC_HOOK_CLI:-}" || "${TERM_PROGRAM:-}" == "vscode" ]] && command -v code >/dev/null 2>&1; then
    code --reuse-window "$LOG_FILE" >/dev/null 2>&1 || true
fi

if [[ "$SHOW_REPORT" == true ]]; then
    "$PLAYWRIGHT" show-report
fi
