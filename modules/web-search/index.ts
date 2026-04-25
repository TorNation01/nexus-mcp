import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  provider: z.enum(['brave', 'serpapi']).default('brave'),
  apiKey: z.string().describe('Provider API key. Use ${WEB_SEARCH_API_KEY}.'),
  defaultCount: z.number().int().positive().max(20).default(10),
  fetchTimeoutMs: z.number().int().positive().default(15_000),
  maxFetchBytes: z.number().int().positive().default(512 * 1024),
});

type Config = z.infer<typeof ConfigSchema>;

interface Hit {
  title: string;
  url: string;
  snippet?: string;
}

const webSearchModule: NexusModule<Config> = {
  name: 'web-search',
  version: '1.0.0',
  description: 'Web search and page fetch. Brave Search by default; SerpAPI as an alternative.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    server.tool(
      'web-search.search',
      'Search the web. Returns title/url/snippet for the top results.',
      {
        query: z.string().min(1),
        count: z.number().int().positive().max(20).optional(),
      },
      async (input) => {
        try {
          const params = input as { query: string; count?: number };
          const count = params.count ?? config.defaultCount;
          const hits =
            config.provider === 'brave'
              ? await searchBrave(params.query, count, config, services.httpClient)
              : await searchSerpapi(params.query, count, config, services.httpClient);
          return ok({ provider: config.provider, query: params.query, count: hits.length, hits });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'web-search.fetch_page',
      'Fetch a URL and return the raw text body (capped at maxFetchBytes).',
      {
        url: z.string().url(),
        accept: z.string().optional().describe('Accept header; defaults to text/html.'),
      },
      async (input) => {
        try {
          const params = input as { url: string; accept?: string };
          const r = await services.httpClient.request<unknown>(params.url, {
            method: 'GET',
            headers: { Accept: params.accept ?? 'text/html,application/xhtml+xml' },
            timeoutMs: config.fetchTimeoutMs,
            retries: 1,
          });
          if (!r.ok) return fail(`HTTP ${r.status}`);
          let body = r.raw;
          let truncated = false;
          if (body.length > config.maxFetchBytes) {
            body = body.slice(0, config.maxFetchBytes);
            truncated = true;
          }
          return ok({
            url: params.url,
            status: r.status,
            contentType: r.headers['content-type'],
            truncated,
            body,
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

async function searchBrave(
  query: string,
  count: number,
  config: Config,
  http: import('../../src/utils/http-client.js').HttpClient,
): Promise<Hit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const r = await http.request<{
    web?: { results?: Array<{ title: string; url: string; description?: string }> };
  }>(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': config.apiKey,
    },
    timeoutMs: 15_000,
  });
  if (!r.ok) throw new Error(`Brave search HTTP ${r.status}`);
  const results = r.data.web?.results ?? [];
  return results.map((res) => ({ title: res.title, url: res.url, snippet: res.description }));
}

async function searchSerpapi(
  query: string,
  count: number,
  config: Config,
  http: import('../../src/utils/http-client.js').HttpClient,
): Promise<Hit[]> {
  const url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(query)}&num=${count}&api_key=${encodeURIComponent(config.apiKey)}`;
  const r = await http.request<{
    organic_results?: Array<{ title: string; link: string; snippet?: string }>;
  }>(url, { method: 'GET', timeoutMs: 15_000 });
  if (!r.ok) throw new Error(`SerpAPI HTTP ${r.status}`);
  return (r.data.organic_results ?? []).map((res) => ({
    title: res.title,
    url: res.link,
    snippet: res.snippet,
  }));
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default webSearchModule;
export { webSearchModule };
