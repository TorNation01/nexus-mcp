# ADR-0004: Blockchain private keys passed per call, never stored

- **Status:** Accepted
- **Date:** Phase 6
- **Related:** `modules/blockchain/`, `src/utils/logger.ts`
  (sensitive-key redaction)

## Context

The `blockchain` module needs to sign and broadcast EVM transactions
(`send_transaction`). Signing requires a private key. The default pattern
for credentials in Nexus is "put it in `.env`, reference it from
`config.yaml`": e.g. `proxmox.tokenSecret`, `litellm.apiKey`, GitHub PATs.

That pattern is wrong for private keys:

- A leaked `.env` would compromise on-chain assets, not just an API
  endpoint.
- A long-lived process holding a key in memory increases blast radius if
  the host is compromised.
- The same key file on disk would be accessible to any module on the same
  process — violating least privilege.

## Decision

`blockchain.send_transaction` accepts the `privateKey` as a **per-call
parameter**. There is no `privateKey` field in `config.yaml`. There is no
environment variable for it. The key:

1. Travels in the MCP request payload from the calling agent.
2. Is used to instantiate an ephemeral `viem` wallet client *for that one
   call*.
3. Goes out of scope when the handler returns.

It is also added to the logger's redaction list (`SENSITIVE_KEYS` in
`src/utils/logger.ts`) so it cannot accidentally appear in logs.

## Consequences

**Positive**

- The Nexus host never persists the key.
- A leaked Nexus repository or `.env` does not leak the key.
- Different agents can sign with different keys without any server-side
  config rotation.

**Negative**

- The key is in transit on every signing call. The MCP transport must be
  TLS (Cloudflare Tunnel + per-client bearer token enforces this in
  production).
- The calling agent must hold the key somewhere, which moves the storage
  problem rather than eliminating it. Acceptable: agents that run on
  trusted hardware (Atlas / Astra) can use platform secret managers; agents
  that don't, can prompt the human operator for the key just-in-time.
- Loss of "convenient" functionality: there is no "default sender" account.
  This is intentional.
