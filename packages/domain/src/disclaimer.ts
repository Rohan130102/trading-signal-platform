import type { TradeCategory } from './trade-type.js';

/**
 * The risk disclaimer every trade page links to, kept here once for the web and the phone. Draft wording,
 * subject to legal and regulatory review. It does not replace any registration, mandatory disclosure or
 * acknowledgement the service needs: those stay where they are (the platform's risk disclosure and regulatory
 * statement), and nothing here makes a claim about regulatory status.
 *
 * Change the text by publishing a new version: the version travels with the text, so a screen or a support
 * conversation can say which wording someone saw.
 */
export const TRADE_DISCLAIMER_VERSION = '2026-12-05';

export const STANDARD_TRADE_DISCLAIMER =
  'Trading in financial markets involves risk, including the possible loss of invested capital. SignalEx provides trading signals and market information that do not guarantee returns. Actual execution prices and outcomes may vary due to market conditions, liquidity, slippage and individual trading decisions. Users should independently evaluate each opportunity and trade according to their financial circumstances and risk tolerance. Past performance does not guarantee future results.';

export const POSITIONAL_TRADE_DISCLAIMER =
  'Positional trading opportunities may involve wider stop-loss levels, larger price fluctuations, longer holding periods and additional overnight or market-gap risks where applicable. Participation is optional. Users should independently assess the suitability of the opportunity and manage their position size accordingly.';

export interface TradeDisclaimer {
  version: string;
  title: string;
  paragraphs: string[];
}

/** The disclaimer for a trade of this category: the standard text, and for a positional trade its addition. */
export function tradeDisclaimer(category: TradeCategory | null | undefined): TradeDisclaimer {
  const positional = category === 'POSITIONAL';
  return {
    version: TRADE_DISCLAIMER_VERSION,
    title: positional ? 'Positional trade disclaimer' : 'Trade disclaimer',
    paragraphs: positional ? [STANDARD_TRADE_DISCLAIMER, POSITIONAL_TRADE_DISCLAIMER] : [STANDARD_TRADE_DISCLAIMER],
  };
}
