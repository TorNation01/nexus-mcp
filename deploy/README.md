# Nexus MCP — Deployment

Production deployment to Proxmox LXC. The repo runs unchanged on Linux + Node 20.

## 1. Provision the LXC

On the Proxmox host:

- Template: `ubuntu-24.04-standard`
- Resources: 1 vCPU, 1 GB RAM, 8 GB disk
- Network: bridged on the LAN, static IP (e.g. `192.168.1.50`)
- Hostname: `nexus-mcp`
- Mount the Docker socket if you plan to enable the `docker` module:
  ```
  mp0: /var/run/docker.sock,mp=/var/run/docker.sock
  ```

## 2. Install

SSH into the LXC, then:

```bash
sudo apt-get update && sudo apt-get install -y git
sudo mkdir -p /opt/nexus-mcp
sudo chown $USER:$USER /opt/nexus-mcp
git clone https://github.com/anakatech/nexus-mcp /opt/nexus-mcp
cd /opt/nexus-mcp
sudo bash deploy/install.sh
```

`install.sh` will:

1. Install Node 20 LTS (NodeSource)
2. Create the `nexus` system user
3. `npm ci && npm run build`
4. Seed `.env` from `.env.example`
5. Install the systemd unit and `enable` it (does not start)

## 3. Configure

Edit `/opt/nexus-mcp/.env` (mode 600). At minimum, set:

```
NEXUS_PORT=3100
NATHAN_TOKEN=<32+ char random>
HERMES_TOKEN=<32+ char random>
SENTINEL_TOKEN=<32+ char random>
ATLAS_TOKEN=<32+ char random>
ARES_TOKEN=<32+ char random>
EVEI_TOKEN=<32+ char random>
```

Generate tokens with `openssl rand -hex 32`.

Edit `/opt/nexus-mcp/nexus.config.yaml` if you want to change client roles or rate limits.

## 4. Start

```bash
sudo systemctl start nexus-mcp
sudo systemctl status nexus-mcp
sudo journalctl -u nexus-mcp -f
curl http://localhost:3100/health
```

You should see `{"ok":true,"uptimeSec":...,"modules":[{"name":"system",...}]}`.

## 5. Cloudflare Tunnel (for remote agents like Ares)

Install cloudflared on the LXC:

```bash
curl -fsSL https://pkg.cloudflare.com/install.sh | sudo bash
sudo apt-get install -y cloudflared
```

Authenticate and create the tunnel:

```bash
cloudflared tunnel login
cloudflared tunnel create nexus
# Copy the printed tunnel ID and credentials path into deploy/cloudflared/config.yaml
sudo mkdir -p /etc/cloudflared
sudo cp deploy/cloudflared/config.yaml /etc/cloudflared/config.yml
sudo cp ~/.cloudflared/<tunnel-id>.json /etc/cloudflared/
cloudflared tunnel route dns nexus nexus.anakatech.llc
sudo cloudflared service install
```

Verify:

```bash
curl https://nexus.anakatech.llc/health
```

## 6. Connecting clients

| Client | URL | Header |
|--------|-----|--------|
| Local agent | `http://192.168.1.50:3100/mcp` | `Authorization: Bearer <token>` |
| Remote agent (Ares) | `https://nexus.anakatech.llc/mcp` | `Authorization: Bearer <token>` |
| Claude Code | (stdio) | `cd /opt/nexus-mcp && NEXUS_TRANSPORT=stdio node dist/src/server.js` |

## 7. Updating

```bash
cd /opt/nexus-mcp
sudo -u nexus git pull
sudo -u nexus npm ci
sudo -u nexus npm run build
sudo systemctl restart nexus-mcp
```

## 8. Reload config without restart

```bash
sudo systemctl kill -s SIGHUP nexus-mcp
```

This re-reads `.env` and `nexus.config.yaml`. Tokens, roles, and rate limits update live. New modules still require a restart.

## 9. Logs

```bash
sudo journalctl -u nexus-mcp -f                # follow
sudo journalctl -u nexus-mcp --since="1h ago"  # recent
sudo journalctl -u nexus-mcp -p err            # errors only
```

Logs are structured JSON (pino). Pipe through `jq` for pretty output:

```bash
sudo journalctl -u nexus-mcp -f -o cat | jq -r '.msg + " " + (.module // "")'
```
