/**
 * When the phone and web apps retry a read, and what they say when one cannot load. One rule for both, so the two
 * never drift apart.
 */

export interface RetryableError {
  /** 0 when the server could not be reached. */
  status: number;
  /** Seconds the server asked to wait (Retry-After), when it said. */
  retryAfterSeconds?: number | null;
}

const MAX_DELAY_MS = 15_000;

/**
 * Reads are retried when the server could not be reached, failed (5xx) or asked to slow down (429). Nothing else is
 * retried: a 404 or 403 will not change by asking again.
 */
export function shouldRetryRead(failures: number, error: RetryableError): boolean {
  if (error.status === 429) return failures < 3;
  return (error.status === 0 || error.status >= 500) && failures < 2;
}

/** Waits as long as the server asked (within reason), otherwise 1, 2, 4... seconds. */
export function readRetryDelayMs(failures: number, error: RetryableError): number {
  if (error.status === 429 && error.retryAfterSeconds && error.retryAfterSeconds > 0) {
    return Math.min(error.retryAfterSeconds * 1000, MAX_DELAY_MS);
  }
  return Math.min(1000 * 2 ** failures, MAX_DELAY_MS);
}

/** Reads the Retry-After header: seconds, or an HTTP date. */
export function parseRetryAfter(header: string | null | undefined, now: number = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds : null;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

export const BUSY_TITLE = 'Busy right now';
export const BUSY_MESSAGE = 'Too many requests reached the server at once. Wait a moment, then try again.';

/**
 * Said when a trade cannot be opened from this account. The server answers "not found" both for a trade that does
 * not exist and for one this account may not see, so neither is confirmed to the reader.
 */
export const TRADE_UNAVAILABLE_TITLE = 'This trade is not available on your account';
export const TRADE_UNAVAILABLE_MESSAGE =
  'It may have been published outside your membership, or withdrawn by the desk. Your Signals list shows every trade you can open.';
