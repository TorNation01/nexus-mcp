# Changelog

All notable changes to Nexus MCP will be documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed (Operator dashboard)

- Dashboard HTML is read from disk on every request (no in-memory stale cache).
- Overview now includes a full **Modules (registry)** table (name, status, tool count, version, error/description).
- Clearer copy: bearer token must match `.env` client secrets; empty/invalid token shows placeholders instead of a blank page.

### Added (MCP composition & operator UI)

- **`modules/mcp-bridge/`** — At startup, connects to upstream MCP servers as a
  client (stdio subprocess, Streamable HTTP, or legacy SSE), lists their tools,
  and re-publishes each tool under `mcp-{id}.{tool}` with RBAC module `mcp-{id}`.
  Includes `mcp-bridge.list_connections` meta-tool.
- **`ToolRegistrar`** — optional per-tool `module` override (5th argument) so one
  loader module can register tools under multiple RBAC module keys.
- **`AccessControl`** — prefix wildcards in role module lists (e.g. `mcp-*`
  matches `mcp-foo`, `mcp-bar`).
- **Operator dashboard** — `GET /dashboard` static UI + `GET /api/nexus/summary`
  (tools, clients, roles matrix, bridge config summary) and
  `POST /api/nexus/feature-request` (admin-only JSONL append under `data/`).
- **`scripts/copy-static.mjs`** — copies `src/operator-dashboard.html` beside
  compiled `server.js` during `npm run build`.
- **`docs/CURSOR_MCP_SETUP.md`** — Cursor HTTP + stdio MCP wiring, Proxmox env
  mapping table, bridge overview.
- **ADR-0007** — documents bridge + dashboard trade-offs.
- **`modules/shell/config.yaml`** — extended developer presets: `git`, `npm`,
  `node`, `rg`, `curl` (still whitelist + metacharacter rules).

### Added (Phase 1 — Core foundation)

- Project scaffolding: `package.json`, strict `tsconfig.json` (ESM, NodeNext), `.gitignore`, `.env.example`.
- Core types in `src/types.ts`: `NexusModule`, `SharedServices`, `ToolResult`, `NexusConfig`, `ModuleRegistryEntry`.
- Shared utilities under `src/utils/`:
  - `logger.ts` — pino-based structured logging with sensitive-key redaction.
  - `secrets.ts` — `.env` loader + `${VAR}` resolver.
  - `config.ts` — YAML loader with secret resolution and Zod validation.
  - `rate-limiter.ts` — token-bucket rate limiter, per module + per client.
  - `event-bus.ts` — typed in-process event emitter for module-to-module signalling.
  - `http-client.ts` — fetch wrapper with timeouts and retries.
- Middleware:
  - `auth.ts` — bearer token authentication, supports `Authorization: Bearer` header and `?token=` query for SSE.
  - `access-control.ts` — role-based module access checks.
- `src/tool-registry.ts` — central tool registrar; binds tools per-session into per-client McpServer instances with rate limiting and structured `{ success, data, error }` responses.
- `src/module-loader.ts` — discovers `modules/*`, validates `NexusModule` shape, loads config, calls `register()` with the registrar.
- `src/server.ts` — entry point. Bootstraps services, loads modules, exposes:
  - StreamableHTTP at `/mcp` (modern MCP transport)
  - SSE at `/sse` + `/messages` (legacy MCP transport)
  - stdio when `NEXUS_TRANSPORT=stdio`
  - `/health` JSON endpoint with per-module checks.
  - SIGHUP reloads config + secrets without restart.
- `modules/_template/` — skeleton module with config, README, example tool.
- `modules/system/` — built-in introspection: `ping`, `health`, `list_modules`, `list_tools`, `version`.
- `nexus.config.yaml` with placeholder clients (nathan-claude, astra-hermes, astra-sentinel, atlas, ares, evei) and three default roles (admin, agent, infra).

### Added (Phase 1.5 — Deployment artifacts)

- `deploy/nexus-mcp.service` — hardened systemd unit (NoNewPrivileges, ProtectSystem, RestrictAddressFamilies).
- `deploy/install.sh` — idempotent installer for Ubuntu LXC: installs Node 20, creates `nexus` user, installs deps, builds, sets up systemd.
- `deploy/cloudflared/config.yaml` — Cloudflare Tunnel template for `nexus.anakatech.llc`.
- `deploy/generate-tokens.sh` — emits a block of `openssl rand -hex 32` tokens for the .env file.
- `deploy/README.md` — operator runbook (provision → install → configure → start → tunnel → connect).

### Added (Phase 2 — Foundation modules)

- `modules/filesystem/` — sandboxed file ops (`read_file`, `write_file`, `list_directory`, `file_info`, `delete_file`, `search_files`).
  - `allowedDirs` enforced via absolute-path + normalize + prefix match. Path-traversal attempts (`..`) and relative paths blocked. 10-test suite covers traversal, outside-dir rejection, confirm-on-delete, size cap.
- `modules/shell/` — pre-approved command runner (`list_commands`, `execute`).
  - Whitelist per command; `allowAnyTrailing` for path args; shell metacharacter blocker; `shell: false` on spawn so no shell interpolation. SIGTERM then SIGKILL on timeout. Output truncated at `maxOutputBytes`.
  - 11-test suite covers command/arg denial, metacharacter rejection, timeout, missing binary.

### Added (Phase 3 — Communication modules)

- `modules/telegram/` — multi-bot Telegram client over the Bot API.
  - Tools: `list_bots`, `send_message`, `send_photo`, `send_document`, `get_updates`, `get_chat_info`, `set_webhook` (confirm), `delete_webhook` (confirm).
  - Optional polling thread emits `telegram.message_received` on the event bus for each new update so other modules can react without import dependencies.
  - 7-test suite covers bot routing, missing-chat-id, downstream API failures, and event emission.
- `modules/email/` — SMTP send via `nodemailer` and IMAP read via `imapflow`.
  - Tools: `send`, `list_inbox`, `read_email`, `search`, `health`. Both transports are independent — only configured ones expose tools.
  - 4-test suite covers misconfigured transports and input validation.
- `modules/notifications/` — channel-agnostic dispatcher.
  - Tools: `list_routes`, `send`, `broadcast`. Emits `notifications.dispatch` on the event bus for bridge modules to handle. **Imports nothing from telegram/email** (rule 10).
  - 5-test suite covers route lookup, dispatch fan-out, and event-bus subscription.
- New runtime deps: `nodemailer ^6.9.14`, `imapflow ^1.0.126` (+ `@types/nodemailer`).

### Added (Phase 4 — Infrastructure modules)

- `modules/proxmox/` — Proxmox VE REST client over the official `/api2/json` endpoints.
  - Auth via API token (`PVEAPIToken=user@realm!tokenid=secret`); no passwords.
  - Tools: `list_nodes`, `cluster_status`, `list_vms`, `list_containers`, `vm_status`, `task_status`. Lifecycle (`start_vm`, `stop_vm`, `reboot_vm`, `shutdown_vm`) all require `confirm: true`.
  - 6-test suite covers auth header, defaultNode fallback, confirm gating, lifecycle endpoint correctness, HTTP failure surfacing, NODE_REQUIRED.
- `modules/docker/` — Local Docker engine via `dockerode`.
  - Tools: `ping`, `list_containers`, `list_images`, `container_stats`, `container_logs` (capped). Lifecycle (`start_container`, `stop_container`, `restart_container`) require `confirm: true`.
  - Defaults to the Unix socket on POSIX and the named pipe on Windows; `host`/`port`/`protocol` for TCP. 4-test suite covers tool surface, confirm gating, and unreachable-daemon graceful failure.
- `modules/litellm/` — Passthrough to a self-hosted LiteLLM proxy (`http://192.168.1.106:4000`).
  - Tools: `list_models`, `model_info`, `health_check`, `usage_stats`, `chat_completion` (non-streaming OpenAI-compatible).
  - 6-test suite covers bearer auth, defaultModel fallback, streaming rejection, MODEL_REQUIRED, health probe, and HTTP error surfacing.
- New runtime deps: `dockerode` (+ `@types/dockerode`).

### Added (Phase 5 — Data & developer modules)

- `modules/database/` — Multi-connection SQL gateway over Postgres (`pg`) and SQLite (`better-sqlite3`).
  - Tools: `list_connections`, `list_tables`, `describe_table`, `query` (SELECT/WITH/EXPLAIN/SHOW/PRAGMA only), `insert`, `update`, `delete`.
  - Defense in depth: per-connection `allowWrites` flag (default `false`), per-call `confirm: true`, mandatory `WHERE` clause for `update`/`delete`, hard reject on `DROP|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|VACUUM|REINDEX`, multi-statement reject, parameterized queries only, row cap at `maxRows`.
  - Drivers loaded lazily via dynamic `import` so unused backends incur no native build cost.
  - 12-test suite covers the guard regexes, in-memory sqlite query, write-disabled, missing WHERE, missing confirm, table-name validation.
- `modules/github/` — Octokit REST client.
  - Tools: `whoami`, `list_repos`, `repo_info`, `list_issues`, `create_issue`, `list_prs`, `get_file` (UTF-8 decoded), `list_actions`. `defaultOwner` used when `owner` omitted.
  - 7-test suite mocks Octokit and verifies owner fallback, file-vs-directory handling, label forwarding, and the OWNER_REQUIRED error path.
- `modules/supabase/` — `@supabase/supabase-js` client (service-role key).
  - Tools: `list_tables`, `query`, `insert` (confirm), `storage_list`, `storage_upload` (confirm).
  - 6-test suite mocks the supabase client and verifies confirm gating, bucket fallback, missing-content rejection, and query happy path.
- New runtime deps: `pg`, `better-sqlite3`, `@octokit/rest`, `@supabase/supabase-js` (+ `@types/pg`, `@types/better-sqlite3`).

### Added (Phase 6 — Domain-specific modules)

- `modules/blockchain/` — multi-chain EVM access via `viem`.
  - Reads: `list_chains`, `get_balance`, `gas_price`, `get_transaction`, `get_block`, `call_contract`. Bigints are stringified.
  - Writes: `send_transaction` takes the private key **per call** (never from config or env), requires `confirm: true`, and the key is automatically redacted by the registrar logger.
  - 7-test suite covers chain wiring, address/hash validation, balance + gas formatting, confirm gating, and the wallet-client signing path.
- `modules/m2c2/` — smart-home device API client.
  - Tools: `device_list`, `device_status`, `device_control` (confirm), `sensor_data`, `camera_snapshot`. Bearer-token auth.
  - 5-test suite covers auth header, confirm gating, control endpoint shape, default sensor route, and HTTP error surfacing.
- `modules/web-search/` — Brave Search and SerpAPI providers.
  - Tools: `search`, `fetch_page` (raw text body, capped at `maxFetchBytes`).
  - 4-test suite covers Brave subscription header, SerpAPI URL shape, truncation, and HTTP error surfacing.
- `modules/memory/` — shared cross-agent SQLite-backed knowledge store.
  - Tools: `store`, `recall`, `list` (tag + substring filter), `forget` (confirm). Tracks `created_by` per entry. Dynamic `better-sqlite3` import (no native cost when disabled).
  - 6-test suite covers store+recall, NOT_FOUND, value-size cap, tag/substring filters, confirm gating, and forget roundtrip.
- New runtime deps: `viem`. (Memory reuses the existing `better-sqlite3` install from Phase 5.)

### Added (Documentation)

- `docs/adr/` — Architecture Decision Records capturing the significant
  design decisions made during the build:
  - ADR-0001 — per-session `McpServer` with a `ToolRegistrar` abstraction
    (the basis for per-client role-based tool exposure).
  - ADR-0002 — event bus for cross-module communication
    (notifications never imports telegram or email).
  - ADR-0003 — `confirm: true` parameter on every destructive tool.
  - ADR-0004 — blockchain private keys passed per call, never stored.
  - ADR-0005 — lazy dynamic imports for `pg` and `better-sqlite3`.
- Linked from `README.md` for discoverability.
