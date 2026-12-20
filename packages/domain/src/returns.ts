import { DateTime } from 'luxon';
import { canon, Dec, type DecimalString, groupThousands, isDecimalLiteral, toDec } from './decimal.js';
import type { Issue } from './instrument.js';
import type { Direction } from './signal.js';

/**
 * Percentage returns of finished signals: the one calculation every screen, the history, the notifications and the
 * public record use. Nothing here is a fill or an account result. It measures a signal from its recorded entry to
 * its recorded exits under the financial terms the trade was published with (or, for older trades, the reference
 * terms the desk chose, marked as such), so a later change to an instrument never rewrites a past result.
 */

/** Bumped whenever a formula below changes. Returned beside every result. */
export const ROI_CALCULATION_VERSION = 'roi-v1';

/**
 * LEVERAGED_PRICE_MOVE: crypto, commodities, forex. Net ROI % = (move / entry x 100 x leverage) - (brokerage % x
 * leverage). OPTION_PREMIUM: options. Buying is measured on the premium paid; selling on a margin for one lot.
 */
export const ROI_MODELS = ['LEVERAGED_PRICE_MOVE', 'OPTION_PREMIUM'] as const;
export type RoiModel = (typeof ROI_MODELS)[number];

export const ROI_MODEL_LABELS: Record<RoiModel, string> = {
  LEVERAGED_PRICE_MOVE: 'Leveraged price movement',
  OPTION_PREMIUM: 'Option premium',
};

/**
 * PERCENT: a percentage of the entry value, entered as a percentage (0.07 means 0.07%). Either one combined rate for
 * entry and exit together, or separate entry and exit rates that are added. FIXED_PER_ORDER and FIXED_PER_LOT: an
 * amount in the instrument's currency on each of the two orders; results are for one lot, so both come to two
 * charges per trade.
 */
export const BROKERAGE_MODELS = ['PERCENT', 'FIXED_PER_ORDER', 'FIXED_PER_LOT'] as const;
export type BrokerageModel = (typeof BROKERAGE_MODELS)[number];

export const BROKERAGE_MODEL_LABELS: Record<BrokerageModel, string> = {
  PERCENT: 'Percentage of value',
  FIXED_PER_ORDER: 'Fixed amount per order',
  FIXED_PER_LOT: 'Fixed amount per lot, per order',
};

/**
 * Instrument types as recorded on trades. INDEX_OPTION and STOCK_OPTION are from before trading methods, when options
 * were a type; new instruments use ASSET_CLASSES (trading-methods.ts) with options switched on as a method.
 */
export const INSTRUMENT_TYPES = [
  'CRYPTO',
  'COMMODITY',
  'FOREX',
  'INDEX_OPTION',
  'STOCK_OPTION',
  'INDEX',
  'EQUITY',
  'FUTURE',
  'OTHER',
] as const;
export type InstrumentType = (typeof INSTRUMENT_TYPES)[number];

export const INSTRUMENT_TYPE_LABELS: Record<InstrumentType, string> = {
  CRYPTO: 'Cryptocurrency',
  COMMODITY: 'Commodity',
  FOREX: 'Forex',
  INDEX_OPTION: 'Index options',
  STOCK_OPTION: 'Stock options',
  INDEX: 'Index',
  EQUITY: 'Equity',
  FUTURE: 'Futures',
  OTHER: 'Other',
};

export function isOptionType(assetClass: string | null | undefined): boolean {
  return assetClass === 'INDEX_OPTION' || assetClass === 'STOCK_OPTION';
}

/** The ROI model an instrument type uses unless an administrator chooses otherwise. */
export function defaultRoiModel(assetClass: string): RoiModel | null {
  if (isOptionType(assetClass)) return 'OPTION_PREMIUM';
  if (['CRYPTO', 'COMMODITY', 'FOREX', 'INDEX', 'FUTURE'].includes(assetClass)) return 'LEVERAGED_PRICE_MOVE';
  return null;
}

/** What an administrator configures on an instrument. Every field may be missing: a missing value is never zero. */
export interface FinancialConfig {
  roiModel: RoiModel | null;
  /** Reference leverage, such as 170 for 170x. */
  leverage: DecimalString | null;
  brokerageModel: BrokerageModel | null;
  /** Percent, entry and exit together: 0.07 means 0.07%. */
  brokerageRoundTripPct: DecimalString | null;
  /** Percent on entry and on exit, when charged separately. Their sum is the combined rate. */
  brokerageEntryPct: DecimalString | null;
  brokerageExitPct: DecimalString | null;
  /** In the instrument's currency, per order (or per lot per order). */
  brokerageFixed: DecimalString | null;
  /** Units per lot, for options and other lot-based contracts. */
  lotSize: DecimalString | null;
  /** Margin for one lot, in the instrument's currency. Needed for the return on margin of an option sale. */
  referenceMargin: DecimalString | null;
}

export const EMPTY_FINANCIAL_CONFIG: FinancialConfig = {
  roiModel: null,
  leverage: null,
  brokerageModel: null,
  brokerageRoundTripPct: null,
  brokerageEntryPct: null,
  brokerageExitPct: null,
  brokerageFixed: null,
  lotSize: null,
  referenceMargin: null,
};

/**
 * PUBLICATION: copied from the instrument when the trade was published. REFERENCE_BACKFILL: added later to a trade
 * published before instruments had financial terms, using reference assumptions the desk chose. Never a record of
 * the leverage or charges anyone actually had.
 */
export const FINANCIAL_TERMS_SOURCES = ['PUBLICATION', 'REFERENCE_BACKFILL'] as const;
export type FinancialTermsSource = (typeof FINANCIAL_TERMS_SOURCES)[number];

/** The immutable financial terms stored on a trade. */
export interface FinancialTerms extends FinancialConfig {
  source: FinancialTermsSource;
  symbol: string;
  instrumentType: string;
  currency: string;
  /** The instrument's financial configuration version these terms were copied from. */
  configVersion: number;
  calculationVersion: string;
  recordedAt: string;
}

/** The combined entry-and-exit percentage, or null when no percentage brokerage is configured. */
export function combinedBrokeragePct(config: FinancialConfig): Dec | null {
  if (config.brokerageModel !== 'PERCENT') return null;
  if (config.brokerageRoundTripPct !== null) return toDec(config.brokerageRoundTripPct);
  if (config.brokerageEntryPct !== null && config.brokerageExitPct !== null) {
    return toDec(config.brokerageEntryPct).plus(toDec(config.brokerageExitPct));
  }
  return null;
}

/**
 * What brokerage takes off every leveraged trade's return, in percentage points: the combined entry-and-exit
 * brokerage times the reference leverage (0.07% × 170 = 11.90). The same subtraction the returns engine makes for
 * the leveraged price-move model, on wins and losses alike. Null unless that model has both a leverage and a
 * percentage brokerage.
 */
export function leveragedBrokerageImpactPct(config: FinancialConfig): Dec | null {
  if (config.roiModel !== 'LEVERAGED_PRICE_MOVE' || config.leverage === null) return null;
  const brokerage = combinedBrokeragePct(config);
  return brokerage === null ? null : brokerage.times(toDec(config.leverage));
}

const MAX_LEVERAGE = new Dec(10000);
const MAX_PERCENT = new Dec(100);

/**
 * Checks the values an administrator typed. Missing values are allowed (results then say what is missing); invalid
 * ones are not: negative, non-numeric, out of range, or a model that does not fit the instrument type.
 */
/**
 * `method` is the trading method these settings are for (REGULAR or OPTIONS). An instrument type from before trading
 * methods (INDEX_OPTION, STOCK_OPTION, CRYPTO...) is still understood: option types mean options.
 */
export function validateFinancialConfig(config: FinancialConfig, method: string): Issue[] {
  const issues: Issue[] = [];
  const number = (field: keyof FinancialConfig, label: string, value: string | null, opts: { zero: boolean }) => {
    if (value === null) return null;
    if (!isDecimalLiteral(value)) {
      issues.push({ field, code: 'INVALID_NUMBER', message: `${label} must be a plain number.` });
      return null;
    }
    const d = toDec(value);
    if (d.isNegative() || (!opts.zero && d.isZero())) {
      issues.push({
        field,
        code: 'NOT_POSITIVE',
        message: `${label} must be ${opts.zero ? 'zero or more' : 'greater than zero'}.`,
      });
      return null;
    }
    return d;
  };
  const leverage = number('leverage', 'Leverage', config.leverage, { zero: false });
  if (leverage && leverage.greaterThan(MAX_LEVERAGE)) {
    issues.push({ field: 'leverage', code: 'TOO_LARGE', message: 'Leverage must be 10,000 or less.' });
  }
  for (const [field, label] of [
    ['brokerageRoundTripPct', 'Combined brokerage'],
    ['brokerageEntryPct', 'Entry brokerage'],
    ['brokerageExitPct', 'Exit brokerage'],
  ] as const) {
    const pct = number(field, label, config[field], { zero: true });
    if (pct && pct.greaterThanOrEqualTo(MAX_PERCENT)) {
      issues.push({ field, code: 'TOO_LARGE', message: `${label} is a percentage: enter 0.07 for 0.07%.` });
    }
  }
  number('brokerageFixed', 'Fixed brokerage', config.brokerageFixed, { zero: true });
  number('lotSize', 'Lot size', config.lotSize, { zero: false });
  number('referenceMargin', 'Margin per lot', config.referenceMargin, { zero: false });
  if (issues.length > 0) return issues;

  const option = method === 'OPTIONS' || isOptionType(method);
  if (config.roiModel === 'OPTION_PREMIUM' && !option) {
    issues.push({ field: 'roiModel', code: 'MODEL_MISMATCH', message: 'The option premium model is for options.' });
  }
  if (config.roiModel === 'LEVERAGED_PRICE_MOVE' && option) {
    issues.push({
      field: 'roiModel',
      code: 'MODEL_MISMATCH',
      message: 'Options are measured on their premium, not with leverage.',
    });
  }
  if (option && config.leverage !== null) {
    issues.push({ field: 'leverage', code: 'NOT_APPLICABLE', message: 'Options do not use a leverage setting.' });
  }
  const split = config.brokerageEntryPct !== null || config.brokerageExitPct !== null;
  if (config.brokerageModel === 'PERCENT') {
    if (config.brokerageRoundTripPct !== null && split) {
      issues.push({
        field: 'brokerageRoundTripPct',
        code: 'AMBIGUOUS',
        message: 'Enter either one combined rate or separate entry and exit rates, not both.',
      });
    } else if (split && (config.brokerageEntryPct === null || config.brokerageExitPct === null)) {
      issues.push({
        field: config.brokerageEntryPct === null ? 'brokerageEntryPct' : 'brokerageExitPct',
        code: 'REQUIRED',
        message: 'Enter both the entry and the exit rate.',
      });
    }
    if (config.brokerageFixed !== null) {
      issues.push({ field: 'brokerageFixed', code: 'NOT_APPLICABLE', message: 'A fixed amount needs a fixed model.' });
    }
  } else if (config.brokerageModel === 'FIXED_PER_ORDER' || config.brokerageModel === 'FIXED_PER_LOT') {
    if (config.brokerageRoundTripPct !== null || split) {
      issues.push({
        field: 'brokerageRoundTripPct',
        code: 'NOT_APPLICABLE',
        message: 'Percentages need the percentage model.',
      });
    }
  } else if (config.brokerageRoundTripPct !== null || split || config.brokerageFixed !== null) {
    issues.push({ field: 'brokerageModel', code: 'REQUIRED', message: 'Choose how brokerage is charged.' });
  }
  return issues;
}

/* ---------- One trade ---------- */

export type ReturnsStatus = 'AVAILABLE' | 'GROSS_ONLY' | 'UNAVAILABLE';

/** Why a figure is missing. Each comes with a sentence for the reader. */
export const RETURNS_GAPS = [
  'NOT_FINISHED',
  'NO_RESULT',
  'NO_TERMS',
  'MODEL_NOT_SET',
  'LEVERAGE_MISSING',
  'BROKERAGE_MISSING',
  'LOT_SIZE_MISSING',
  'MARGIN_MISSING',
  'FIXED_NEEDS_LOTS',
] as const;
export type ReturnsGap = (typeof RETURNS_GAPS)[number];

export const RETURNS_GAP_TEXT: Record<ReturnsGap, string> = {
  NOT_FINISHED: 'Returns are shown once the trade has fully closed.',
  NO_RESULT: 'This trade has no measurable result, so it has no return.',
  NO_TERMS: 'No leverage or brokerage was set for this instrument when the trade was published.',
  MODEL_NOT_SET: 'No return model was set for this instrument when the trade was published.',
  LEVERAGE_MISSING: 'No leverage was set for this instrument when the trade was published.',
  BROKERAGE_MISSING: 'No brokerage was set for this instrument, so only the result before charges is shown.',
  LOT_SIZE_MISSING: 'No lot size was set for this instrument, so charges per lot cannot be applied.',
  MARGIN_MISSING: 'No margin per lot was set, so the return on margin of this option sale cannot be calculated.',
  FIXED_NEEDS_LOTS: 'Fixed charges need a lot size and are not applied to leveraged price returns.',
};

export interface ClosureLeg {
  /** Share of the position closed, in (0, 1]. */
  fraction: DecimalString;
  exitPrice: DecimalString;
  /** Entry the closure was measured from. Null: no measurable entry. */
  entryPrice: DecimalString | null;
}

export interface ReturnsInput {
  terms: FinancialTerms | null;
  direction: Direction;
  /** The trade's current (not superseded) closures. */
  closures: readonly ClosureLeg[];
  fullyClosed: boolean;
}

export type OutcomeAfterCharges = 'PROFIT' | 'LOSS' | 'BREAKEVEN';

/** Every figure is an exact decimal string; percentages are in percent (56.1 means 56.1%). */
export interface TradeReturns {
  status: ReturnsStatus;
  gap: ReturnsGap | null;
  model: RoiModel | null;
  source: FinancialTermsSource | null;
  calculationVersion: string;
  /** Entry measured from: the recorded entry, weighted by the share each exit closed when there were several. */
  entryPrice: DecimalString | null;
  /** Exit price averaged by the share each exit closed. */
  exitPrice: DecimalString | null;
  /** Signed price movement in favour of the trade (price units, not instrument points). */
  priceMove: DecimalString | null;
  /** Movement as a percentage of the entry. For an option sale, the premium change (not a return on capital). */
  priceMovePct: DecimalString | null;
  leverage: DecimalString | null;
  /** Combined entry-and-exit brokerage in percent, when charged as a percentage. */
  brokeragePct: DecimalString | null;
  /** Fixed charges for one lot, entry and exit together. */
  fixedCharges: DecimalString | null;
  lotSize: DecimalString | null;
  /** Option sale: the margin for one lot the return is measured on. */
  marginPerLot: DecimalString | null;
  grossRoiPct: DecimalString | null;
  /** Charges as a percentage of the capital basis. Always deducted, on wins and losses alike. */
  brokerageImpactPct: DecimalString | null;
  netRoiPct: DecimalString | null;
  /** The result after charges; null when the net return is unavailable. */
  outcomeAfterCharges: OutcomeAfterCharges | null;
  /** How the figure was reached, with the trade's own numbers. Null when nothing could be calculated. */
  formula: string | null;
}

const EXACT = 12;
const exact = (d: Dec): DecimalString => canon(d.toDecimalPlaces(EXACT));
const pctText = (d: Dec | DecimalString) => `${groupThousands(toDec(d).toFixed(2, Dec.ROUND_HALF_EVEN))}%`;
const numText = (d: Dec | DecimalString) => {
  const v = toDec(d);
  return groupThousands(v.decimalPlaces() > 4 ? v.toFixed(4, Dec.ROUND_HALF_EVEN) : v.toFixed());
};

function unavailable(gap: ReturnsGap, base: Partial<TradeReturns> = {}): TradeReturns {
  return {
    status: 'UNAVAILABLE',
    gap,
    model: null,
    source: null,
    calculationVersion: ROI_CALCULATION_VERSION,
    entryPrice: null,
    exitPrice: null,
    priceMove: null,
    priceMovePct: null,
    leverage: null,
    brokeragePct: null,
    fixedCharges: null,
    lotSize: null,
    marginPerLot: null,
    grossRoiPct: null,
    brokerageImpactPct: null,
    netRoiPct: null,
    outcomeAfterCharges: null,
    formula: null,
    ...base,
  };
}

/** What a configuration lacks for a net result, in the order a reader should fix it. */
function missingTerms(config: FinancialConfig, direction: Direction): ReturnsGap[] {
  const gaps: ReturnsGap[] = [];
  if (!config.roiModel) return ['MODEL_NOT_SET'];
  if (config.roiModel === 'LEVERAGED_PRICE_MOVE') {
    if (config.leverage === null) gaps.push('LEVERAGE_MISSING');
    if (config.brokerageModel !== 'PERCENT' && config.brokerageModel !== null) gaps.push('FIXED_NEEDS_LOTS');
    else if (combinedBrokeragePct(config) === null) gaps.push('BROKERAGE_MISSING');
    return gaps;
  }
  const fixed = config.brokerageModel === 'FIXED_PER_ORDER' || config.brokerageModel === 'FIXED_PER_LOT';
  if (direction === 'SELL') {
    if (config.lotSize === null) gaps.push('LOT_SIZE_MISSING');
    if (config.referenceMargin === null) gaps.push('MARGIN_MISSING');
  } else if (fixed && config.lotSize === null) gaps.push('LOT_SIZE_MISSING');
  if (fixed ? config.brokerageFixed === null : combinedBrokeragePct(config) === null) gaps.push('BROKERAGE_MISSING');
  return gaps;
}

/** A result with every figure present; the caller fills in the figures. */
function available(base: Partial<TradeReturns>): TradeReturns {
  return { ...unavailable('NO_RESULT', base), status: 'AVAILABLE', gap: null };
}

function outcomeOf(net: Dec): OutcomeAfterCharges {
  return net.greaterThan(0) ? 'PROFIT' : net.lessThan(0) ? 'LOSS' : 'BREAKEVEN';
}

/**
 * The return of one finished trade. Exits are weighted by the share of the position each closed, so a trade with
 * several targets counts its position once, never once per target. Charges are deducted once, for the whole
 * position, on wins and losses alike. Nothing is capped: a modelled loss beyond -100% is reported as calculated,
 * because this is a signal model, not a record of any account.
 */
export function computeTradeReturns(input: ReturnsInput): TradeReturns {
  if (!input.fullyClosed) return unavailable('NOT_FINISHED');
  const legs = input.closures;
  if (legs.length === 0 || legs.some((l) => l.entryPrice === null || toDec(l.entryPrice).lessThanOrEqualTo(0))) {
    return unavailable('NO_RESULT');
  }
  const terms = input.terms;
  const total = legs.reduce((sum, l) => sum.plus(toDec(l.fraction)), new Dec(0));
  if (total.lessThanOrEqualTo(0)) return unavailable('NO_RESULT');

  const sign = input.direction === 'BUY' ? 1 : -1;
  let weightedMove = new Dec(0);
  let weightedPct = new Dec(0);
  let weightedEntry = new Dec(0);
  let weightedExit = new Dec(0);
  for (const leg of legs) {
    const share = toDec(leg.fraction).dividedBy(total);
    const entry = toDec(leg.entryPrice as string);
    const exit = toDec(leg.exitPrice);
    const move = exit.minus(entry).times(sign);
    weightedMove = weightedMove.plus(move.times(share));
    weightedPct = weightedPct.plus(move.dividedBy(entry).times(100).times(share));
    weightedEntry = weightedEntry.plus(entry.times(share));
    weightedExit = weightedExit.plus(exit.times(share));
  }
  const measured = {
    source: terms?.source ?? null,
    entryPrice: exact(weightedEntry),
    exitPrice: exact(weightedExit),
    priceMove: exact(weightedMove),
    priceMovePct: exact(weightedPct),
  };
  if (!terms) return unavailable('NO_TERMS', measured);
  const gaps = missingTerms(terms, input.direction);
  const model = terms.roiModel;
  if (!model) return unavailable('MODEL_NOT_SET', measured);

  const singleEntry = legs.every((l) => toDec(l.entryPrice as string).equals(weightedEntry));
  const moveText = numText(weightedMove);
  const entryText = numText(weightedEntry);

  if (model === 'LEVERAGED_PRICE_MOVE') {
    if (gaps.includes('LEVERAGE_MISSING')) {
      return unavailable('LEVERAGE_MISSING', { ...measured, model });
    }
    const leverage = toDec(terms.leverage as string);
    const gross = weightedPct.times(leverage);
    const brokerage = combinedBrokeragePct(terms);
    const base = {
      ...measured,
      model,
      leverage: canon(leverage),
      grossRoiPct: exact(gross),
    };
    const movePart = singleEntry
      ? `(${moveText} ÷ ${entryText}) × 100 × ${numText(leverage)}`
      : `${pctText(weightedPct)} × ${numText(leverage)}`;
    if (brokerage === null) {
      const gap = gaps.find((g) => g === 'FIXED_NEEDS_LOTS' || g === 'BROKERAGE_MISSING') ?? 'BROKERAGE_MISSING';
      return {
        ...unavailable(gap, base),
        status: 'GROSS_ONLY',
        formula: `${movePart} = ${pctText(gross)} before charges`,
      };
    }
    const impact = brokerage.times(leverage);
    const net = gross.minus(impact);
    return {
      ...available(base),
      brokeragePct: canon(brokerage),
      brokerageImpactPct: exact(impact),
      netRoiPct: exact(net),
      outcomeAfterCharges: outcomeOf(net),
      formula: `(${movePart}) − (${numText(brokerage)} × ${numText(leverage)}) = ${pctText(net)}`,
    };
  }

  // OPTION_PREMIUM
  const fixed = terms.brokerageModel === 'FIXED_PER_ORDER' || terms.brokerageModel === 'FIXED_PER_LOT';
  const brokerage = combinedBrokeragePct(terms);
  const lot = terms.lotSize === null ? null : toDec(terms.lotSize);
  if (input.direction === 'BUY') {
    // Capital: the premium paid. Gross premium return = (exit - entry) / entry x 100.
    const base = { ...measured, model, grossRoiPct: exact(weightedPct), lotSize: lot ? canon(lot) : null };
    const grossPart = singleEntry ? `(${moveText} ÷ ${entryText}) × 100` : pctText(weightedPct);
    let impact: Dec | null = null;
    let fixedCharges: Dec | null = null;
    let chargesText = '';
    if (fixed && terms.brokerageFixed !== null && lot !== null) {
      fixedCharges = toDec(terms.brokerageFixed).times(2);
      const capital = weightedEntry.times(lot);
      impact = fixedCharges.dividedBy(capital).times(100);
      chargesText = `(${numText(fixedCharges)} ÷ (${entryText} × ${numText(lot)}) × 100)`;
    } else if (!fixed && brokerage !== null) {
      impact = brokerage;
      chargesText = numText(brokerage);
    }
    if (impact === null) {
      const gap = gaps[0] ?? 'BROKERAGE_MISSING';
      return {
        ...unavailable(gap, base),
        status: 'GROSS_ONLY',
        formula: `${grossPart} = ${pctText(weightedPct)} before charges`,
      };
    }
    const net = weightedPct.minus(impact);
    return {
      ...available(base),
      brokeragePct: brokerage ? canon(brokerage) : null,
      fixedCharges: fixedCharges ? exact(fixedCharges) : null,
      brokerageImpactPct: exact(impact),
      netRoiPct: exact(net),
      outcomeAfterCharges: outcomeOf(net),
      formula: `${grossPart} − ${chargesText} = ${pctText(net)}`,
    };
  }

  // Option sale: points = entry - exit; return on the margin for one lot. The premium change is shown on its own.
  if (lot === null || terms.referenceMargin === null) {
    return unavailable(lot === null ? 'LOT_SIZE_MISSING' : 'MARGIN_MISSING', {
      ...measured,
      model,
      lotSize: lot ? canon(lot) : null,
    });
  }
  const margin = toDec(terms.referenceMargin);
  const grossPnl = weightedMove.times(lot);
  const gross = grossPnl.dividedBy(margin).times(100);
  const base = {
    ...measured,
    model,
    lotSize: canon(lot),
    marginPerLot: canon(margin),
    grossRoiPct: exact(gross),
  };
  let charges: Dec | null = null;
  let fixedCharges: Dec | null = null;
  if (fixed && terms.brokerageFixed !== null) {
    fixedCharges = toDec(terms.brokerageFixed).times(2);
    charges = fixedCharges;
  } else if (!fixed && brokerage !== null) {
    charges = brokerage.dividedBy(100).times(weightedEntry).times(lot);
  }
  const grossPart = `(${moveText} × ${numText(lot)} ÷ ${numText(margin)}) × 100`;
  if (charges === null) {
    return {
      ...unavailable('BROKERAGE_MISSING', base),
      status: 'GROSS_ONLY',
      formula: `${grossPart} = ${pctText(gross)} before charges`,
    };
  }
  const impact = charges.dividedBy(margin).times(100);
  const net = gross.minus(impact);
  return {
    ...available(base),
    brokeragePct: brokerage && !fixed ? canon(brokerage) : null,
    fixedCharges: fixedCharges ? exact(fixedCharges) : null,
    brokerageImpactPct: exact(impact),
    netRoiPct: exact(net),
    outcomeAfterCharges: outcomeOf(net),
    formula: `((${moveText} × ${numText(lot)}) − ${numText(charges)}) ÷ ${numText(margin)} × 100 = ${pctText(net)}`,
  };
}

/** A percentage for display: two decimals, a sign, and "%". */
export function formatRoi(value: DecimalString | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const d = toDec(value).toDecimalPlaces(2, Dec.ROUND_HALF_EVEN);
  const text = groupThousands(d.abs().toFixed(2));
  return `${d.isNegative() && !d.isZero() ? '−' : d.isZero() ? '' : '+'}${text}%`;
}

/**
 * The result line of a closing alert: "+200 points | +56.10% net ROI". Only a fully closed trade with a calculated
 * net return gets the percentage; otherwise the line has the points alone, or is left out.
 */
export function closedResultLine(points: DecimalString | null, returns: TradeReturns | null): string | null {
  if (points === null) return null;
  const p = toDec(points);
  const pointsText = `${p.greaterThan(0) ? '+' : p.lessThan(0) ? '−' : ''}${groupThousands(
    p.abs().decimalPlaces() > 2 ? p.abs().toFixed(2, Dec.ROUND_HALF_EVEN) : p.abs().toFixed(),
  )} points`;
  return returns?.status === 'AVAILABLE' && returns.netRoiPct !== null
    ? `${pointsText} | ${formatRoi(returns.netRoiPct)} net ROI`
    : pointsText;
}

/** The disclosure shown with every calculation. */
export const RETURNS_DISCLAIMER =
  'Returns are calculated using the reference leverage, recorded signal prices and configured brokerage assumptions. Actual trading returns may differ due to execution prices, slippage, funding, applicable charges and individual position sizing.';

/** Said beside results that use the reference terms added to older trades. */
export const REFERENCE_TERMS_NOTE =
  'This trade was published before instruments had leverage and brokerage settings. Its return uses the reference assumptions the desk set for older trades, not a record of actual leverage or charges.';

/* ---------- Explaining one result ---------- */

export interface ReturnsLine {
  label: string;
  value: string;
}

/**
 * The calculation behind a trade's return, line by line, for the "How this is calculated" panel. Web and phone show
 * exactly these lines, so they cannot explain the same trade differently.
 */
export function explainReturns(
  r: TradeReturns,
  opts: { pricePrecision: number; currencySymbol?: string },
): { lines: ReturnsLine[]; notes: string[] } {
  const price = (v: DecimalString) => groupThousands(toDec(v).toFixed(opts.pricePrecision, Dec.ROUND_HALF_EVEN));
  const signed = (v: DecimalString) => {
    const d = toDec(v);
    const text = groupThousands(d.abs().decimalPlaces() > 4 ? d.abs().toFixed(4) : d.abs().toFixed());
    return `${d.greaterThan(0) ? '+' : d.lessThan(0) ? '−' : ''}${text}`;
  };
  const money = (v: DecimalString) => `${opts.currencySymbol ?? ''}${groupThousands(toDec(v).toFixed(2))}`;
  const lines: ReturnsLine[] = [];
  const notes: string[] = [];
  if (r.model) lines.push({ label: 'Method', value: ROI_MODEL_LABELS[r.model] });
  if (r.entryPrice) lines.push({ label: 'Recorded entry', value: price(r.entryPrice) });
  if (r.exitPrice) lines.push({ label: 'Recorded exit', value: price(r.exitPrice) });
  if (r.priceMove && r.priceMovePct) {
    lines.push({
      label: r.model === 'OPTION_PREMIUM' ? 'Premium change' : 'Price movement',
      value: `${signed(r.priceMove)} (${formatRoi(r.priceMovePct)})`,
    });
  }
  if (r.leverage) lines.push({ label: 'Reference leverage', value: `${groupThousands(toDec(r.leverage).toFixed())}×` });
  if (r.lotSize) lines.push({ label: 'Lot size', value: groupThousands(toDec(r.lotSize).toFixed()) });
  if (r.marginPerLot) lines.push({ label: 'Margin per lot', value: money(r.marginPerLot) });
  if (r.grossRoiPct) lines.push({ label: 'Return before charges', value: formatRoi(r.grossRoiPct) });
  if (r.brokerageImpactPct) {
    const how =
      r.brokeragePct && r.leverage
        ? `${toDec(r.brokeragePct).toFixed()}% × ${toDec(r.leverage).toFixed()} = `
        : r.fixedCharges
          ? `${money(r.fixedCharges)} for entry and exit = `
          : r.brokeragePct
            ? `${toDec(r.brokeragePct).toFixed()}% = `
            : '';
    lines.push({ label: 'Brokerage', value: `${how}${formatRoi(toDec(r.brokerageImpactPct).negated().toFixed())}` });
  }
  if (r.netRoiPct) lines.push({ label: 'Net return', value: formatRoi(r.netRoiPct) });
  if (r.formula) lines.push({ label: 'Formula', value: r.formula });
  if (r.gap) notes.push(RETURNS_GAP_TEXT[r.gap]);
  if (r.marginPerLot) notes.push('Return on the margin for one lot. The premium change is not a return on capital.');
  if (r.source === 'REFERENCE_BACKFILL') notes.push(REFERENCE_TERMS_NOTE);
  notes.push(`Modelled from recorded signal prices (${r.calculationVersion}). Not a record of any account.`);
  return { lines, notes };
}

/* ---------- Many trades ---------- */

export interface ReturnsTrade {
  ref: string | null;
  symbol: string;
  finishedAt: string | null;
  returns: TradeReturns | null;
}

/**
 * Net returns of a set of trades: averages per trade, and a total that adds each trade's return up as if the same
 * margin went into every trade. Never compounded: one trade's result is never reinvested in the next, and a loss
 * beyond -100% would wipe a compounded balance out.
 */
export interface ReturnsSummary {
  /** Finished trades with a result. */
  measured: number;
  /** Of those, trades with a net return: the coverage every average below is based on. */
  withNetReturn: number;
  profitable: number;
  lossMaking: number;
  breakeven: number;
  averageNetRoiPct: DecimalString | null;
  /** Every net return in the set added up: the same margin in each trade, not compounded. */
  totalNetRoiPct: DecimalString | null;
  averageProfitPct: DecimalString | null;
  averageLossPct: DecimalString | null;
  best: { ref: string | null; symbol: string; netRoiPct: DecimalString } | null;
  worst: { ref: string | null; symbol: string; netRoiPct: DecimalString } | null;
}

const sumOf = (values: Dec[]) => values.reduce((s, v) => s.plus(v), new Dec(0));
const average = (values: Dec[]) => (values.length === 0 ? null : exact(sumOf(values).dividedBy(values.length)));
const total = (values: Dec[]) => (values.length === 0 ? null : exact(sumOf(values)));

/**
 * One summary for any set of finished trades. A trade without a net return is counted in `measured` and nowhere
 * else: it is never treated as a zero return.
 */
export function summarizeReturns(trades: readonly ReturnsTrade[]): ReturnsSummary {
  const measured = trades.filter(
    (t) => t.returns !== null && t.returns.gap !== 'NO_RESULT' && t.returns.gap !== 'NOT_FINISHED',
  );
  const net = measured.filter((t) => t.returns?.netRoiPct != null) as (ReturnsTrade & {
    returns: TradeReturns & { netRoiPct: string };
  })[];
  const values = net.map((t) => toDec(t.returns.netRoiPct));
  const profits = values.filter((v) => v.greaterThan(0));
  const losses = values.filter((v) => v.lessThan(0));
  let best: ReturnsSummary['best'] = null;
  let worst: ReturnsSummary['worst'] = null;
  for (const t of net) {
    const v = toDec(t.returns.netRoiPct);
    if (!best || v.greaterThan(toDec(best.netRoiPct))) best = { ref: t.ref, symbol: t.symbol, netRoiPct: exact(v) };
    if (!worst || v.lessThan(toDec(worst.netRoiPct))) worst = { ref: t.ref, symbol: t.symbol, netRoiPct: exact(v) };
  }
  return {
    measured: measured.length,
    withNetReturn: net.length,
    profitable: profits.length,
    lossMaking: losses.length,
    breakeven: values.length - profits.length - losses.length,
    averageNetRoiPct: average(values),
    totalNetRoiPct: total(values),
    averageProfitPct: average(profits),
    averageLossPct: average(losses),
    best,
    worst,
  };
}

/** Average net return per instrument, in the order given. Instruments without any net return are left out. */
export function averageReturnBy(
  trades: readonly ReturnsTrade[],
  keyOf: (t: ReturnsTrade) => string,
): { key: string; trades: number; averageNetRoiPct: DecimalString }[] {
  const groups = new Map<string, Dec[]>();
  for (const t of trades) {
    if (t.returns?.netRoiPct == null) continue;
    const key = keyOf(t);
    groups.set(key, [...(groups.get(key) ?? []), toDec(t.returns.netRoiPct)]);
  }
  return [...groups.entries()].map(([key, values]) => ({
    key,
    trades: values.length,
    averageNetRoiPct: average(values) as DecimalString,
  }));
}

export type ReturnsPeriod = 'month' | 'week';

/** The net returns of the trades that closed in one calendar month or week. */
export interface PeriodReturns {
  trades: number;
  averageNetRoiPct: DecimalString;
  /** The period's net returns added up: the same margin in each trade, not compounded. */
  totalNetRoiPct: DecimalString;
  /** This period's total plus every earlier period's in the same view. */
  runningTotalNetRoiPct: DecimalString;
}

/**
 * Net returns per calendar month or week (weeks start on Monday) in the desk's time zone, oldest first, by when each
 * trade closed. Periods without a trade with a net return are left out, never shown as a zero return.
 */
function returnsByPeriod(trades: readonly ReturnsTrade[], tz: string, unit: ReturnsPeriod) {
  const periods = new Map<string, Dec[]>();
  for (const t of trades) {
    if (t.returns?.netRoiPct == null || !t.finishedAt) continue;
    const start = DateTime.fromISO(t.finishedAt).setZone(tz).startOf(unit).toISODate() as string;
    periods.set(start, [...(periods.get(start) ?? []), toDec(t.returns.netRoiPct)]);
  }
  let running = new Dec(0);
  return [...periods.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, values]) => {
      running = running.plus(sumOf(values));
      return {
        start,
        trades: values.length,
        averageNetRoiPct: average(values) as DecimalString,
        totalNetRoiPct: total(values) as DecimalString,
        runningTotalNetRoiPct: exact(running),
      };
    });
}

/** Net returns per calendar month: `month` is yyyy-MM. */
export function monthlyReturns(trades: readonly ReturnsTrade[], tz: string): ({ month: string } & PeriodReturns)[] {
  return returnsByPeriod(trades, tz, 'month').map(({ start, ...rest }) => ({ month: start.slice(0, 7), ...rest }));
}

/** Net returns per calendar week: `week` is the date of its Monday, yyyy-MM-dd. */
export function weeklyReturns(trades: readonly ReturnsTrade[], tz: string): ({ week: string } & PeriodReturns)[] {
  return returnsByPeriod(trades, tz, 'week').map(({ start, ...rest }) => ({ week: start, ...rest }));
}
