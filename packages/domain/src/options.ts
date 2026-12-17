import { DateTime } from 'luxon';
import { z } from 'zod';
import { canon, decimalPlaces, type DecimalString, isDecimalLiteral, toDec } from './decimal.js';
import type { Issue } from './instrument.js';
import type { Direction } from './signal.js';

/**
 * Option contracts. An options instrument (an underlying such as NIFTY, with its exchange, tick size and lot size)
 * carries the contract on each trade: expiry, strike and call or put. Buying or selling is the trade's direction,
 * chosen on its own, so all four combinations exist. Prices on such a trade are premiums.
 */

export const OPTION_RIGHTS = ['CE', 'PE'] as const;
export type OptionRight = (typeof OPTION_RIGHTS)[number];

export const OPTION_RIGHT_LABELS: Record<OptionRight, string> = { CE: 'Call', PE: 'Put' };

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
export function formatExpiry(expiry: string, now: Date = new Date()): string {
  const d = DateTime.fromISO(expiry, { zone: 'utc' });
  if (!d.isValid) return expiry;
  const sameYear = d.year === DateTime.fromJSDate(now).toUTC().year;
  return d.toFormat(sameYear ? 'd LLL' : 'd LLL yyyy').toUpperCase();
}

/** "NIFTY 24500 CE". */
export function contractLabel(symbol: string, contract: OptionContract): string {
  return `${symbol} ${canon(contract.strike)} ${contract.right}`;
}

/** "NIFTY 24500 CE · 24 DEC": how template alerts and lists name an options trade. */
export function optionInstrumentLabel(symbol: string, contract: OptionContract, now?: Date): string {
  return `${contractLabel(symbol, contract)} · ${formatExpiry(contract.expiry, now)}`;
}

/** What a trade is called on cards and lists: its contract for options ("NIFTY 24500 CE"), otherwise its symbol. */
export function tradeName(trade: { symbol: string; option?: OptionContract | null }): string {
  return trade.option ? contractLabel(trade.symbol, trade.option) : trade.symbol;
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
  entry: string;
  stop: string | null;
  targets: string[];
  comment: string | null;
  now?: Date;
}): { title: string; body: string } {
  const title = `${input.prefix}${input.priority === 'PRIORITY' ? 'PRIORITY · ' : ''}${optionsSideLabel(input.direction)}`;
  const lines = [
    contractLabel(input.symbol, input.option),
    `Expiry: ${formatExpiry(input.option.expiry, input.now)}`,
    input.stop ? `Entry: ${input.entry} | SL: ${input.stop}` : `Entry: ${input.entry}`,
    ...input.targets.map((t, i) => `Target ${i + 1}: ${t}`),
    ...(input.comment ? [input.comment] : []),
  ];
  return { title, body: lines.join('\n') };
}
