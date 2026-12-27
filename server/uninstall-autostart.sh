#!/usr/bin/env bash
set -euo pipefail

service_name='serverfilehub.service'
service_path='/etc/systemd/system/serverfilehub.service'
sudo systemctl disable --now "$service_name" 2>/dev/null || true
sudo rm -f "$service_path"
sudo systemctl daemon-reload
echo "Removed $service_name."
