#!/usr/bin/env bash
set -euo pipefail

server_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
node_path="$(command -v node || true)"
service_user="$(id -un)"
service_name='serverfilehub.service'
service_path='/etc/systemd/system/serverfilehub.service'

if [[ -z "$node_path" ]]; then
  echo 'Node.js was not found in PATH.' >&2
  exit 1
fi
if [[ ! -f "$server_dir/.env" ]]; then
  echo "Server .env not found: $server_dir/.env" >&2
  exit 1
fi
"$node_path" "$server_dir/src/supervisor.js" --check
if ! systemctl is-active --quiet "$service_name"; then
  "$node_path" "$server_dir/src/supervisor.js" --check-port
fi

temporary_dir="$(mktemp -d)"
temporary_unit="$temporary_dir/$service_name"
trap 'rm -f -- "$temporary_unit"; rmdir -- "$temporary_dir"' EXIT

# WorkingDirectory is a literal path. ExecStart uses systemd's argument parser.
working_directory="${server_dir//%/%%}"
quote_argument() {
  local value="${1//%/%%}"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "$value"
}

cat > "$temporary_unit" <<EOF
[Unit]
Description=ServerFileHub server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$service_user
WorkingDirectory=$working_directory
ExecStart=:$(quote_argument "$node_path") $(quote_argument "$server_dir/src/supervisor.js")
Restart=always
RestartSec=5
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
EOF

systemd-analyze verify "$temporary_unit"
sudo install -m 0644 "$temporary_unit" "$service_path"
sudo systemctl daemon-reload
sudo systemctl enable "$service_name"
sudo systemctl restart "$service_name"
sudo systemctl is-active --quiet "$service_name"
echo "Enabled $service_name for user $service_user."
echo 'Logs: journalctl -u serverfilehub.service -f'
