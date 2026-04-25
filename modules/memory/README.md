# memory

Cross-agent shared knowledge store. Any client can write a value under `namespace/key` and any other client can read it. The intent is to let agents leave breadcrumbs for each other.

## Tools

- `memory.store` `(key, value, namespace?, tags?)`
- `memory.recall` `(key, namespace?)`
- `memory.list` `(namespace?, tag?, contains?, limit?)`
- `memory.forget` `(key, namespace?, confirm)`

`namespace` defaults to `defaultNamespace` from config (typically `shared`). Tags are stored as a comma-joined string and matched by `LIKE`.

## Config

```yaml
file: /opt/nexus-mcp/data/memory.sqlite
defaultNamespace: shared
maxValueBytes: 65536
```

The file is created on first use.

## Notes

- Each entry tracks `created_by` (the calling client id) and `updated_at`.
- `memory.forget` requires `confirm: true`.
- Values larger than `maxValueBytes` are rejected; chunk before storing.
- Vector embeddings are intentionally **not** wired in yet — the substring/tag filter covers the early use cases and avoids the cold-start cost of pulling in an embeddings dependency. Add a `memory.semantic_search` tool later when there's a clear win.
