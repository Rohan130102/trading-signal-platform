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

/* ---------- Category and publishing mode ---------- */

/**
 * Regular trades are the everyday signals. Positional trades ("Big Moves") allow wider stops, larger targets and
 * longer holds, are shown in their own section, and have their own public record. Independent of the trade type,
 * the priority and the publishing mode. Trades published before categories existed are regular.
 */
export const TRADE_CATEGORIES = ['REGULAR', 'POSITIONAL'] as const;
export type TradeCategory = (typeof TRADE_CATEGORIES)[number];
export const DEFAULT_TRADE_CATEGORY: TradeCategory = 'REGULAR';

export const TRADE_CATEGORY_LABELS: Record<TradeCategory, string> = {
  REGULAR: 'Regular',
  POSITIONAL: 'Positional',
};

/** The short supporting label for positional trades. */
export const POSITIONAL_SUBLABEL = 'Big Moves';

/** Shown once on a positional trade, never as a promise. */
export const POSITIONAL_RISK_NOTE = 'Higher-risk opportunity. Participation is optional.';

/**
 * LIVE goes to subscribers. TRIAL is an internal test: administrators only, never in a subscriber list, alert,
 * live update, image, count or public figure. Fixed when published: a trial can never become live, and the
 * database refuses the change.
 */
export const PUBLISH_MODES = ['LIVE', 'TRIAL'] as const;
export type PublishMode = (typeof PUBLISH_MODES)[number];

export function parseTradeCategory(value: unknown): TradeCategory | null {
  return typeof value === 'string' && (TRADE_CATEGORIES as readonly string[]).includes(value)
    ? (value as TradeCategory)
    : null;
}

/**
 * What an alert title starts with: "TRIAL · " on a test, then "POSITIONAL · " on a positional trade, otherwise
 * its trade type ("SCALPING · "). A legacy trade with neither keeps its title unchanged.
 */
export function alertPrefix(trade: {
  tradeType?: TradeType | null;
  category?: TradeCategory | null;
  publishMode?: PublishMode | null;
}): string {
  const parts: string[] = [];
  if (trade.publishMode === 'TRIAL') parts.push('TRIAL');
  if (trade.category === 'POSITIONAL') parts.push('POSITIONAL');
  else if (trade.tradeType) parts.push(trade.tradeType);
  return parts.map((part) => `${part} · `).join('');
}

/** "POSITIONAL · BUY XAU/USD". Applying it twice changes nothing. */
export function withAlertPrefix(title: string, trade: Parameters<typeof alertPrefix>[0]): string {
  const prefix = alertPrefix(trade);
  return prefix === '' || title.startsWith(prefix) ? title : `${prefix}${title}`;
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
