import { type DecimalString } from './decimal.js';
import { type InstrumentSpec, type Issue, LEGACY_OPTION_TYPES, type TradingMethod } from './instrument.js';
import { type OptionLabels } from './options.js';
import { type BrokerageModel, type FinancialConfig } from './returns.js';

/**
 * An instrument is one underlying with a type (what it is) and the trading methods it supports (how it is traded),
 * set independently. BTC/USD is a cryptocurrency with regular and options trading; NIFTY is an index with options.
 * Every app and the server build a trade's settings from the instrument through `specForMethod` and
 * `financialConfigForMethod`, so none of them can disagree about which settings an options trade uses.
 */

/** What an instrument is. Options are a trading method, not a type. */
export const ASSET_CLASSES = ['CRYPTO', 'COMMODITY', 'INDEX', 'EQUITY', 'FOREX', 'FUTURE', 'OTHER'] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  CRYPTO: 'Cryptocurrency',
  COMMODITY: 'Commodity',
  INDEX: 'Index',
  EQUITY: 'Equity',
  FOREX: 'Forex',
  FUTURE: 'Futures',
  OTHER: 'Other',
};

/**
 * An instrument type sent by an admin app from before trading methods: index options became an index with options,
 * stock options an equity with options. Any other value is already an asset class.
 */
export function fromLegacyType(type: string): { assetClass: string; optionsOnly: boolean } {
  if (type === 'INDEX_OPTION') return { assetClass: 'INDEX', optionsOnly: true };
  if (type === 'STOCK_OPTION') return { assetClass: 'EQUITY', optionsOnly: true };
  return { assetClass: type, optionsOnly: false };
}

export function isLegacyOptionType(type: string): boolean {
  return (LEGACY_OPTION_TYPES as readonly string[]).includes(type);
}

/* ---------- Symbols and names ---------- */

export const SYMBOL_MAX = 32;
export const DISPLAY_NAME_MAX = 80;

/**
 * Characters a symbol may use: letters, digits, spaces and the punctuation real symbols carry (BTC/USD, BTC-USDT,
 * BTC_USDT, BRK.B, S&P 500, ^NSEI, GC=F, 1000PEPEUSDT). Anything else, control characters included, is refused
 * rather than silently removed. Symbols are ASCII so that every screen, alert and search treats them alike.
 */
const SYMBOL_PATTERN = /^[A-Za-z0-9^][A-Za-z0-9 /._&+:#^=()!'-]*$/;

/** Control, format and separator characters that never belong in a name: they hide text or break lines. */
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/u;

/**
 * The symbol as it is stored: as typed, with spaces at the ends removed and runs of spaces made single. Tabs and line
 * breaks inside are left for validation to refuse, never silently turned into spaces.
 */
export function cleanSymbol(value: string): string {
  return value.normalize('NFC').trim().replace(/ {2,}/g, ' ');
}

/** The display name as stored: the same clean-up, any language allowed. */
export function cleanDisplayName(value: string): string {
  return value.normalize('NFC').trim().replace(/ {2,}/g, ' ');
}

/**
 * What makes two symbols the same instrument: case and spacing are ignored, punctuation is not (BRK.B and BRKB are
 * different). The database holds this key with a unique index, so the check cannot be raced.
 */
export function symbolKey(symbol: string): string {
  return cleanSymbol(symbol).toUpperCase();
}

/** Letters and digits only, for searching: "btcusd" finds BTC/USD and BTC-USD. */
export function symbolSearchKey(value: string): string {
  return value
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function validateSymbol(value: string): Issue[] {
  const symbol = cleanSymbol(value);
  if (symbol.length === 0) return [{ field: 'symbol', code: 'REQUIRED', message: 'Enter the symbol.' }];
  if (symbol.length > SYMBOL_MAX) {
    return [{ field: 'symbol', code: 'TOO_LONG', message: `The symbol can be at most ${SYMBOL_MAX} characters.` }];
  }
  if (!SYMBOL_PATTERN.test(symbol)) {
    return [
      {
        field: 'symbol',
        code: 'INVALID_CHARACTERS',
        message: "Use letters, digits, spaces and / . _ - & + : # ^ = ( ) ! ' only.",
      },
    ];
  }
  return [];
}

export function validateDisplayName(value: string): Issue[] {
  const name = cleanDisplayName(value);
  if (name.length === 0) return [{ field: 'displayName', code: 'REQUIRED', message: 'Enter the name.' }];
  if (name.length > DISPLAY_NAME_MAX) {
    return [
      { field: 'displayName', code: 'TOO_LONG', message: `The name can be at most ${DISPLAY_NAME_MAX} characters.` },
    ];
  }
  if (UNSAFE_TEXT.test(name)) {
    return [
      { field: 'displayName', code: 'INVALID_CHARACTERS', message: 'The name has a character that cannot be shown.' },
    ];
  }
  return [];
}

/* ---------- The options setup of an instrument ---------- */

/**
 * Everything options trades on an instrument use, kept apart from its regular setup: premiums have their own tick
 * and decimals, contracts their own venue, lot and naming, and options their own charges and margin. Nothing here is
 * copied from the regular setup, so BTC/USD's 170x leverage and 0.07% brokerage never reach its options.
 */
export interface OptionsSetup {
  /** Where the contracts trade. Null: the instrument's own venue. */
  exchange: string | null;
  labels: OptionLabels;
  /** Decimals and tick of a premium. */
  pricePrecision: number;
  tickSize: DecimalString;
  /** Premium per point: 1 means a point is one unit of the premium's currency. */
  pointSize: DecimalString;
  /** Distances for automatic levels on a premium. Null: levels are typed by hand. */
  defaultTargetPoints: DecimalString | null;
  defaultStopPoints: DecimalString | null;
  defaultTarget2Points: DecimalString | null;
  defaultTarget3Points: DecimalString | null;
  /** Units of the underlying in one contract. Needed for charges per lot and for the return on margin of a sale. */
  lotSize: DecimalString | null;
  brokerageModel: BrokerageModel | null;
  brokerageRoundTripPct: DecimalString | null;
  brokerageEntryPct: DecimalString | null;
  brokerageExitPct: DecimalString | null;
  brokerageFixed: DecimalString | null;
  /** Margin for one sold lot, in the instrument's currency. Buying is measured on the premium and needs none. */
  referenceMargin: DecimalString | null;
}

/** An instrument as the server returns it to administrators: identity, regular setup, and options setup. */
export interface InstrumentSetups extends InstrumentSpec, FinancialConfig {
  regularEnabled: boolean;
  optionsEnabled: boolean;
  /** Null until options have been set up once. Kept when options are switched off again. */
  options: OptionsSetup | null;
}

/** The methods a new trade on this instrument may use now, in the order the composer offers them. */
export function supportedMethods(
  instrument: Pick<InstrumentSetups, 'regularEnabled' | 'optionsEnabled' | 'options'>,
): TradingMethod[] {
  const methods: TradingMethod[] = [];
  if (instrument.regularEnabled) methods.push('REGULAR');
  if (instrument.optionsEnabled && instrument.options) methods.push('OPTIONS');
  return methods;
}

/**
 * The settings a trade of this method uses, as the trade keeps them. The regular setup is the instrument's own
 * prices; the options setup has premium prices with the instrument's identity and the strike in the underlying's
 * decimals. Null when the instrument does not support that method now.
 */
export function specForMethod(instrument: InstrumentSetups, method: TradingMethod): InstrumentSpec | null {
  const base: InstrumentSpec = {
    symbol: instrument.symbol,
    displayName: instrument.displayName,
    assetClass: instrument.assetClass,
    quoteCurrency: instrument.quoteCurrency,
    pricePrecision: instrument.pricePrecision,
    tickSize: instrument.tickSize,
    pointSize: instrument.pointSize,
    defaultTargetPoints: instrument.defaultTargetPoints,
    defaultStopPoints: instrument.defaultStopPoints,
    defaultTarget2Points: instrument.defaultTarget2Points,
    defaultTarget3Points: instrument.defaultTarget3Points,
    contractMultiplier: instrument.contractMultiplier,
    unitLabel: instrument.unitLabel,
    exchange: instrument.exchange ?? null,
    tradingMethod: 'REGULAR',
  };
  if (method === 'REGULAR') return instrument.regularEnabled ? base : null;
  const o = instrument.options;
  if (!instrument.optionsEnabled || !o) return null;
  return {
    ...base,
    pricePrecision: o.pricePrecision,
    tickSize: o.tickSize,
    pointSize: o.pointSize,
    defaultTargetPoints: o.defaultTargetPoints,
    defaultStopPoints: o.defaultStopPoints,
    defaultTarget2Points: o.defaultTarget2Points,
    defaultTarget3Points: o.defaultTarget3Points,
    contractMultiplier: o.lotSize,
    unitLabel: 'lot',
    exchange: o.exchange ?? instrument.exchange ?? null,
    tradingMethod: 'OPTIONS',
    optionLabels: o.labels,
    strikePrecision: instrument.pricePrecision,
  };
}

/**
 * The financial settings a new trade of this method copies. Options are always measured on their premium (a sale on
 * its margin), with the options charges only: never the regular leverage or brokerage.
 */
export function financialConfigForMethod(instrument: InstrumentSetups, method: TradingMethod): FinancialConfig {
  if (method === 'REGULAR') {
    return {
      roiModel: instrument.roiModel,
      leverage: instrument.leverage,
      brokerageModel: instrument.brokerageModel,
      brokerageRoundTripPct: instrument.brokerageRoundTripPct,
      brokerageEntryPct: instrument.brokerageEntryPct,
      brokerageExitPct: instrument.brokerageExitPct,
      brokerageFixed: instrument.brokerageFixed,
      lotSize: instrument.lotSize,
      referenceMargin: instrument.referenceMargin,
    };
  }
  const o = instrument.options;
  return {
    roiModel: 'OPTION_PREMIUM',
    leverage: null,
    brokerageModel: o?.brokerageModel ?? null,
    brokerageRoundTripPct: o?.brokerageRoundTripPct ?? null,
    brokerageEntryPct: o?.brokerageEntryPct ?? null,
    brokerageExitPct: o?.brokerageExitPct ?? null,
    brokerageFixed: o?.brokerageFixed ?? null,
    lotSize: o?.lotSize ?? null,
    referenceMargin: o?.referenceMargin ?? null,
  };
}

/** The options setup a form starts from when options are first switched on: premiums like the underlying's prices. */
export function newOptionsSetup(instrument: Pick<InstrumentSpec, 'pricePrecision' | 'tickSize' | 'quoteCurrency'>) {
  const indian = instrument.quoteCurrency.trim().toUpperCase() === 'INR';
  const setup: OptionsSetup = {
    exchange: null,
    labels: indian ? 'CE_PE' : 'CALL_PUT',
    pricePrecision: instrument.pricePrecision,
    tickSize: instrument.tickSize,
    pointSize: '1',
    defaultTargetPoints: null,
    defaultStopPoints: null,
    defaultTarget2Points: null,
    defaultTarget3Points: null,
    lotSize: null,
    brokerageModel: null,
    brokerageRoundTripPct: null,
    brokerageEntryPct: null,
    brokerageExitPct: null,
    brokerageFixed: null,
    referenceMargin: null,
  };
  return setup;
}
