import type { RateLimitRule, RateLimitsConfig } from '../types.js';

interface Bucket {
  tokens: number;
  lastRefill: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfter?: number;
  remaining: number;
}

export class RateLimiter {
  private buckets: Map<string, Bucket> = new Map();
  private config: RateLimitsConfig;

  constructor(config: RateLimitsConfig) {
    this.config = config;
  }

  updateConfig(config: RateLimitsConfig): void {
    this.config = config;
  }

  private ruleFor(moduleName: string): RateLimitRule {
    return this.config.modules[moduleName] ?? this.config.default;
  }

  check(moduleName: string, clientId: string, now: number = Date.now()): RateLimitDecision {
    const rule = this.ruleFor(moduleName);
    const key = `${moduleName}:${clientId}`;
    const bucket = this.buckets.get(key) ?? { tokens: rule.burst, lastRefill: now };

    const elapsed = (now - bucket.lastRefill) / 1000;
    const refillRate = rule.requestsPerMinute / 60;
    const refilled = Math.min(rule.burst, bucket.tokens + elapsed * refillRate);

    if (refilled < 1) {
      const wait = (1 - refilled) / refillRate;
      this.buckets.set(key, { tokens: refilled, lastRefill: now });
      return { allowed: false, retryAfter: Math.ceil(wait), remaining: 0 };
    }

    const next = { tokens: refilled - 1, lastRefill: now };
    this.buckets.set(key, next);
    return { allowed: true, remaining: Math.floor(next.tokens) };
  }

  reset(): void {
    this.buckets.clear();
  }
}
