# Rollback: Blockchain monitoring + OpenZeppelin MCP connector

Date: 2026-05-12
Owner: Anvil

## Scope

This change added/updated:

- `/opt/nexus-mcp/modules/blockchain/config.yaml`
  - enabled shared EVM chain registry
  - added top EVM/public chains and token list source URLs
- `/opt/nexus-mcp/modules/blockchain/index.ts`
  - added chain/client utilities, gas/block/balance/contract/token-list tools
- `/opt/nexus-mcp/modules/mcp-bridge/config.yaml`
  - added OpenZeppelin upstream MCP server connection
- `/opt/nexus-mcp/modules/mcp-bridge/index.ts`
  - fixed proxied upstream tool argument passthrough via `{ "arguments": {...} }`
- `/opt/nexus-mcp/modules/shell/index.ts`
  - fixed allowAnyTrailing validation when allowedArgs is empty
- `/opt/nexus-mcp/package.json` and `/opt/nexus-mcp/package-lock.json`
  - added `@openzeppelin/contracts-mcp`, `@openzeppelin/contracts`, `solc`, `viem`
- `/home/anvil/.hermes/scripts/blockchain_monitor.py`
  - silent alert monitor script for RPC/gas/block health
- `/home/anvil/.hermes/scripts/blockchain_monitor_report.sh`
  - daily report wrapper
- `/home/anvil/.hermes/blockchain-monitor.json`
  - alert thresholds
- Hermes cron jobs:
  - `c883d2045d33` — Nexus blockchain RPC/gas alert monitor, every 5m
  - `39d2b2c89cd5` — Daily blockchain status report, 08:00 daily

## Verification performed

- `npm run build` succeeded.
- `npm test` succeeded: 25 test files, 149 tests passed.
- `systemctl restart nexus-mcp` succeeded.
- MCP authenticated verification succeeded:
  - total tools: 62
  - blockchain tools: 17
  - OpenZeppelin tools: 25
  - chain registry entries: 18
  - OpenZeppelin bridge active: true
- OpenZeppelin ERC20 tool generated Solidity source successfully through the Nexus bridge.
- Blockchain monitor script ran cleanly with current thresholds.

Note: `/health` currently returns HTTP 503 because unrelated modules still have missing placeholder credentials (`supabase`, `telegram`, `web-search`, etc.). The Nexus service itself is active and the blockchain/OpenZeppelin MCP tools are reachable through authenticated `/mcp`.

## Rollback steps

From `/opt/nexus-mcp`:

```bash
cd /opt/nexus-mcp

# Restore repository-tracked files changed by this work.
git checkout -- \
  modules/blockchain/config.yaml \
  modules/blockchain/index.ts \
  modules/mcp-bridge/config.yaml \
  modules/mcp-bridge/index.ts \
  modules/shell/index.ts \
  nexus.config.yaml \
  package.json \
  package-lock.json \
  scripts/copy-static.mjs

# Remove local rollback/backup artifacts if desired.
rm -f ROLLBACK-blockchain-openzeppelin-20260512.md
rm -f modules/blockchain/config.yaml.bak.20260512215945

# Reinstall dependencies to match restored package-lock.
npm ci
npm run build
systemctl restart nexus-mcp
systemctl is-active nexus-mcp
```

Remove scheduled Hermes jobs with:

```bash
hermes cron remove c883d2045d33
hermes cron remove 39d2b2c89cd5
```

Remove monitor files if rolling back fully:

```bash
rm -f /home/anvil/.hermes/scripts/blockchain_monitor.py
rm -f /home/anvil/.hermes/scripts/blockchain_monitor_report.sh
rm -f /home/anvil/.hermes/blockchain-monitor.json
rm -f /home/anvil/.hermes/state/blockchain_monitor_state.json
```

## Usage notes

OpenZeppelin proxied tools must be called with upstream arguments nested under `arguments`, for example:

```json
{
  "name": "mcp-openzeppelin.solidity-erc20",
  "arguments": {
    "arguments": {
      "name": "Anaka Game Gold",
      "symbol": "AGG",
      "mintable": true,
      "burnable": true
    }
  }
}
```

Blockchain examples:

```json
{"name":"blockchain.list_chains","arguments":{}}
{"name":"blockchain.gas_price","arguments":{"chain":"ethereum"}}
{"name":"blockchain.list_tokens","arguments":{"chain":"ethereum","search":"USDC","limit":5}}
```
