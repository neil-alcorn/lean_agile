#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ $EUID == 0 && $# == 1 ]] || {
  echo "Usage: sudo bash check-system-identity.sh /path/to/reviewed/review-app" >&2
  exit 2
}
source_app=$(realpath -- "$1")
template="$(dirname -- "${BASH_SOURCE[0]}")/sane-editor@.service"
[[ -f "$source_app/server.js" && -d "$source_app/node_modules" && -f "$template" ]]
port=18763
[[ -z $(ss -H -ltn "sport = :$port") ]]
root=$(mktemp -d /srv/sane-editor-wave3.XXXXXXXX)
[[ "$root" =~ ^/srv/sane-editor-wave3\.[[:alnum:]]{8}$ ]]
suffix=${root##*.}
instance=wave3${suffix,,}
state="sane-editor-$instance"
unit="sane-editor@$instance.service"
unit_file="/run/systemd/system/$unit"
installed=0
cleanup() {
  if (( installed )); then
    systemctl stop "$unit" || :
    systemctl reset-failed "$unit" 2>/dev/null || :
    rm -f -- "$unit_file" "$unit_file.d/90-synthetic.conf"
    rmdir -- "$unit_file.d"
    systemctl daemon-reload
    rm -rf -- "/var/lib/private/$state"
    rm -f -- "/var/lib/$state"
  fi
  rm -rf -- "$root"
  [[ -z $(ss -H -ltn "sport = :$port") ]]
}
trap cleanup EXIT
[[ ! -e "$unit_file" && ! -e "$unit_file.d" && ! -e "/var/lib/private/$state" && ! -L "/var/lib/$state" ]]
lookup_status=0
getent passwd "$state" >/dev/null || lookup_status=$?
# getent returns 2 when the requested account does not exist.
if (( lookup_status != 2 )); then
  echo "Cannot confirm that the synthetic identity $state is unused (getent status $lookup_status)." >&2
  exit 1
fi

chmod 0755 "$root"
install -d -m 0755 "$root/app"
cp -a -- "$source_app/server.js" "$source_app/lib" "$source_app/public" "$source_app/node_modules" "$root/app"
chown -R root:root "$root/app"
chmod -R a+rX,go-w "$root/app"
cat > "$root/synthetic.env" <<'ENV'
SANE_ACCESS_ISSUER=https://sane-rehearsal.cloudflareaccess.com
SANE_ACCESS_AUDIENCE=sane-service-rehearsal
SANE_EDITOR_ORIGIN=https://editor.example.test
SANE_AUTHOR_EMAIL=author@example.test
SANE_EDITOR_EMAILS=reviewer@example.test
ENV
install -d -m 0755 "$unit_file.d"
installed=1
install -m 0644 "$template" "$unit_file"
cat > "$unit_file.d/90-synthetic.conf" <<CONF
[Service]
WorkingDirectory=$root/app
EnvironmentFile=
EnvironmentFile=$root/synthetic.env
Environment=PORT=$port
IPAddressDeny=any
IPAddressAllow=localhost
CONF
systemd-analyze verify "$unit_file"
systemctl daemon-reload
systemctl start "$unit"
url="http://127.0.0.1:$port"
for attempt in {1..50}; do
  if curl -fsS --max-time 1 "$url/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.2
done
curl -fsS --max-time 1 "$url/api/health" >/dev/null
pid=$(systemctl show "$unit" --property=MainPID --value)
uid=$(ps -o uid= -p "$pid" | tr -d ' ')
[[ "$uid" =~ ^[1-9][0-9]+$ && "$uid" != "${SUDO_UID:-0}" ]]
[[ $(systemctl show "$unit" --property=DynamicUser --value) == yes ]]
[[ $(systemctl show "$unit" --property=ProtectSystem --value) == strict ]]
[[ $(systemctl show "$unit" --property=NoNewPrivileges --value) == yes ]]
[[ $(ss -H -ltn "sport = :$port" | awk '{print $4}') == "127.0.0.1:$port" ]]
[[ $(stat -c '%a' "/var/lib/private/$state") == 700 ]]
[[ $(stat -c '%a' "/var/lib/private/$state/chapter-state") == 700 ]]
[[ $(stat -c '%a' "/var/lib/private/$state/chapter-state/recovery-scope.key") == 600 ]]
[[ $(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' "$url/api/chapters") == 401 ]]
echo "Dedicated DynamicUser, system sandbox, private state and signed-out denial passed."
