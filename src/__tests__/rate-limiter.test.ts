import { describe, it, expect } from 'vitest';

import { RateLimiter } from '../utils/rate-limiter.js';

describe('RateLimiter', () => {
  it('allows up to burst tokens immediately', () => {
    const rl = new RateLimiter({
      default: { requestsPerMinute: 60, burst: 3 },
      modules: {},
    });
    expect(rl.check('any', 'c1', 0).allowed).toBe(true);
    expect(rl.check('any', 'c1', 0).allowed).toBe(true);
    expect(rl.check('any', 'c1', 0).allowed).toBe(true);
    const decision = rl.check('any', 'c1', 0);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfter).toBeGreaterThan(0);
  });

  it('refills tokens over time', () => {
    const rl = new RateLimiter({
      default: { requestsPerMinute: 60, burst: 1 },
      modules: {},
    });
    expect(rl.check('m', 'c', 0).allowed).toBe(true);
    expect(rl.check('m', 'c', 500).allowed).toBe(false);
    expect(rl.check('m', 'c', 1100).allowed).toBe(true);
  });

  it('isolates buckets by client', () => {
    const rl = new RateLimiter({
      default: { requestsPerMinute: 60, burst: 1 },
      modules: {},
    });
    expect(rl.check('m', 'a', 0).allowed).toBe(true);
    expect(rl.check('m', 'a', 0).allowed).toBe(false);
    expect(rl.check('m', 'b', 0).allowed).toBe(true);
  });

  it('uses module-specific config when defined', () => {
    const rl = new RateLimiter({
      default: { requestsPerMinute: 60, burst: 5 },
      modules: { tight: { requestsPerMinute: 6, burst: 1 } },
    });
    expect(rl.check('tight', 'c', 0).allowed).toBe(true);
    expect(rl.check('tight', 'c', 0).allowed).toBe(false);
    expect(rl.check('loose', 'c', 0).allowed).toBe(true);
  });
});
