#!/usr/bin/env bash
set -euo pipefail

NEXUS_DIR="/opt/nexus-mcp"
NEXUS_USER="nexus"
NODE_MAJOR="20"

if [[ "$EUID" -ne 0 ]]; then
  echo "run as root (sudo)" >&2
  exit 1
fi

echo "==> ensuring system packages"
apt-get update
apt-get install -y curl ca-certificates gnupg git

if ! command -v node >/dev/null 2>&1 || ! node --version | grep -q "^v${NODE_MAJOR}\."; then
  echo "==> installing Node.js ${NODE_MAJOR} LTS"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi

echo "==> creating service user"
if ! id "$NEXUS_USER" >/dev/null 2>&1; then
  useradd --system --shell /usr/sbin/nologin --home "$NEXUS_DIR" "$NEXUS_USER"
fi

echo "==> ensuring install directory"
mkdir -p "$NEXUS_DIR"
mkdir -p "$NEXUS_DIR/logs"
chown -R "$NEXUS_USER:$NEXUS_USER" "$NEXUS_DIR"

if [[ ! -f "$NEXUS_DIR/package.json" ]]; then
  echo "==> $NEXUS_DIR is empty"
  echo "    Clone or rsync the repo there and re-run this script."
  echo "    Example: sudo -u $NEXUS_USER git clone https://github.com/anakatech/nexus-mcp.git $NEXUS_DIR"
  exit 1
fi

echo "==> installing dependencies"
sudo -u "$NEXUS_USER" bash -lc "cd '$NEXUS_DIR' && npm ci --omit=dev=false"

echo "==> building"
sudo -u "$NEXUS_USER" bash -lc "cd '$NEXUS_DIR' && npm run build"

if [[ ! -f "$NEXUS_DIR/.env" ]]; then
  echo "==> seeding .env from .env.example"
  cp "$NEXUS_DIR/.env.example" "$NEXUS_DIR/.env"
  chown "$NEXUS_USER:$NEXUS_USER" "$NEXUS_DIR/.env"
  chmod 600 "$NEXUS_DIR/.env"
  echo "    EDIT $NEXUS_DIR/.env BEFORE STARTING THE SERVICE."
fi

echo "==> installing systemd unit"
install -m 644 "$NEXUS_DIR/deploy/nexus-mcp.service" /etc/systemd/system/nexus-mcp.service
systemctl daemon-reload
systemctl enable nexus-mcp.service

echo "==> done"
echo
echo "Next steps:"
echo "  1. Edit $NEXUS_DIR/.env (set client tokens at minimum)"
echo "  2. Edit $NEXUS_DIR/nexus.config.yaml if needed"
echo "  3. systemctl start nexus-mcp"
echo "  4. systemctl status nexus-mcp"
echo "  5. journalctl -u nexus-mcp -f"
echo "  6. curl http://localhost:3100/health"
