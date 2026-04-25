import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  baseUrl: z.string().url().default('http://192.168.1.106:4000'),
  apiKey: z.string().optional().describe('Master key for the LiteLLM proxy. Use ${LITELLM_API_KEY}.'),
  defaultModel: z.string().optional(),
  timeoutMs: z.number().int().positive().default(60_000),
});

type Config = z.infer<typeof ConfigSchema>;

const litellmModule: NexusModule<Config> = {
  name: 'litellm',
  version: '1.0.0',
  description:
    'Passthrough to a self-hosted LiteLLM proxy. Lets any agent invoke any model the proxy exposes.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const baseUrl = config.baseUrl.replace(/\/$/, '');
    const headers: Record<string, string> = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    server.tool(
      'litellm.list_models',
      'List models available on the LiteLLM proxy.',
      {},
      async () => {
        try {
          const response = await services.httpClient.request<{ data: Array<{ id: string }> }>(
            `${baseUrl}/v1/models`,
            { method: 'GET', headers, timeoutMs: config.timeoutMs },
          );
          if (!response.ok) return fail(`HTTP ${response.status}`);
          const ids = response.data.data?.map((m) => m.id) ?? [];
          return ok({ count: ids.length, models: ids });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'litellm.model_info',
      'Get info for a single model.',
      { model: z.string() },
      async (input) => {
        try {
          const params = input as { model: string };
          const response = await services.httpClient.request<Record<string, unknown>>(
            `${baseUrl}/v1/models/${encodeURIComponent(params.model)}`,
            { method: 'GET', headers, timeoutMs: config.timeoutMs },
          );
          if (!response.ok) return fail(`HTTP ${response.status}`);
          return ok(response.data);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'litellm.health_check',
      'Verify the LiteLLM proxy is reachable. Hits /health or falls back to /v1/models.',
      {},
      async () => {
        const candidates = ['/health', '/v1/models'];
        for (const path of candidates) {
          try {
            const response = await services.httpClient.request<unknown>(`${baseUrl}${path}`, {
              method: 'GET',
              headers,
              timeoutMs: 5000,
              retries: 0,
            });
            if (response.ok) {
              return ok({ reachable: true, via: path, status: response.status });
            }
          } catch {
            // try next
          }
        }
        return fail('LiteLLM proxy unreachable', 'UNREACHABLE');
      },
    );

    server.tool(
      'litellm.usage_stats',
      'Best-effort usage stats from /spend (LiteLLM admin endpoint). Returns raw payload if available.',
      { startDate: z.string().optional(), endDate: z.string().optional() },
      async (input) => {
        try {
          const params = input as { startDate?: string; endDate?: string };
          const qs = new URLSearchParams();
          if (params.startDate) qs.set('start_date', params.startDate);
          if (params.endDate) qs.set('end_date', params.endDate);
          const url = `${baseUrl}/spend${qs.size ? `?${qs.toString()}` : ''}`;
          const response = await services.httpClient.request<unknown>(url, {
            method: 'GET',
            headers,
            timeoutMs: config.timeoutMs,
          });
          if (!response.ok) return fail(`HTTP ${response.status}`);
          return ok(response.data);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'litellm.chat_completion',
      'Passthrough to /v1/chat/completions. Same shape as the OpenAI Chat Completions API.',
      {
        model: z.string().optional(),
        messages: z
          .array(
            z.object({
              role: z.enum(['system', 'user', 'assistant', 'tool']),
              content: z.string(),
              name: z.string().optional(),
            }),
          )
          .min(1),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().int().positive().optional(),
        topP: z.number().min(0).max(1).optional(),
        stream: z.boolean().optional().default(false),
      },
      async (input) => {
        try {
          const params = input as {
            model?: string;
            messages: Array<{ role: string; content: string; name?: string }>;
            temperature?: number;
            maxTokens?: number;
            topP?: number;
            stream?: boolean;
          };
          if (params.stream) return fail('streaming is not supported via this passthrough', 'BAD_INPUT');
          const model = params.model ?? config.defaultModel;
          if (!model) return fail('model is required (no defaultModel configured)', 'MODEL_REQUIRED');
          const body = {
            model,
            messages: params.messages,
            temperature: params.temperature,
            max_tokens: params.maxTokens,
            top_p: params.topP,
            stream: false,
          };
          const response = await services.httpClient.request<Record<string, unknown>>(
            `${baseUrl}/v1/chat/completions`,
            { method: 'POST', headers, body, timeoutMs: config.timeoutMs },
          );
          if (!response.ok) return fail(`HTTP ${response.status}: ${truncate(response.raw, 200)}`);
          return ok(response.data);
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

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default litellmModule;
export { litellmModule };
