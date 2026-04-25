# telegram

Multi-bot Telegram client. One module exposes every configured bot through the `botId` parameter.

## Tools

- `telegram.list_bots` — Inventory.
- `telegram.send_message` — Text.
- `telegram.send_photo` — Photo by URL.
- `telegram.send_document` — Document by URL.
- `telegram.get_updates` — Pull new messages (advances offset).
- `telegram.get_chat_info` — `getChat` passthrough.
- `telegram.set_webhook` — Configure webhook (requires `confirm: true`).

## Config

```yaml
bots:
  - id: default
    token: ${TELEGRAM_BOT_TOKEN}
    defaultChatId: ${TELEGRAM_DEFAULT_CHAT_ID}
  - id: atlas
    token: ${TELEGRAM_ATLAS_BOT_TOKEN}
pollUpdates: false       # set true to start a background poll loop
pollIntervalMs: 5000
```

## Events

When `pollUpdates: true` (or any agent calls `get_updates`), incoming messages are emitted on the event bus:

```ts
services.eventBus.on('telegram.message_received', ({ botId, update }) => { ... });
```

The `notifications` module subscribes to this and routes to other channels.

## Bots without `defaultChatId`

You must pass `chatId` on every call. Useful when a bot serves many groups.
