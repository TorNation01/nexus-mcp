# database

Multi-connection SQL gateway for Postgres and SQLite.

## Tools

- `database.list_connections`
- `database.list_tables` `(connection)`
- `database.describe_table` `(connection, table)`
- `database.query` `(connection, sql, params?, limit?)` — **SELECT / WITH / EXPLAIN / SHOW / PRAGMA only**.
- `database.insert` `(connection, sql, params, confirm)`
- `database.update` `(connection, sql, params, confirm)` — **WHERE clause required**.
- `database.delete` `(connection, sql, params, confirm)` — **WHERE clause required**.

## Safety rails

1. `connection.allowWrites: false` (the default) blocks every `insert/update/delete` call regardless of what the SQL says.
2. Even with `allowWrites: true`, write tools require `confirm: true`.
3. Statements containing `DROP|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|VACUUM|REINDEX` are always rejected.
4. `database.query` rejects anything that isn't `SELECT/WITH/EXPLAIN/SHOW/PRAGMA`. Use `database.insert/update/delete` for writes.
5. Multiple statements (semicolons) are rejected.
6. Parameters are always sent positionally — no string interpolation. Use `$1, $2…` for Postgres and `?` for SQLite.
7. Result rows are capped at `maxRows` and returned with `truncated: true` when the underlying result set exceeded the cap.

## Config

```yaml
connections:
  - name: prod-pg
    driver: postgres
    url: ${POSTGRES_URL}
    allowWrites: false
    statementTimeoutMs: 15000
    maxRows: 1000

  - name: notes
    driver: sqlite
    file: /opt/nexus-mcp/data/notes.sqlite
    allowWrites: true
```

## Native dep

`better-sqlite3` is loaded **lazily** the first time a `sqlite` connection is opened. If you don't configure any sqlite connections, no compilation/runtime cost is incurred.
