# web-search

Web search and page fetching. Supports Brave Search and SerpAPI.

## Tools

- `web-search.search` `(query, count?)` — returns `[{title, url, snippet}]`.
- `web-search.fetch_page` `(url, accept?)` — raw text body, capped at `maxFetchBytes`.

## Config

```yaml
provider: brave   # or "serpapi"
apiKey: ${WEB_SEARCH_API_KEY}
defaultCount: 10
fetchTimeoutMs: 15000
maxFetchBytes: 524288
```

`fetch_page` returns the raw body — no HTML parsing. Pair it with the `database.memory` flow or another tool if you need to summarize the result.
