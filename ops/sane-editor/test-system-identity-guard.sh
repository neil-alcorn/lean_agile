#!/usr/bin/env bash
set -euo pipefail

# Run just the guard, without calling sudo or creating a systemd unit.
script="$(dirname -- "${BASH_SOURCE[0]}")/check-system-identity.sh"
guard=$(sed -n '/^trap cleanup EXIT$/,/^chmod /p' "$script" | sed '1d;$d')
[[ -n $guard ]]
scratch=$(mktemp -d)
trap 'rmdir -- "$scratch"' EXIT

for lookup_status in 0 2 3; do
  status=0
  output=$(bash -euc '
    unit_file=$1/nonexistent-unit
    state=synthetic-identity
    simulated_getent_status=$2
    getent() { return "$simulated_getent_status"; }
  '"$guard"$'\n:' bash "$scratch" "$lookup_status" 2>&1) || status=$?

  if (( lookup_status == 2 )); then
    expected=0
  else
    expected=1
  fi
  if (( status != expected )); then
    echo "Identity lookup $lookup_status: expected preflight exit $expected, got $status" >&2
    printf '%s\n' "$output" >&2
    exit 1
  fi
done
echo "Existing, missing and failed identity lookups passed."
