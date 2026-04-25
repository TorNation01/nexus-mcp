# supabase

Supabase project access via [`@supabase/supabase-js`](https://github.com/supabase/supabase-js). Uses the **service-role key**, which bypasses Row Level Security — handle as the admin credential it is.

## Tools

- `supabase.list_tables`
- `supabase.query` `(table, columns?, filters?, limit?, order?, ascending?)`
- `supabase.insert` `(table, rows, confirm)`
- `supabase.storage_list` `(bucket?, prefix?, limit?)`
- `supabase.storage_upload` `(bucket?, path, contentBase64? | contentText?, contentType?, upsert?, confirm)`

`bucket` falls back to `defaultBucket`.

## Config

```yaml
url: ${SUPABASE_URL}
serviceRoleKey: ${SUPABASE_SERVICE_ROLE_KEY}
defaultBucket: nexus-uploads
maxRows: 500
```

## Security

- The service-role key is the project admin key. Restrict the `supabase` module to admin clients only (don't include it in the `agent` role unless intentionally needed).
- All write operations (`insert`, `storage_upload`) require `confirm: true`.
- Query results are capped at `maxRows`.
