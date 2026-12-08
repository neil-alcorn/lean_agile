#!/usr/bin/env bash
set -euo pipefail
umask 077

# Test the actual lifecycle and recovery with the SSH user's systemd manager.
# The production template is checked separately because DynamicUser needs the system manager.
root=$(realpath -- "$(dirname -- "${BASH_SOURCE[0]}")")
[[ "$root" =~ ^/var/tmp/sane-editor-wave3\.[[:alnum:]]{8}$ ]]
app="$root/app/review-app"
[[ -f "$app/server.js" && -f "$app/package-lock.json" ]]
state="$root/state"
unit="sane-editor-wave3-${root##*.}.service"
unit_dir="${XDG_RUNTIME_DIR:?}/systemd/user"
unit_file="$unit_dir/$unit"
port=18763
url="http://127.0.0.1:$port"
installed=0
cleanup() {
  if (( installed )); then
    systemctl --user stop "$unit" || :
    systemctl --user reset-failed "$unit" 2>/dev/null || :
    rm -f -- "$unit_file"
    systemctl --user daemon-reload
    if ss -H -ltn "sport = :$port" | grep -q .; then
      echo "The rehearsal listener still exists." >&2
      return 1
    fi
    echo "Rehearsal unit and listener removed."
  fi
}
trap cleanup EXIT

if ss -H -ltn "sport = :$port" | grep -q .; then
  echo "Rehearsal port already in use." >&2
  exit 1
fi
[[ ! -e "$state" && ! -e "$unit_file" ]]

node "$root/fixture.cjs" prepare "$root"
(
  cd "$app"
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
)
mkdir -m 0700 -- "$state"
cp -a -- "$root/seed/book" "$state/book"
cat > "$root/$unit" <<UNIT
[Unit]
Description=Sane Editing Desk Wave 3 synthetic rehearsal

[Service]
Type=exec
WorkingDirectory=$app
Environment=SANE_EDITOR_MODE=hosted
Environment=SANE_EDITOR_DATA_DIR=$state
Environment=SANE_ACCESS_ISSUER=https://sane-rehearsal.cloudflareaccess.com
Environment=SANE_ACCESS_AUDIENCE=sane-service-rehearsal
Environment=SANE_EDITOR_ORIGIN=https://editor.example.test
Environment=SANE_AUTHOR_EMAIL=author@example.test
Environment=SANE_EDITOR_EMAILS=reviewer@example.test
Environment=PORT=$port
Environment=NODE_OPTIONS=--require=$root/access-fixture.cjs
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=3s
TimeoutStopSec=15s
NoNewPrivileges=yes
UMask=0077
UNIT

systemd-analyze verify "$root/sane-editor@.service"
systemd-analyze --user verify "$root/$unit"
mkdir -p -- "$unit_dir"
install -m 0600 -- "$root/$unit" "$unit_file"
installed=1
systemctl --user daemon-reload

wait_ready() {
  for i in {1..50}; do
    if curl -fsS --max-time 1 "$url/api/health" >/dev/null 2>&1; then return; fi
    sleep 0.2
  done
  systemctl --user status "$unit" --no-pager >&2 || :
  return 1
}
start() {
  systemctl --user start "$unit"
  wait_ready
}
stop() {
  systemctl --user stop "$unit"
}
check() {
  node "$root/fixture.cjs" "$1" "$root" "$url" "$2"
}

start
pid=$(systemctl --user show "$unit" --property=MainPID --value)
[[ $(ps -o uid= -p "$pid" | tr -d ' ') == "$(id -u)" && "$(id -u)" != 0 ]]
[[ $(systemctl --user show "$unit" --property=NoNewPrivileges --value) == yes ]]
[[ $(ss -H -ltn "sport = :$port" | awk '{print $4}') == "127.0.0.1:$port" ]]
[[ $(stat -c '%a' "$state") == 700 ]]
[[ $(stat -c '%a' "$state/chapter-state") == 700 ]]
[[ $(stat -c '%a' "$state/chapter-state/recovery-scope.key") == 600 ]]
echo "Non-root process, no new privileges, private state and loopback bind: passed"
check check seed
check save baseline-note
systemctl --user restart "$unit"
wait_ready
[[ "$pid" != "$(systemctl --user show "$unit" --property=MainPID --value)" ]]
check check baseline-note
stop
cp -a -- "$state" "$root/backup"
[[ $(stat -c '%a' "$root/backup") == 700 ]]

start
check save changed-note
stop
mv -T -- "$state" "$root/state-changed"
cp -a -- "$root/backup" "$state"
start
check check baseline-note
stop
mv -T -- "$state" "$root/state-restored"
mv -T -- "$root/state-changed" "$state"
start
check check changed-note
stop
cleanup
installed=0
echo "Rehearsal passed: start, restart, save, backup, restore and rollback."
