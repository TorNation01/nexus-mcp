# Forge MCP Connector Roadmap

Source: `/shared/agent-drops/mcp-research.md` from Logos/Nathan, received 2026-05-13.

## Installed and enabled now

- `openzeppelin` — already live; contract generation.
- `filesystem` — already live; scoped paths `/mnt/data`, `/mnt/agents`, `/opt`, `/home`.
- `memory` — already live; knowledge graph.
- `sequential-thinking` — already live; structured reasoning.
- `github` — added to bridge config and enabled. No token configured yet, so authenticated calls fail safe until a scoped token is provided.
- `puppeteer` — added to bridge config and enabled for browser automation. Treat form submits/destructive web actions as human-approval-required.

## Added to config but disabled pending credentials/gates

- `cloudflare` — needs scoped Cloudflare API token; DNS/Workers writes require approval gate.
- `google-workspace` — needs OAuth browser consent/token cache.
- `figma` — needs Figma PAT.
- `reddit` — needs Reddit script app credentials.
- `web3-evm` — disabled because Forge already has Nexus blockchain module for read-only chain monitoring; write/signing must be gated.
- `flow-evm` — disabled pending review; overlaps Nexus blockchain module.
- `metamask` — disabled; never enable autonomous signing.
- `whm` — needs WHM API token; file/database/DNS writes need approval gate.
- `revolut` — needs credentials; payments/exchange require approval gate.

## Remote/OAuth backlog

- Vercel — remote OAuth MCP.
- PayPal — remote OAuth MCP; payment/refund actions require approval gate.
- X/Twitter — official XMCP remote OAuth or community MCP; posts/DMs require approval gate.
- NameSilo — remote Streamable HTTP; domain transfer/DNS write requires approval gate.
- Wise — Pipedream MCP SSE or custom connector; transfers require approval gate.

## Custom Forge connector backlog

- Facebook/Instagram Graph API.
- Reown/WalletConnect.
- Ledger/Trezor read-only only.
- Sintra.ai via custom API or Puppeteer automation.
- Kingdom Bank after Nathan clarifies API/open-banking path.

## Non-negotiable gates

Human approval required before:

- Money movement, refund, payment, transfer, exchange.
- Wallet signing or contract write.
- DNS/nameserver/domain transfer.
- Production database write/delete.
- Brand social post/DM/comment.
- Destructive file/database/cPanel operation.

