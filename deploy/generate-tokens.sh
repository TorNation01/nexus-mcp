#!/usr/bin/env bash
set -euo pipefail

cat <<EOF
# Generated client tokens for nexus-mcp .env
# $(date -u +%Y-%m-%dT%H:%M:%SZ)

NATHAN_TOKEN=$(openssl rand -hex 32)
HERMES_TOKEN=$(openssl rand -hex 32)
SENTINEL_TOKEN=$(openssl rand -hex 32)
ATLAS_TOKEN=$(openssl rand -hex 32)
ARES_TOKEN=$(openssl rand -hex 32)
EVEI_TOKEN=$(openssl rand -hex 32)
EOF
