import { z } from 'zod';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  url: z.string().url().describe('Supabase project URL'),
  serviceRoleKey: z
    .string()
    .describe('service_role key. Use ${SUPABASE_SERVICE_ROLE_KEY}; never commit it.'),
  defaultBucket: z.string().optional(),
  maxRows: z.number().int().positive().default(500),
});

type Config = z.infer<typeof ConfigSchema>;

const supabaseModule: NexusModule<Config> = {
  name: 'supabase',
  version: '1.0.0',
  description:
    'Supabase client (database query / insert + storage). Uses the service-role key, so RLS is bypassed — handle with care.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'supabase' });
    const client: SupabaseClient = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    server.tool(
      'supabase.list_tables',
      'List public tables (information_schema.tables, public schema).',
      {},
      async () => {
        try {
          const { data, error } = await client
            .from('information_schema.tables' as unknown as string)
            .select('table_name')
            .eq('table_schema', 'public');
          if (error) return fail(error.message);
          return ok({ count: data?.length ?? 0, tables: data ?? [] });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'supabase.query',
      'SELECT rows from a table. Equivalent to `from(table).select(columns).match(filters)`.',
      {
        table: z.string(),
        columns: z.string().optional().default('*'),
        filters: z.record(z.string(), z.unknown()).optional().default({}),
        limit: z.number().int().positive().max(10_000).optional(),
        order: z.string().optional().describe('column name to order by'),
        ascending: z.boolean().optional().default(true),
      },
      async (input) => {
        try {
          const params = input as {
            table: string;
            columns?: string;
            filters?: Record<string, unknown>;
            limit?: number;
            order?: string;
            ascending?: boolean;
          };
          const limit = Math.min(params.limit ?? config.maxRows, config.maxRows);
          let q = client.from(params.table).select(params.columns ?? '*');
          for (const [key, value] of Object.entries(params.filters ?? {})) {
            q = q.eq(key, value);
          }
          if (params.order) q = q.order(params.order, { ascending: params.ascending ?? true });
          q = q.limit(limit);
          const { data, error, count } = await q;
          if (error) return fail(error.message);
          return ok({
            table: params.table,
            count: count ?? data?.length ?? 0,
            rows: data ?? [],
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'supabase.insert',
      'Insert one or more rows. Requires confirm=true.',
      {
        table: z.string(),
        rows: z.union([z.record(z.string(), z.unknown()), z.array(z.record(z.string(), z.unknown()))]),
        confirm: z.boolean(),
      },
      async (input) => {
        try {
          const params = input as {
            table: string;
            rows: Record<string, unknown> | Array<Record<string, unknown>>;
            confirm: boolean;
          };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const { data, error } = await client.from(params.table).insert(params.rows).select();
          if (error) return fail(error.message);
          log.info({ table: params.table, inserted: data?.length ?? 0 }, 'rows inserted');
          return ok({ table: params.table, inserted: data?.length ?? 0, rows: data ?? [] });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'supabase.storage_list',
      'List objects in a Storage bucket (optionally under a prefix).',
      {
        bucket: z.string().optional(),
        prefix: z.string().optional().default(''),
        limit: z.number().int().positive().max(1000).optional().default(100),
      },
      async (input) => {
        try {
          const params = input as { bucket?: string; prefix?: string; limit?: number };
          const bucket = params.bucket ?? config.defaultBucket;
          if (!bucket) return fail('bucket required', 'BUCKET_REQUIRED');
          const { data, error } = await client.storage
            .from(bucket)
            .list(params.prefix ?? '', { limit: params.limit ?? 100 });
          if (error) return fail(error.message);
          return ok({ bucket, count: data?.length ?? 0, objects: data ?? [] });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'supabase.storage_upload',
      'Upload a UTF-8 text or base64 binary blob to a Storage bucket. Requires confirm=true.',
      {
        bucket: z.string().optional(),
        path: z.string(),
        contentBase64: z.string().optional(),
        contentText: z.string().optional(),
        contentType: z.string().optional().default('application/octet-stream'),
        upsert: z.boolean().optional().default(false),
        confirm: z.boolean(),
      },
      async (input) => {
        try {
          const params = input as {
            bucket?: string;
            path: string;
            contentBase64?: string;
            contentText?: string;
            contentType?: string;
            upsert?: boolean;
            confirm: boolean;
          };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const bucket = params.bucket ?? config.defaultBucket;
          if (!bucket) return fail('bucket required', 'BUCKET_REQUIRED');
          if (!params.contentBase64 && !params.contentText) {
            return fail('contentBase64 or contentText required', 'BAD_INPUT');
          }
          const buf = params.contentBase64
            ? Buffer.from(params.contentBase64, 'base64')
            : Buffer.from(params.contentText ?? '', 'utf8');
          const { data, error } = await client.storage
            .from(bucket)
            .upload(params.path, buf, {
              contentType: params.contentType ?? 'application/octet-stream',
              upsert: params.upsert ?? false,
            });
          if (error) return fail(error.message);
          return ok({ bucket, path: data?.path });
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

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default supabaseModule;
export { supabaseModule };
