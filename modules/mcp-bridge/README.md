# mcp-bridge

**Aggregate external MCP servers** into Nexus: at startup the module connects to each configured upstream MCP (stdio subprocess, Streamable HTTP, or legacy SSE), lists its tools, and registers each tool under the name `mcp-{id}.{sanitizedOriginalTool}` with RBAC module `mcp-{id}`.

## Why

- One Nexus endpoint for Cursor / agents while still using community or vendor MCPs.
- Same bearer-token auth, rate limits, and role model as native modules.
- Upstream tools appear in `system.list_tools` like any other tool.

## Security

- Upstream MCPs run **inside the Nexus process tree** (stdio) or with Nexus credentials (HTTP). Only bridge MCPs you trust.
- Child tool arguments are accepted with a passthrough schema; validate sensitive workflows in the upstream server.

## Configuration

`config.yaml`:

| Field | Description |
|-------|-------------|
| `enabled` | Master switch |
| `servers` | List of upstream definitions |

Each server:

| Field | Required | Description |
|-------|----------|-------------|
| `id` | yes | Stable id; slug becomes `mcp-{slug}` for RBAC (use `a-z0-9-`) |
| `enabled` | no | Default `true` |
| `transport` | yes | `stdio` \| `streamableHttp` \| `sse` |

**stdio:** `command`, optional `args`, `cwd`, `env`.

**streamableHttp / sse:** `url` (full URL to MCP endpoint), optional `bearerToken` (or `${ENV_VAR}` resolved from `.env`).

## RBAC

Grant roles access to all bridged MCPs with a prefix wildcard in `nexus.config.yaml`:

```yaml
roles:
  agent:
    modules:
      - system
      - mcp-*
```

Or list a single bridge: `mcp-my-helper`.

## Tools

- One proxied tool per upstream tool (namespaced as above).
- `mcp-bridge.list_connections` — meta tool on module `mcp-bridge`; lists active upstream connections (no secrets).

## Limitations

- Upstreams are connected **at startup** only; changing `config.yaml` requires a restart (or SIGHUP does not yet reload bridges).
- Tool input schemas from the child are described in text; Nexus uses a passthrough object schema for arguments.
