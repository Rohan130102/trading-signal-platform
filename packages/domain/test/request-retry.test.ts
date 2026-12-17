import { describe, expect, it } from 'vitest';
import { parseRetryAfter, readRetryDelayMs, shouldRetryRead } from '../src/index.js';

describe('retrying reads (scenario F: a slow or busy server)', () => {
  it('retries a busy server (429) three times and a failing or unreachable one twice', () => {
    expect([0, 1, 2, 3].map((n) => shouldRetryRead(n, { status: 429 }))).toEqual([true, true, true, false]);
    expect([0, 1, 2].map((n) => shouldRetryRead(n, { status: 503 }))).toEqual([true, true, false]);
    expect(shouldRetryRead(0, { status: 0 })).toBe(true);
  });

  it('never retries an answer that will not change: not found, forbidden, invalid', () => {
    for (const status of [400, 401, 403, 404, 409, 422]) expect(shouldRetryRead(0, { status })).toBe(false);
  });

  it('waits as long as the server asks, within 15 seconds, otherwise 1, 2, 4 seconds', () => {
    expect(readRetryDelayMs(0, { status: 429, retryAfterSeconds: 3 })).toBe(3000);
    expect(readRetryDelayMs(0, { status: 429, retryAfterSeconds: 120 })).toBe(15_000);
    expect([0, 1, 2].map((n) => readRetryDelayMs(n, { status: 503 }))).toEqual([1000, 2000, 4000]);
    expect(readRetryDelayMs(10, { status: 0 })).toBe(15_000);
  });

  it('reads Retry-After as seconds or as a date', () => {
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(parseRetryAfter('5', now)).toBe(5);
    expect(parseRetryAfter('Fri, 18 Dec 2026 10:00:07 GMT', now)).toBe(7);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('-1', now)).toBeNull();
  });
});
