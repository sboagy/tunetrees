#!/usr/bin/env bash
# Only a verified public recipient may receive this job's one diagnostic bundle.
set -euo pipefail
umask 077
recipient_file=config/ci-diagnostics.agepub
if [[ ! -f $recipient_file ]] || ! grep -Eq '^age1[0-9a-z]{58}$' "$recipient_file"; then
  echo "Configure the public recipient per docs/development/ci-diagnostics.md." >&2
  exit 1
fi
recipient=$(< "$recipient_file")
[[ $recipient =~ ^age1[0-9a-z]{58}$ ]] || exit 1
if [[ ${1:-} == --check ]]; then
  age -r "$recipient" </dev/null >/dev/null
  exit
fi

[[ ${TT_CI_DIAGNOSTICS:-} == true ]] || exit 1
# Setup can fail before Playwright creates its output directories.
roots=()
for dir in blob-report test-results playwright-logs ci-diagnostics; do
  if [[ -L $dir || ( -e $dir && ! -d $dir ) ]]; then
    echo "Invalid diagnostic directory. No upload." >&2
    exit 1
  fi
  if [[ -d $dir ]]; then
    roots+=("$dir")
  fi
done
if (( ${#roots[@]} == 0 )); then
  echo "No diagnostic directories available. No upload." >&2
  exit 1
fi
out="${RUNNER_TEMP:?}/diagnostics.tar.gz.age"
partial=$(mktemp "${out}.XXXXXXXX")
trap 'rm -f "$partial"' EXIT
if ! tar -czf - "${roots[@]}" 2>/dev/null |
  age -r "$recipient" > "$partial" 2>/dev/null; then
  echo "Diagnostic archive or encryption failed. No upload." >&2
  exit 1
fi
[[ -s $partial ]]
mv "$partial" "$out"
