# Connecting Cursor (and other clients) to Nexus MCP

Nexus speaks the same MCP protocol Cursor expects. You can attach **either** the HTTP transport (recommended when Nexus runs on an LXC or workstation reachable over TLS) **or** stdio (recommended for local-only development on your laptop).

## Prerequisites

1. Nexus built and configured: `npm install && npm run build`, copy `.env.example` to `.env`, set at least one client token (e.g. `NATHAN_TOKEN`).
2. `nexus.config.yaml` lists that client under `clients:` with a `role` whose `modules` include the tools you need (e.g. `mcp-*` for bridged MCPs).

## Option A — HTTP / Streamable HTTP (production-style)

When `NEXUS_TRANSPORT=http` (default), Nexus listens on `NEXUS_HOST`:`NEXUS_PORT` (default `0.0.0.0:3100`).

1. Ensure Cursor can reach the host (LAN, VPN, Cloudflare Tunnel, etc.).
2. In Cursor: **Settings → MCP → Add server** (wording may vary by version). Use a config similar to:

```json
{
  "mcpServers": {
    "nexus": {
      "url": "https://nexus.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_CLIENT_TOKEN_HERE"
      }
    }
  }
}
```

Use the **Streamable HTTP** URL (`/mcp`), not the legacy SSE path, unless your Cursor build only supports SSE.

3. Reload MCP / restart Cursor. Run `system.ping` or `system.list_tools` from the agent to verify.

### Operator dashboard

With HTTP transport, open `http://<host>:<port>/dashboard` in a browser. Paste the same bearer token and use **Refresh** to browse tools, clients, configured MCP bridges, and (admins only) submit feature requests.

## Option B — stdio (local dev on your machine)

1. In `.env`, keep `NEXUS_TRANSPORT=http` for the long-running server **or** use a dedicated terminal with stdio only:

```powershell
$env:NEXUS_TRANSPORT="stdio"
npx tsx src/server.ts
```

2. Cursor MCP config example:

```json
{
  "mcpServers": {
    "nexus-local": {
      "command": "node",
      "args": ["X:/nexus-mcp/dist/src/server.js"],
      "cwd": "X:/nexus-mcp",
      "env": {
        "NEXUS_TRANSPORT": "stdio",
        "NATHAN_TOKEN": "same-token-as-in-env-file"
      }
    }
  }
}
```

The stdio transport picks the **first admin client** from `nexus.config.yaml` for tool visibility, or falls back to a synthetic `stdio-local` admin if misconfigured.

## Proxmox env mapping (from external onboarding scripts)

If another repo prints `PROXMOX_HOST`, `PROXMOX_PORT`, `PROXMOX_USER`, `PROXMOX_TOKEN_NAME`, `PROXMOX_TOKEN_VALUE`, map them to Nexus `.env` as:

| External | Nexus `.env` |
|----------|----------------|
| `https://` + `PROXMOX_HOST` + `:` + `PROXMOX_PORT` | `PROXMOX_BASE_URL` |
| `PROXMOX_USER` + `!` + `PROXMOX_TOKEN_NAME` (e.g. `root@pam!nathan-devin`) | `PROXMOX_TOKEN_ID` |
| `PROXMOX_TOKEN_VALUE` | `PROXMOX_TOKEN_SECRET` |

## Aggregating other MCPs (`mcp-bridge`)

See `modules/mcp-bridge/README.md`. Edit `modules/mcp-bridge/config.yaml`, add `mcp-bridge` to `modules.enabled`, restart Nexus. Grant roles `mcp-*` (wildcard) or specific `mcp-your-id` modules in `nexus.config.yaml`.

## Security reminders

- Never commit `.env` or real tokens.
- Prefer TLS in front of HTTP MCP (Cloudflare Tunnel, reverse proxy).
- Bridged MCPs inherit Nexus trust boundaries — only connect upstreams you control or explicitly trust.
