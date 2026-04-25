# litellm

Passthrough to a self-hosted [LiteLLM](https://github.com/BerriAI/litellm) proxy. Lets every Nexus client invoke any model the proxy exposes (Claude, GPT, local Llama, etc.) without configuring those providers individually.

## Tools

- `litellm.list_models`
- `litellm.model_info` `(model)`
- `litellm.health_check`
- `litellm.usage_stats` `(startDate?, endDate?)` — best-effort hit on `/spend`.
- `litellm.chat_completion` `(model?, messages, temperature?, maxTokens?, topP?)`

`chat_completion` is **non-streaming** — agents that need streaming should call the LiteLLM endpoint directly.

## Config

```yaml
baseUrl: http://192.168.1.106:4000
apiKey: ${LITELLM_API_KEY}
defaultModel: gpt-4o-mini
timeoutMs: 60000
```

`apiKey` is sent as `Authorization: Bearer …` to the proxy.

## Notes

The module is a thin pass-through; there is no extra retry or back-off layered on top of LiteLLM's own. Quota / cost / fallback behavior is whatever the proxy is configured for.
