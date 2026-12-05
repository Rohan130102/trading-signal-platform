import { z } from 'zod';

/**
 * How long a trade is meant to be held. Chosen by the desk when publishing, shown on every card and alert,
 * and filterable everywhere. Trades published before this existed have no type: they are never labelled,
 * and nothing about them is guessed.
 */
export const TRADE_TYPES = ['SCALPING', 'INTRADAY', 'SWING'] as const;
export type TradeType = (typeof TRADE_TYPES)[number];

/** What a new signal starts as when the desk does not change it. */
export const DEFAULT_TRADE_TYPE: TradeType = 'INTRADAY';

export const TRADE_TYPE_LABELS: Record<TradeType, string> = {
  SCALPING: 'Scalping',
  INTRADAY: 'Intraday',
  SWING: 'Swing',
};

export const TRADE_TYPE_HINTS: Record<TradeType, string> = {
  SCALPING: 'Minutes. Fast entries and exits.',
  INTRADAY: 'Closed within the trading day.',
  SWING: 'Held across days.',
};

export const tradeTypeSchema = z.enum(TRADE_TYPES);

/** Older clients and stored filters may send anything: unknown values mean "no type filter". */
export function parseTradeType(value: unknown): TradeType | null {
  return typeof value === 'string' && (TRADE_TYPES as readonly string[]).includes(value) ? (value as TradeType) : null;
}

/** "SCALPING · BUY NIFTY". A trade without a type keeps its title unchanged. */
export function withTradeTypePrefix(title: string, type: TradeType | null | undefined): string {
  if (!type) return title;
  const prefix = `${type} · `;
  return title.startsWith(prefix) ? title : `${prefix}${title}`;
}

/**
 * Scalping alerts are the most time-sensitive, so they ask the push services for prompt delivery. This
 * never overrides what the person chose: muted categories stay muted, and Do Not Disturb still applies.
 */
export function isTimeSensitiveType(type: TradeType | null | undefined): boolean {
  return type === 'SCALPING';
}

/* ---------- Currency symbols in alert text ---------- */

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
};

/** The symbol written before a price in alerts, or an empty string for currencies without a common one. */
export function currencySymbol(quoteCurrency: string | null | undefined): string {
  return quoteCurrency ? (CURRENCY_SYMBOLS[quoteCurrency.toUpperCase()] ?? '') : '';
}
