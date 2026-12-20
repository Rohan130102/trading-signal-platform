import { DateTime } from 'luxon';
import { z } from 'zod';
import { canon, decimalPlaces, type DecimalString, isDecimalLiteral, toDec } from './decimal.js';
import type { Issue } from './instrument.js';
import type { Direction } from './signal.js';

/**
 * Option contracts. Any instrument with options switched on (BTC/USD, NIFTY) carries the contract on each options
 * trade: expiry, strike and call or put, with the venue and the underlying. Buying or selling is the trade's
 * direction, stored on its own, so all four combinations exist. Prices on such a trade are premiums.
 */

/** Stored values: CE is a call, PE a put, whatever the venue calls them. */
export const OPTION_RIGHTS = ['CE', 'PE'] as const;
export type OptionRight = (typeof OPTION_RIGHTS)[number];

export const OPTION_RIGHT_LABELS: Record<OptionRight, string> = { CE: 'Call', PE: 'Put' };

/**
 * How a venue names calls and puts in a contract: "BTC/USD 100000 CALL" or, on Indian exchanges, "NIFTY 24500 CE".
 * Set per instrument; a trade keeps the one it was published with.
 */
export const OPTION_LABEL_STYLES = ['CALL_PUT', 'CE_PE'] as const;
export type OptionLabels = (typeof OPTION_LABEL_STYLES)[number];
export const OPTION_LABEL_STYLE_LABELS: Record<OptionLabels, string> = {
  CALL_PUT: 'CALL / PUT',
  CE_PE: 'CE / PE',
};

/** "CALL" or "CE", as the venue writes it. Records from before styles existed are CE/PE. */
export function rightCode(right: OptionRight, labels: OptionLabels = 'CE_PE'): string {
  if (labels === 'CE_PE') return right;
  return right === 'CE' ? 'CALL' : 'PUT';
}

/** The four ways to trade an option, in the order the composer shows them: a two-by-two grid. */
export const OPTION_STRATEGIES = [
  { direction: 'BUY', right: 'CE' },
  { direction: 'BUY', right: 'PE' },
  { direction: 'SELL', right: 'CE' },
  { direction: 'SELL', right: 'PE' },
] as const satisfies readonly { direction: Direction; right: OptionRight }[];

export interface OptionContract {
  /** Expiry date, YYYY-MM-DD, as the exchange states it. */
  expiry: string;
  strike: DecimalString;
  right: OptionRight;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const optionContractSchema = z.strictObject({
  expiry: z.string().trim().regex(ISO_DATE, 'Choose the expiry date'),
  strike: z
    .string()
    .trim()
    .refine((v) => isDecimalLiteral(v), 'Enter the strike as a plain number such as 24500'),
  right: z.enum(OPTION_RIGHTS),
});

/**
 * Checks a contract when a signal is published. The expiry must be a real date, today or later in the desk's time
 * zone; nothing assumes which weekdays an underlying expires on. The strike must be positive and no more precise
 * than the instrument's prices.
 */
export function validateOptionContract(
  contract: OptionContract,
  opts: { pricePrecision: number; timezone: string; now?: Date },
): Issue[] {
  const issues: Issue[] = [];
  const expiry = DateTime.fromISO(contract.expiry, { zone: opts.timezone });
  if (!ISO_DATE.test(contract.expiry) || !expiry.isValid) {
    issues.push({ field: 'option.expiry', code: 'INVALID_DATE', message: 'Choose a valid expiry date.' });
  } else {
    const today = DateTime.fromJSDate(opts.now ?? new Date())
      .setZone(opts.timezone)
      .startOf('day');
    if (expiry.startOf('day') < today) {
      issues.push({ field: 'option.expiry', code: 'EXPIRED', message: 'That contract has already expired.' });
    }
  }
  if (!isDecimalLiteral(contract.strike) || toDec(contract.strike).lessThanOrEqualTo(0)) {
    issues.push({ field: 'option.strike', code: 'NOT_POSITIVE', message: 'The strike must be greater than zero.' });
  } else if (decimalPlaces(contract.strike) > opts.pricePrecision) {
    issues.push({
      field: 'option.strike',
      code: 'TOO_PRECISE',
      message: `The strike allows at most ${opts.pricePrecision} decimal places.`,
    });
  }
  return issues;
}

/** The contract in canonical form, so equal contracts compare equal. */
export function canonicalContract(contract: OptionContract): OptionContract {
  return { expiry: contract.expiry.trim(), strike: canon(contract.strike), right: contract.right };
}

/**
 * The identity of a contract: underlying, venue, expiry, strike and call or put. Two contracts that differ in any of
 * them, such as the same strike on two expiries, are different contracts.
 */
export function contractKey(symbol: string, exchange: string | null | undefined, contract: OptionContract): string {
  const c = canonicalContract(contract);
  return [symbol, exchange ?? '', c.expiry, c.strike, c.right].join('|');
}

/** "24 DEC", with the year when it is not the current one. */
/** Today's date (YYYY-MM-DD) in the desk's time zone: the earliest expiry a new contract may have. */
export function todayInZone(timezone: string, now: Date = new Date()): string {
  return DateTime.fromJSDate(now).setZone(timezone).toISODate() ?? now.toISOString().slice(0, 10);
}

/** "Wed 31 Dec 2026": an expiry written out in full, for the contract preview. */
export function formatExpiryLong(expiry: string): string {
  const d = DateTime.fromISO(expiry, { zone: 'utc' });
  return d.isValid ? d.toFormat('ccc d LLL yyyy') : expiry;
}

/**
 * The contract being composed, in words: "SELL BTC/USD 100000 CALL · Expiry Wed 31 Dec 2026". Null until the side,
 * call or put, the expiry and the strike are all there.
 */
export function contractPreview(input: {
  symbol: string;
  direction: Direction | null;
  right: OptionRight | null;
  expiry: string;
  strike: string;
  labels?: OptionLabels;
}): string | null {
  const strike = input.strike.trim();
  if (!input.direction || !input.right || !input.expiry.trim() || !isDecimalLiteral(strike)) return null;
  const contract = `${input.direction} ${input.symbol} ${canon(strike)} ${rightCode(input.right, input.labels)}`;
  return `${contract} · Expiry ${formatExpiryLong(input.expiry.trim())}`;
}

export function formatExpiry(expiry: string, now: Date = new Date()): string {
  const d = DateTime.fromISO(expiry, { zone: 'utc' });
  if (!d.isValid) return expiry;
  const sameYear = d.year === DateTime.fromJSDate(now).toUTC().year;
  return d.toFormat(sameYear ? 'd LLL' : 'd LLL yyyy').toUpperCase();
}

/** "NIFTY 24500 CE" or "BTC/USD 100000 CALL". */
export function contractLabel(symbol: string, contract: OptionContract, labels?: OptionLabels): string {
  return `${symbol} ${canon(contract.strike)} ${rightCode(contract.right, labels)}`;
}

/** "NIFTY 24500 CE · 24 DEC": how template alerts and lists name an options trade. */
export function optionInstrumentLabel(
  symbol: string,
  contract: OptionContract,
  now?: Date,
  labels?: OptionLabels,
): string {
  return `${contractLabel(symbol, contract, labels)} · ${formatExpiry(contract.expiry, now)}`;
}

/** A contract as the API returns it on a trade: with the naming the trade was published with. */
export type TradeOption = OptionContract & { labels?: OptionLabels };

/** What a trade is called on cards and lists: its contract for options ("NIFTY 24500 CE"), otherwise its symbol. */
export function tradeName(trade: { symbol: string; option?: TradeOption | null }): string {
  return trade.option ? contractLabel(trade.symbol, trade.option, trade.option.labels) : trade.symbol;
}

/** "Regular BUY", or the options strategy: how a trade's kind is named beside its instrument. */
export function tradeKindLabel(trade: { direction: Direction | null; option?: OptionContract | null }): string {
  if (trade.option && trade.direction) return optionStrategyLabel(trade.direction, trade.option.right);
  return trade.direction ? `Regular ${trade.direction}` : 'Regular';
}

/** "Buy Call", "Sell Put" and the other two. */
export function optionStrategyLabel(direction: Direction, right: OptionRight): string {
  return `${direction === 'BUY' ? 'Buy' : 'Sell'} ${OPTION_RIGHT_LABELS[right]}`;
}

/** "OPTIONS BUY" or "OPTIONS SELL", for alerts. */
export function optionsSideLabel(direction: Direction): string {
  return `OPTIONS ${direction}`;
}

/**
 * The alert for a new options signal, in the desk's format:
 *
 *   PRIORITY · OPTIONS BUY
 *   NIFTY 24500 CE
 *   Expiry: 24 DEC
 *   Entry: ₹100 | SL: ₹80
 *
 * followed by the targets and the comment. Type, positional and trial marks go first, as on every alert.
 */
export function optionSignalAlert(input: {
  prefix: string;
  priority: 'NORMAL' | 'PRIORITY';
  direction: Direction;
  symbol: string;
  option: OptionContract;
  labels?: OptionLabels;
  entry: string;
  stop: string | null;
  targets: string[];
  comment: string | null;
  now?: Date;
}): { title: string; body: string } {
  const title = `${input.prefix}${input.priority === 'PRIORITY' ? 'PRIORITY · ' : ''}${optionsSideLabel(input.direction)}`;
  const lines = [
    contractLabel(input.symbol, input.option, input.labels),
    `Expiry: ${formatExpiry(input.option.expiry, input.now)}`,
    input.stop ? `Entry: ${input.entry} | SL: ${input.stop}` : `Entry: ${input.entry}`,
    ...input.targets.map((t, i) => `Target ${i + 1}: ${t}`),
    ...(input.comment ? [input.comment] : []),
  ];
  return { title, body: lines.join('\n') };
}
