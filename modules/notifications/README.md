# notifications

Channel-agnostic dispatcher. **Imports nothing from `telegram` or `email`** (rule 10). Communication happens only via the event bus.

## Tools

- `notifications.list_routes` — Show configured routes.
- `notifications.send` — Send via a named route.
- `notifications.broadcast` — Send via every route.

## How it works

`notifications.send` emits `notifications.dispatch` on the event bus. Bridge modules (the `telegram` or `email` module, in a future release) listen for that event and deliver the payload using their own transport.

For the `log` channel, the message is logged directly inside this module — no bridge needed.

## Config

```yaml
routes:
  - name: ops-telegram
    channel: telegram
    config:
      botId: default
      chatId: -1001234567890
  - name: alerts-email
    channel: email
    config:
      to: nathan@anakatech.llc
```

`config` is opaque to this module — bridge modules interpret it according to their channel.
