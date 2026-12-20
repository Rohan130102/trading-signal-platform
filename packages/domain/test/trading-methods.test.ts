import { describe, expect, it } from 'vitest';
import {
  composeSignal,
  contractLabel,
  contractPreview,
  financialConfigForMethod,
  firstIncompleteField,
  fromLegacyType,
  incompleteFieldMessage,
  type InstrumentSetups,
  instrumentSchema,
  isOptionsSpec,
  isSignalReady,
  newOptionsSetup,
  normaliseFilter,
  filterToQuery,
  countActiveFilters,
  OPTION_STRATEGIES,
  optionStrategyLabel,
  previewSignalEvent,
  specForMethod,
  supportedMethods,
  symbolKey,
  symbolSearchKey,
  tradeKindLabel,
  tradeName,
  validateDisplayName,
  validateFinancialConfig,
  validateSymbol,
} from '../src/index.js';

/** BTC/USD as configured: regular 170x and 0.07%, options switched on with only a premium granularity. */
const BTC: InstrumentSetups = {
  symbol: 'BTC/USD',
  displayName: 'Bitcoin / US Dollar',
  assetClass: 'CRYPTO',
  quoteCurrency: 'USD',
  pricePrecision: 2,
  tickSize: '0.01',
  pointSize: '1',
  defaultTargetPoints: '150',
  defaultStopPoints: '180',
  defaultTarget2Points: null,
  defaultTarget3Points: null,
  contractMultiplier: '1',
  unitLabel: 'BTC',
  exchange: null,
  roiModel: 'LEVERAGED_PRICE_MOVE',
  leverage: '170',
  brokerageModel: 'PERCENT',
  brokerageRoundTripPct: '0.07',
  brokerageEntryPct: null,
  brokerageExitPct: null,
  brokerageFixed: null,
  lotSize: null,
  referenceMargin: null,
  regularEnabled: true,
  optionsEnabled: true,
  options: { ...newOptionsSetup({ pricePrecision: 2, tickSize: '0.01', quoteCurrency: 'USD' }), exchange: 'VENUE' },
};

const EXPIRY = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

const blank = {
  direction: null,
  entryType: 'SINGLE' as const,
  entryLow: '',
  entryHigh: '',
  custom: false,
  targets: ['', '', ''],
  stopLoss: '',
  levelsLater: false,
  option: { expiry: '', strike: '', right: null },
};

describe('one instrument, two methods', () => {
  it('offers the methods switched on, and nothing duplicated', () => {
    expect(supportedMethods(BTC)).toEqual(['REGULAR', 'OPTIONS']);
    expect(supportedMethods({ ...BTC, optionsEnabled: false })).toEqual(['REGULAR']);
    expect(supportedMethods({ ...BTC, regularEnabled: false })).toEqual(['OPTIONS']);
    // Switched on but never set up is not offered.
    expect(supportedMethods({ ...BTC, options: null })).toEqual(['REGULAR']);
  });

  it('builds the options setup from the options settings, with the identity and the strike decimals of BTC/USD', () => {
    const regular = specForMethod(BTC, 'REGULAR');
    const options = specForMethod(BTC, 'OPTIONS');
    expect(regular).toMatchObject({ tradingMethod: 'REGULAR', defaultStopPoints: '180' });
    expect(isOptionsSpec(regular)).toBe(false);
    expect(options).toMatchObject({
      symbol: 'BTC/USD',
      assetClass: 'CRYPTO',
      tradingMethod: 'OPTIONS',
      optionLabels: 'CALL_PUT',
      exchange: 'VENUE',
      strikePrecision: 2,
      defaultStopPoints: null,
      defaultTargetPoints: null,
    });
    expect(isOptionsSpec(options)).toBe(true);
    expect(specForMethod({ ...BTC, optionsEnabled: false }, 'OPTIONS')).toBeNull();
  });

  it('never gives options the regular leverage or brokerage', () => {
    expect(financialConfigForMethod(BTC, 'REGULAR')).toMatchObject({ leverage: '170', brokerageRoundTripPct: '0.07' });
    expect(financialConfigForMethod(BTC, 'OPTIONS')).toEqual({
      roiModel: 'OPTION_PREMIUM',
      leverage: null,
      brokerageModel: null,
      brokerageRoundTripPct: null,
      brokerageEntryPct: null,
      brokerageExitPct: null,
      brokerageFixed: null,
      lotSize: null,
      referenceMargin: null,
    });
    // Leverage on options is refused; an options model on a regular setup too.
    expect(
      validateFinancialConfig({ ...financialConfigForMethod(BTC, 'OPTIONS'), leverage: '170' }, 'OPTIONS')[0]?.code,
    ).toBe('NOT_APPLICABLE');
    expect(
      validateFinancialConfig({ ...financialConfigForMethod(BTC, 'REGULAR'), roiModel: 'OPTION_PREMIUM' }, 'REGULAR'),
    ).not.toEqual([]);
  });

  it('reads records from before trading methods: option types were options', () => {
    expect(isOptionsSpec({ assetClass: 'INDEX_OPTION' })).toBe(true);
    expect(isOptionsSpec({ assetClass: 'CRYPTO' })).toBe(false);
    expect(fromLegacyType('INDEX_OPTION')).toEqual({ assetClass: 'INDEX', optionsOnly: true });
    expect(fromLegacyType('STOCK_OPTION')).toEqual({ assetClass: 'EQUITY', optionsOnly: true });
    expect(fromLegacyType('CRYPTO')).toEqual({ assetClass: 'CRYPTO', optionsOnly: false });
  });
});

describe('the four ways to trade an option', () => {
  it('are a two-by-two grid with the side and call or put kept apart', () => {
    expect(OPTION_STRATEGIES.map((s) => optionStrategyLabel(s.direction, s.right))).toEqual([
      'Buy Call',
      'Buy Put',
      'Sell Call',
      'Sell Put',
    ]);
  });

  it('name the contract as the venue does, and the kind of trade beside it', () => {
    const option = { expiry: EXPIRY, strike: '100000', right: 'CE' as const };
    expect(contractLabel('BTC/USD', option, 'CALL_PUT')).toBe('BTC/USD 100000 CALL');
    expect(contractLabel('NIFTY', { ...option, strike: '24500' })).toBe('NIFTY 24500 CE');
    expect(tradeName({ symbol: 'BTC/USD', option: { ...option, labels: 'CALL_PUT' } })).toBe('BTC/USD 100000 CALL');
    expect(tradeKindLabel({ direction: 'SELL', option: { ...option, right: 'PE' } })).toBe('Sell Put');
    expect(tradeKindLabel({ direction: 'BUY', option: null })).toBe('Regular BUY');
    expect(
      contractPreview({
        symbol: 'BTC/USD',
        direction: 'SELL',
        right: 'CE',
        expiry: '2026-12-31',
        strike: '100000',
        labels: 'CALL_PUT',
      }),
    ).toBe('SELL BTC/USD 100000 CALL · Expiry Thu 31 Dec 2026');
    expect(contractPreview({ symbol: 'BTC/USD', direction: 'SELL', right: null, expiry: '', strike: '' })).toBeNull();
  });
});

describe('composing an options signal', () => {
  const spec = specForMethod(BTC, 'OPTIONS') ?? undefined;

  it('asks for the side and call or put first, then expiry, strike, premium and levels, in that order', () => {
    const steps: [Record<string, unknown>, string | null][] = [
      [{}, 'direction'],
      [{ direction: 'BUY' }, 'direction'],
      [{ direction: 'BUY', option: { expiry: '', strike: '', right: 'CE' } }, 'option.expiry'],
      [{ direction: 'BUY', option: { expiry: EXPIRY, strike: '', right: 'CE' } }, 'option.strike'],
      [{ direction: 'BUY', option: { expiry: EXPIRY, strike: '100000', right: 'CE' } }, 'entryLow'],
      [{ direction: 'BUY', entryLow: '1200', option: { expiry: EXPIRY, strike: '100000', right: 'CE' } }, 'stopLoss'],
      [
        {
          direction: 'BUY',
          entryLow: '1200',
          stopLoss: '1000',
          option: { expiry: EXPIRY, strike: '100000', right: 'CE' },
        },
        'targets.0',
      ],
      [
        {
          direction: 'BUY',
          entryLow: '1200',
          stopLoss: '1000',
          targets: ['1500', '', ''],
          option: { expiry: EXPIRY, strike: '100000', right: 'CE' },
        },
        null,
      ],
    ];
    for (const [changes, expected] of steps) {
      const form = { ...blank, ...changes };
      expect(firstIncompleteField(form, spec, composeSignal(form, spec)), JSON.stringify(changes)).toBe(expected);
    }
  });

  it('says in one sentence what the first missing field needs, worded for options or regular', () => {
    const regular = specForMethod(BTC, 'REGULAR') ?? undefined;
    const empty = composeSignal(blank, spec);
    expect(incompleteFieldMessage('direction', spec, empty)).toBe('Choose Buy Call, Buy Put, Sell Call or Sell Put.');
    expect(incompleteFieldMessage('direction', regular, composeSignal(blank, regular))).toBe('Choose BUY or SELL.');
    expect(incompleteFieldMessage('instrument', undefined, composeSignal(blank, undefined))).toBe(
      'Choose an instrument.',
    );
    const typed = {
      ...blank,
      direction: 'BUY' as const,
      option: { expiry: EXPIRY, strike: '1e5', right: 'CE' as const },
    };
    // A field with a real problem says that problem, not just that it is needed.
    const bad = composeSignal(typed, spec);
    expect(incompleteFieldMessage('option.strike', spec, bad)).toBe(
      bad.issues.find((i) => i.field === 'option.strike')?.message,
    );
    expect(incompleteFieldMessage('entryLow', spec, empty)).toBe('Enter the entry premium.');
    expect(incompleteFieldMessage('entryLow', regular, composeSignal(blank, regular))).toBe('Enter the entry price.');
  });

  it('types levels by hand when the options setup has no default distances, and publishes the contract', () => {
    const form = {
      ...blank,
      direction: 'SELL' as const,
      entryLow: '1500',
      stopLoss: '1700',
      targets: ['1200', '', ''],
      option: { expiry: EXPIRY, strike: '100000', right: 'CE' as const },
    };
    const composed = composeSignal(form, spec);
    expect(composed.manual).toBe(true);
    expect(composed.auto).toBeNull();
    expect(isSignalReady(composed)).toBe(true);
    expect(composed.option).toEqual({ expiry: EXPIRY, strike: '100000', right: 'CE' });
    const preview = previewSignalEvent({
      spec: spec!,
      direction: 'SELL',
      composed,
      priority: 'NORMAL',
      commentary: '',
      template: undefined,
    });
    expect(preview?.body.split('\n')[0]).toBe('BTC/USD 100000 CALL');
    expect(preview?.payload.option).toMatchObject({ labels: 'CALL_PUT' });
  });

  it('ignores a contract left in the form when the method is regular', () => {
    const regular = specForMethod(BTC, 'REGULAR') ?? undefined;
    const form = {
      ...blank,
      direction: 'BUY' as const,
      entryLow: '100000',
      option: { expiry: EXPIRY, strike: '100000', right: 'CE' as const },
    };
    const composed = composeSignal(form, regular);
    expect(composed.option).toBeNull();
    expect(composed.manual).toBe(false);
    expect(isSignalReady(composed)).toBe(true);
  });

  it('checks the strike against the underlying decimals', () => {
    const form = {
      ...blank,
      direction: 'BUY' as const,
      entryLow: '1200',
      stopLoss: '1000',
      targets: ['1500', '', ''],
      option: { expiry: EXPIRY, strike: '100000.125', right: 'CE' as const },
    };
    expect(composeSignal(form, spec).issues.some((i) => i.field === 'option.strike')).toBe(true);
  });
});

describe('symbols and names', () => {
  const valid = [
    'NIFTY50',
    'NIFTY 50',
    'BTC/USD',
    'BTC-USDT',
    'BTC_USDT',
    'US30',
    'NAS100',
    'S&P 500',
    'BRK.B',
    '1000PEPEUSDT',
    '^NSEI',
    'GC=F',
  ];

  it('accepts digits, spaces and the punctuation real symbols use', () => {
    for (const symbol of valid) expect(validateSymbol(symbol), symbol).toEqual([]);
  });

  it('refuses control characters, markup and other unsafe text', () => {
    for (const bad of [
      'AB\u0007C',
      'AB\nC',
      '<script>',
      'A"B',
      'A,B',
      '',
      ' ',
      '-ABC',
      'A'.repeat(33),
      'BTC\u200BUSD',
    ]) {
      expect(validateSymbol(bad), JSON.stringify(bad)).not.toEqual([]);
    }
    expect(validateDisplayName('Nifty 50 Index')).toEqual([]);
    expect(validateDisplayName('Zero\u200Bwidth')).not.toEqual([]);
    expect(validateDisplayName('Bell\u0007')).not.toEqual([]);
  });

  it('treats case and spacing as the same instrument, and keeps the format typed', () => {
    expect(symbolKey(' nifty  50 ')).toBe(symbolKey('NIFTY 50'));
    expect(symbolKey('BRK.B')).not.toBe(symbolKey('BRKB'));
    expect(symbolSearchKey('btc-usd')).toBe(symbolSearchKey('BTC/USD'));
    const parsed = instrumentSchema.parse({
      symbol: '  S&P  500 ',
      displayName: ' S&P 500 index ',
      assetClass: 'INDEX',
      quoteCurrency: 'USD',
      pricePrecision: 2,
      tickSize: '0.25',
      pointSize: '1',
      defaultTargetPoints: '10',
      defaultStopPoints: '10',
      unitLabel: 'contract',
    });
    expect(parsed.symbol).toBe('S&P 500');
    expect(parsed.displayName).toBe('S&P 500 index');
  });
});

describe('the regular or options filter', () => {
  it('travels with the other filters, and a saved value that is not a method is dropped', () => {
    const filter = normaliseFilter({ symbols: ['NIFTY 50', 'S&P 500'], method: 'OPTIONS' });
    expect(filter.symbols).toEqual(['NIFTY 50', 'S&P 500']);
    expect(filter.method).toBe('OPTIONS');
    expect(countActiveFilters(filter)).toBe(2);
    expect(filterToQuery(filter)).toMatchObject({ symbols: 'NIFTY 50,S&P 500', method: 'OPTIONS' });
    expect(normaliseFilter({ method: 'FUTURES' }).method).toBeNull();
    expect(filterToQuery(normaliseFilter({})).method).toBeUndefined();
  });
});
