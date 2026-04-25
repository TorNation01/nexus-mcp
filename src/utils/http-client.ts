import type { Logger } from 'pino';

export interface HttpRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  query?: Record<string, string | number | boolean | undefined>;
}

export interface HttpResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  data: T;
  raw: string;
}

export class HttpError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

export class HttpClient {
  private logger: Logger;
  private defaultTimeoutMs: number;
  private defaultRetries: number;

  constructor(logger: Logger, defaults?: { timeoutMs?: number; retries?: number }) {
    this.logger = logger;
    this.defaultTimeoutMs = defaults?.timeoutMs ?? 30_000;
    this.defaultRetries = defaults?.retries ?? 0;
  }

  async request<T = unknown>(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
    const method = opts.method ?? 'GET';
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const retries = opts.retries ?? this.defaultRetries;
    const retryDelayMs = opts.retryDelayMs ?? 500;

    const fullUrl = this.applyQuery(url, opts.query);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(opts.headers ?? {}),
    };

    let body: string | Uint8Array | undefined;
    if (opts.body !== undefined) {
      if (typeof opts.body === 'string' || opts.body instanceof Uint8Array) {
        body = opts.body;
      } else {
        body = JSON.stringify(opts.body);
        headers['content-type'] ??= 'application/json';
      }
    }

    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(fullUrl, {
          method,
          headers,
          body,
          signal: controller.signal,
        });
        const raw = await response.text();
        let data: unknown = raw;
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json') && raw.length > 0) {
          try {
            data = JSON.parse(raw);
          } catch {
            data = raw;
          }
        }

        const headerObj: Record<string, string> = {};
        response.headers.forEach((v, k) => {
          headerObj[k] = v;
        });

        if (!response.ok && attempt < retries && this.isRetriable(response.status)) {
          await sleep(retryDelayMs * (attempt + 1));
          continue;
        }

        return {
          status: response.status,
          ok: response.ok,
          headers: headerObj,
          data: data as T,
          raw,
        };
      } catch (error) {
        lastError = error;
        if (attempt < retries) {
          this.logger.warn({ attempt, url: fullUrl, error }, 'http request failed, retrying');
          await sleep(retryDelayMs * (attempt + 1));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (lastError instanceof Error) throw lastError;
    throw new Error('Unknown HTTP error');
  }

  private applyQuery(url: string, query?: Record<string, string | number | boolean | undefined>): string {
    if (!query) return url;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) params.set(k, String(v));
    }
    const qs = params.toString();
    if (!qs) return url;
    return url.includes('?') ? `${url}&${qs}` : `${url}?${qs}`;
  }

  private isRetriable(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
