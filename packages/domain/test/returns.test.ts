import { describe, expect, it } from 'vitest';
import {
  averageReturnBy,
  combinedBrokeragePct,
  computeTradeReturns,
  contractKey,
  contractLabel,
  EMPTY_FINANCIAL_CONFIG,
  type FinancialTerms,
  formatExpiry,
  formatRoi,
  monthlyAverageReturn,
  optionStrategyLabel,
  type ReturnsInput,
  summarizeReturns,
  toDec,
  validateFinancialConfig,
  validateOptionContract,
} from '../src/index.js';

const terms = (over: Partial<FinancialTerms> = {}): FinancialTerms => ({
  ...EMPTY_FINANCIAL_CONFIG,
  source: 'PUBLICATION',
  symbol: 'BTC/USD',
  instrumentType: 'CRYPTO',
  currency: 'USD',
  configVersion: 1,
  calculationVersion: 'roi-v2',
  recordedAt: '2026-12-17T00:00:00.000Z',
  ...over,
});

/** The configuration the desk asked for: 170x, 0.07% for entry and exit together. */
const BTC = terms({
  roiModel: 'LEVERAGED_PRICE_MOVE',
  leverage: '170',
  brokerageModel: 'PERCENT',
  brokerageRoundTripPct: '0.07',
});
/** 100x, 0.02% combined. */
const GOLD = terms({
  symbol: 'GOLD',
  instrumentType: 'COMMODITY',
  roiModel: 'LEVERAGED_PRICE_MOVE',
  leverage: '100',
  brokerageModel: 'PERCENT',
  brokerageRoundTripPct: '0.02',
});

const closed = (t: FinancialTerms | null, direction: 'BUY' | 'SELL', entry: string, exit: string): ReturnsInput => ({
  terms: t,
  direction,
  closures: [{ fraction: '1', entryPrice: entry, exitPrice: exit }],
  fullyClosed: true,
});

const pct = (v: string | null) => (v === null ? null : toDec(v).toFixed(2));

describe('leveraged price movement: the examples the desk specified', () => {
  it('BTCUSD buy 50,000 to 50,200: +200 points, 0.40%, gross 68.00%, brokerage 11.90%, net +56.10%', () => {
    const r = computeTradeReturns(closed(BTC, 'BUY', '50000', '50200'));
    expect(r.status).toBe('AVAILABLE');
    expect(r.priceMove).toBe('200');
    expect(pct(r.priceMovePct)).toBe('0.40');
    expect(pct(r.grossRoiPct)).toBe('68.00');
    expect(pct(r.brokerageImpactPct)).toBe('11.90');
    expect(r.netRoiPct).toBe('56.1');
    expect(r.outcomeAfterCharges).toBe('PROFIT');
    expect(r.formula).toBe('((200 ÷ 50,000) × 100 × 170) − (0.07 × 170) = 56.10%');
  });

  it('BTCUSD buy 50,000 to 49,800: -200 points, gross -68.00%, net -79.90% (brokerage is deducted from losses too)', () => {
    const r = computeTradeReturns(closed(BTC, 'BUY', '50000', '49800'));
    expect(r.priceMove).toBe('-200');
    expect(pct(r.grossRoiPct)).toBe('-68.00');
    expect(r.netRoiPct).toBe('-79.9');
    expect(r.outcomeAfterCharges).toBe('LOSS');
  });

  it('BTCUSD sell 50,000 to 49,800: +56.10%; sell 50,000 to 50,200: -79.90%', () => {
    expect(computeTradeReturns(closed(BTC, 'SELL', '50000', '49800')).netRoiPct).toBe('56.1');
    expect(computeTradeReturns(closed(BTC, 'SELL', '50000', '50200')).netRoiPct).toBe('-79.9');
  });

  it('BTCUSD 50,000 to 50,000: no price change, but -11.90% after brokerage, which is a loss after charges', () => {
    const r = computeTradeReturns(closed(BTC, 'BUY', '50000', '50000'));
    expect(r.priceMove).toBe('0');
    expect(r.grossRoiPct).toBe('0');
    expect(r.netRoiPct).toBe('-11.9');
    expect(r.outcomeAfterCharges).toBe('LOSS');
  });

  it('GOLD buy 2,000 to 2,010 and sell 2,000 to 1,990: +10 points, 0.50%, gross 50.00%, brokerage 2.00%, net +48.00%', () => {
    for (const r of [
      computeTradeReturns(closed(GOLD, 'BUY', '2000', '2010')),
      computeTradeReturns(closed(GOLD, 'SELL', '2000', '1990')),
    ]) {
      expect(r.priceMove).toBe('10');
      expect(pct(r.priceMovePct)).toBe('0.50');
      expect(r.grossRoiPct).toBe('50');
      expect(r.brokerageImpactPct).toBe('2');
      expect(r.netRoiPct).toBe('48');
    }
  });

  it('positive points can still be a loss after charges', () => {
    const r = computeTradeReturns(closed(BTC, 'BUY', '90000', '90020'));
    expect(toDec(r.priceMove as string).greaterThan(0)).toBe(true);
    expect(toDec(r.netRoiPct as string).lessThan(0)).toBe(true);
    expect(r.outcomeAfterCharges).toBe('LOSS');
  });

  it('keeps decimals exact: no floating-point drift on prices like 3300.10 to 3300.30', () => {
    const r = computeTradeReturns(closed(GOLD, 'BUY', '3300.10', '3300.30'));
    expect(r.priceMove).toBe('0.2');
    // (0.2 / 3300.10) x 100 x 100 - (0.02 x 100), exactly, to 12 places (checked with Python's decimal module).
    expect(r.netRoiPct).toBe('-1.393957758856');
  });

  it('accepts fractional leverage and an explicitly configured zero brokerage', () => {
    const r = computeTradeReturns(
      closed(terms({ ...BTC, leverage: '2.5', brokerageRoundTripPct: '0' }), 'BUY', '100', '110'),
    );
    expect(r.grossRoiPct).toBe('25');
    expect(r.brokerageImpactPct).toBe('0');
    expect(r.netRoiPct).toBe('25');
  });

  it('adds separate entry and exit rates once, and never charges a combined rate twice', () => {
    const split = terms({ ...BTC, brokerageRoundTripPct: null, brokerageEntryPct: '0.03', brokerageExitPct: '0.04' });
    expect(combinedBrokeragePct(split)?.toString()).toBe('0.07');
    expect(computeTradeReturns(closed(split, 'BUY', '50000', '50200')).netRoiPct).toBe('56.1');
  });

  it('weights several exits by the share each closed, and charges brokerage once for the whole position', () => {
    // Half at +100, half at +300: the average move is +200, the same as one exit at 50,200.
    const r = computeTradeReturns({
      terms: BTC,
      direction: 'BUY',
      fullyClosed: true,
      closures: [
        { fraction: '0.5', entryPrice: '50000', exitPrice: '50100' },
        { fraction: '0.5', entryPrice: '50000', exitPrice: '50300' },
      ],
    });
    expect(r.exitPrice).toBe('50200');
    expect(r.priceMove).toBe('200');
    expect(r.netRoiPct).toBe('56.1');
  });

  it('uses the recorded activation entry, not the published range', () => {
    // A range of 49,900-50,100 activated at 50,000: closures carry the entry they were measured from.
    const r = computeTradeReturns(closed(BTC, 'BUY', '50000', '50200'));
    expect(r.entryPrice).toBe('50000');
  });
});

describe('maximum loss per trade: closed before liquidation', () => {
  const BTC_LIMITED = { ...BTC, maxLossPct: '100' };

  it('BTCUSD sell 51,000 to 51,300 at 170x: -111.90% as calculated, -100.00% with a 100% maximum loss', () => {
    const open = computeTradeReturns(closed(BTC, 'SELL', '51000', '51300'));
    expect(pct(open.netRoiPct)).toBe('-111.90');
    expect(open.lossLimited).toBe(false);

    const r = computeTradeReturns(closed(BTC_LIMITED, 'SELL', '51000', '51300'));
    expect(r.priceMove).toBe('-300');
    expect(pct(r.grossRoiPct)).toBe('-100.00');
    expect(pct(r.brokerageImpactPct)).toBe('11.90');
    expect(r.netRoiPct).toBe('-100');
    expect(r.lossLimited).toBe(true);
    expect(pct(r.netRoiBeforeLimitPct)).toBe('-111.90');
    expect(r.maxLossPct).toBe('100');
    expect(r.outcomeAfterCharges).toBe('LOSS');
    expect(r.formula).toContain('limited to -100.00% (maximum loss)');
  });

  it('leaves the desk examples, profits and smaller losses exactly as they were', () => {
    for (const [direction, entry, exit, net] of [
      ['BUY', '50000', '50200', '56.10'],
      ['BUY', '50000', '49800', '-79.90'],
      ['SELL', '50000', '49800', '56.10'],
      ['SELL', '50000', '50200', '-79.90'],
      ['BUY', '50000', '50000', '-11.90'],
    ] as const) {
      const r = computeTradeReturns(closed(BTC_LIMITED, direction, entry, exit));
      expect(pct(r.netRoiPct)).toBe(net);
      expect(r.lossLimited).toBe(false);
      expect(r.netRoiBeforeLimitPct).toBeNull();
    }
    const gold = computeTradeReturns(closed({ ...GOLD, maxLossPct: '100' }, 'SELL', '2000', '1990'));
    expect(pct(gold.netRoiPct)).toBe('48.00');
  });

  it('a 90% maximum stops a loss at -90%; a loss of exactly the maximum is not limited', () => {
    expect(computeTradeReturns(closed({ ...BTC, maxLossPct: '90' }, 'SELL', '51000', '51300')).netRoiPct).toBe('-90');
    // 50,000 to 49,700 buy: -300 points, -0.6% x 170 = -102%, minus 11.9% = -113.9%.
    const exactly = computeTradeReturns(closed({ ...BTC, maxLossPct: '113.9' }, 'BUY', '50000', '49700'));
    expect(exactly.netRoiPct).toBe('-113.9');
    expect(exactly.lossLimited).toBe(false);
  });

  it('trades recorded before the setting existed have no maximum and keep their calculated loss', () => {
    const { maxLossPct: _omitted, ...older } = BTC_LIMITED;
    const r = computeTradeReturns(closed(older as FinancialTerms, 'SELL', '51000', '51300'));
    expect(pct(r.netRoiPct)).toBe('-111.90');
    expect(r.maxLossPct).toBeNull();
  });

  it('applies to option returns too', () => {
    const sold = { ...NIFTY, lotSize: '75', referenceMargin: '1500', maxLossPct: '100' };
    // Sell 200 to 260: -60 x 75 = -4,500 on a 1,500 margin = -300% before charges.
    const r = computeTradeReturns(closed(sold, 'SELL', '200', '260'));
    expect(r.netRoiPct).toBe('-100');
    expect(r.lossLimited).toBe(true);
  });

  it('is checked like the other settings', () => {
    expect(validateFinancialConfig({ ...BTC, maxLossPct: '100' }, 'CRYPTO')).toEqual([]);
    expect(validateFinancialConfig({ ...BTC, maxLossPct: '0' }, 'CRYPTO')[0]?.code).toBe('NOT_POSITIVE');
    expect(validateFinancialConfig({ ...BTC, maxLossPct: '-100' }, 'CRYPTO')[0]?.code).toBe('NOT_POSITIVE');
    expect(validateFinancialConfig({ ...BTC, maxLossPct: 'all' }, 'CRYPTO')[0]?.code).toBe('INVALID_NUMBER');
    expect(validateFinancialConfig({ ...BTC, maxLossPct: '1001' }, 'CRYPTO')[0]?.code).toBe('TOO_LARGE');
  });

  it('the calculation panel shows the maximum and the loss as calculated', async () => {
    const { explainReturns } = await import('../src/index.js');
    const r = computeTradeReturns(closed(BTC_LIMITED, 'SELL', '51000', '51300'));
    const { lines, notes } = explainReturns(r, { pricePrecision: 2 });
    expect(lines).toContainEqual({ label: 'Maximum loss per trade', value: '100%' });
    expect(lines).toContainEqual({ label: 'Net return', value: '−100.00% (calculated −111.90%)' });
    expect(notes.join(' ')).toContain('closed before liquidation');
  });
});

describe('results that cannot be calculated say why, and are never zero', () => {
  it('a trade that has not fully closed has no return yet', () => {
    expect(computeTradeReturns({ ...closed(BTC, 'BUY', '1', '2'), fullyClosed: false }).gap).toBe('NOT_FINISHED');
  });
  it('no measurable entry: no result', () => {
    const r = computeTradeReturns({
      terms: BTC,
      direction: 'BUY',
      fullyClosed: true,
      closures: [{ fraction: '1', entryPrice: null, exitPrice: '2' }],
    });
    expect(r.gap).toBe('NO_RESULT');
    expect(r.netRoiPct).toBeNull();
  });
  it('a zero entry is never divided by', () => {
    expect(computeTradeReturns(closed(BTC, 'BUY', '0', '2')).gap).toBe('NO_RESULT');
  });
  it('no terms on the trade: points are measured, the return is not', () => {
    const r = computeTradeReturns(closed(null, 'BUY', '50000', '50200'));
    expect(r.gap).toBe('NO_TERMS');
    expect(r.priceMove).toBe('200');
    expect(r.netRoiPct).toBeNull();
  });
  it('missing leverage: unavailable', () => {
    expect(computeTradeReturns(closed(terms({ ...BTC, leverage: null }), 'BUY', '1', '2')).gap).toBe(
      'LEVERAGE_MISSING',
    );
  });
  it('missing brokerage is not zero brokerage: only the gross figure is given', () => {
    const r = computeTradeReturns(
      closed(terms({ ...BTC, brokerageModel: null, brokerageRoundTripPct: null }), 'BUY', '50000', '50200'),
    );
    expect(r.status).toBe('GROSS_ONLY');
    expect(r.gap).toBe('BROKERAGE_MISSING');
    expect(r.grossRoiPct).toBe('68');
    expect(r.netRoiPct).toBeNull();
    expect(r.outcomeAfterCharges).toBeNull();
  });
});

const NIFTY = terms({
  symbol: 'NIFTY',
  instrumentType: 'INDEX_OPTION',
  currency: 'INR',
  roiModel: 'OPTION_PREMIUM',
  brokerageModel: 'PERCENT',
  brokerageRoundTripPct: '0.1',
  lotSize: '75',
});

describe('options', () => {
  it('buying is measured on the premium paid: 100 to 120 is +20 points and +20% before charges, never with leverage', () => {
    const r = computeTradeReturns(closed(NIFTY, 'BUY', '100', '120'));
    expect(r.model).toBe('OPTION_PREMIUM');
    expect(r.leverage).toBeNull();
    expect(r.priceMove).toBe('20');
    expect(r.grossRoiPct).toBe('20');
    expect(r.netRoiPct).toBe('19.9');
  });

  it('buying with a fixed charge per order: two orders for one lot, as a share of the premium paid for the lot', () => {
    const fixed = terms({
      ...NIFTY,
      brokerageModel: 'FIXED_PER_ORDER',
      brokerageRoundTripPct: null,
      brokerageFixed: '20',
    });
    // Premium paid 100 x 75 = 7,500; charges 40 = 0.5333...%.
    const r = computeTradeReturns(closed(fixed, 'BUY', '100', '120'));
    expect(r.fixedCharges).toBe('40');
    expect(pct(r.brokerageImpactPct)).toBe('0.53');
    expect(pct(r.netRoiPct)).toBe('19.47');
  });

  it('a fixed charge without a lot size cannot be applied: gross only', () => {
    const r = computeTradeReturns(
      closed(
        terms({
          ...NIFTY,
          lotSize: null,
          brokerageModel: 'FIXED_PER_LOT',
          brokerageRoundTripPct: null,
          brokerageFixed: '20',
        }),
        'BUY',
        '100',
        '120',
      ),
    );
    expect(r.status).toBe('GROSS_ONLY');
    expect(r.gap).toBe('LOT_SIZE_MISSING');
  });

  it('selling: points are entry minus exit, and the return is on the margin for one lot', () => {
    const sell = terms({ ...NIFTY, referenceMargin: '150000' });
    // 100 -> 80 is +20 points; one lot: 20 x 75 = 1,500; charges 0.1% of 100 x 75 = 7.5; (1,500 - 7.5) / 150,000.
    const r = computeTradeReturns(closed(sell, 'SELL', '100', '80'));
    expect(r.priceMove).toBe('20');
    expect(r.marginPerLot).toBe('150000');
    expect(r.grossRoiPct).toBe('1');
    expect(r.netRoiPct).toBe('0.995');
    // The premium change is reported on its own, never as a return on capital.
    expect(r.priceMovePct).toBe('20');
  });

  it('selling without a margin: points are kept, the return on margin is unavailable', () => {
    const r = computeTradeReturns(closed(NIFTY, 'SELL', '200', '160'));
    expect(r.priceMove).toBe('40');
    expect(r.gap).toBe('MARGIN_MISSING');
    expect(r.netRoiPct).toBeNull();
    expect(r.grossRoiPct).toBeNull();
  });

  it('sell put 200 to 240 is a loss of 40 points', () => {
    expect(computeTradeReturns(closed(NIFTY, 'SELL', '200', '240')).priceMove).toBe('-40');
  });

  it('labels all four combinations, and two expiries of the same strike are different contracts', () => {
    expect(optionStrategyLabel('BUY', 'CE')).toBe('Buy Call');
    expect(optionStrategyLabel('BUY', 'PE')).toBe('Buy Put');
    expect(optionStrategyLabel('SELL', 'CE')).toBe('Sell Call');
    expect(optionStrategyLabel('SELL', 'PE')).toBe('Sell Put');
    const a = { expiry: '2026-12-24', strike: '24500', right: 'CE' as const };
    const b = { ...a, expiry: '2026-12-31' };
    expect(contractKey('NIFTY', 'NSE', a)).not.toBe(contractKey('NIFTY', 'NSE', b));
    expect(contractKey('NIFTY', 'NSE', a)).toBe(contractKey('NIFTY', 'NSE', { ...a, strike: '24500.00' }));
    expect(contractLabel('NIFTY', a)).toBe('NIFTY 24500 CE');
    expect(formatExpiry('2026-12-24', new Date('2026-12-17T00:00:00Z'))).toBe('24 DEC');
    expect(formatExpiry('2027-01-07', new Date('2026-12-17T00:00:00Z'))).toBe('7 JAN 2027');
  });

  it('validates contracts without assuming expiry weekdays', () => {
    const opts = { pricePrecision: 2, timezone: 'Asia/Kolkata', now: new Date('2026-12-17T06:00:00Z') };
    // A Wednesday and a Friday are both fine; any real future date is.
    expect(validateOptionContract({ expiry: '2026-12-23', strike: '24500', right: 'CE' }, opts)).toEqual([]);
    expect(validateOptionContract({ expiry: '2026-12-25', strike: '52000', right: 'PE' }, opts)).toEqual([]);
    expect(validateOptionContract({ expiry: '2026-12-16', strike: '24500', right: 'CE' }, opts)[0]?.code).toBe(
      'EXPIRED',
    );
    expect(validateOptionContract({ expiry: '2026-02-30', strike: '24500', right: 'CE' }, opts)[0]?.code).toBe(
      'INVALID_DATE',
    );
    expect(validateOptionContract({ expiry: '2026-12-24', strike: '0', right: 'CE' }, opts)[0]?.code).toBe(
      'NOT_POSITIVE',
    );
    expect(validateOptionContract({ expiry: '2026-12-24', strike: '24500.125', right: 'CE' }, opts)[0]?.code).toBe(
      'TOO_PRECISE',
    );
  });
});

describe('instrument financial settings are checked', () => {
  const base = { ...EMPTY_FINANCIAL_CONFIG };
  it('accepts the desk configurations', () => {
    expect(validateFinancialConfig(BTC, 'CRYPTO')).toEqual([]);
    expect(validateFinancialConfig(GOLD, 'COMMODITY')).toEqual([]);
    expect(validateFinancialConfig(NIFTY, 'INDEX_OPTION')).toEqual([]);
    expect(validateFinancialConfig(base, 'CRYPTO')).toEqual([]);
  });
  it('rejects negative, non-numeric and out-of-range values', () => {
    expect(validateFinancialConfig({ ...BTC, leverage: '-1' }, 'CRYPTO')[0]?.code).toBe('NOT_POSITIVE');
    expect(validateFinancialConfig({ ...BTC, leverage: '0' }, 'CRYPTO')[0]?.code).toBe('NOT_POSITIVE');
    expect(validateFinancialConfig({ ...BTC, leverage: 'NaN' }, 'CRYPTO')[0]?.code).toBe('INVALID_NUMBER');
    expect(validateFinancialConfig({ ...BTC, leverage: 'Infinity' }, 'CRYPTO')[0]?.code).toBe('INVALID_NUMBER');
    expect(validateFinancialConfig({ ...BTC, leverage: '1e3' }, 'CRYPTO')[0]?.code).toBe('INVALID_NUMBER');
    expect(validateFinancialConfig({ ...BTC, brokerageRoundTripPct: '-0.07' }, 'CRYPTO')[0]?.code).toBe('NOT_POSITIVE');
  });
  it('reads brokerage as a percentage: 7 for 0.07% is refused well before it is used', () => {
    expect(validateFinancialConfig({ ...BTC, brokerageRoundTripPct: '100' }, 'CRYPTO')[0]?.code).toBe('TOO_LARGE');
  });
  it('refuses a combined rate together with separate rates', () => {
    expect(
      validateFinancialConfig({ ...BTC, brokerageEntryPct: '0.03', brokerageExitPct: '0.04' }, 'CRYPTO')[0]?.code,
    ).toBe('AMBIGUOUS');
  });
  it('options never take leverage, and leverage models never apply to options', () => {
    expect(validateFinancialConfig({ ...NIFTY, leverage: '170' }, 'INDEX_OPTION')[0]?.code).toBe('NOT_APPLICABLE');
    expect(validateFinancialConfig({ ...BTC }, 'INDEX_OPTION')[0]?.code).toBe('MODEL_MISMATCH');
    expect(validateFinancialConfig({ ...NIFTY, leverage: null }, 'CRYPTO')[0]?.code).toBe('MODEL_MISMATCH');
  });
});

describe('summaries never add percentages into a portfolio return', () => {
  const t = (
    ref: string,
    symbol: string,
    r: ReturnType<typeof computeTradeReturns>,
    finishedAt = '2026-12-01T10:00:00Z',
  ) => ({
    ref,
    symbol,
    finishedAt,
    returns: r,
  });
  const trades = [
    t('T-1', 'BTC/USD', computeTradeReturns(closed(BTC, 'BUY', '50000', '50200'))),
    t('T-2', 'BTC/USD', computeTradeReturns(closed(BTC, 'BUY', '50000', '49800'))),
    t('T-3', 'GOLD', computeTradeReturns(closed(GOLD, 'SELL', '2000', '1990')), '2026-11-15T10:00:00Z'),
    t('T-4', 'XAUT/USD', computeTradeReturns(closed(null, 'BUY', '4000', '4010'))),
  ];
  it('averages per trade, and reports coverage: a trade without terms is measured but not averaged', () => {
    const s = summarizeReturns(trades);
    expect(s.measured).toBe(4);
    expect(s.withNetReturn).toBe(3);
    expect(s.profitable).toBe(2);
    expect(s.lossMaking).toBe(1);
    expect(s.breakeven).toBe(0);
    // (56.1 - 79.9 + 48) / 3
    expect(pct(s.averageNetRoiPct)).toBe('8.07');
    expect(pct(s.averageProfitPct)).toBe('52.05');
    expect(pct(s.averageLossPct)).toBe('-79.90');
    expect(s.best).toEqual({ ref: 'T-1', symbol: 'BTC/USD', netRoiPct: '56.1' });
    expect(s.worst).toEqual({ ref: 'T-2', symbol: 'BTC/USD', netRoiPct: '-79.9' });
  });
  it('groups by instrument and by month', () => {
    expect(averageReturnBy(trades, (x) => x.symbol)).toEqual([
      { key: 'BTC/USD', trades: 2, averageNetRoiPct: '-11.9' },
      { key: 'GOLD', trades: 1, averageNetRoiPct: '48' },
    ]);
    expect(monthlyAverageReturn(trades, 'Asia/Kolkata')).toEqual([
      { month: '2026-11', trades: 1, averageNetRoiPct: '48' },
      { month: '2026-12', trades: 2, averageNetRoiPct: '-11.9' },
    ]);
  });
  it('formats with a sign and two decimals', () => {
    expect(formatRoi('56.1')).toBe('+56.10%');
    expect(formatRoi('-79.9')).toBe('−79.90%');
    expect(formatRoi('0')).toBe('0.00%');
    expect(formatRoi(null)).toBe('—');
  });
});

describe('the calculation panel', () => {
  it('explains the BTC example line by line, and labels reference terms', async () => {
    const { explainReturns } = await import('../src/index.js');
    const r = computeTradeReturns(closed({ ...BTC, source: 'REFERENCE_BACKFILL' }, 'BUY', '50000', '50200'));
    const { lines, notes } = explainReturns(r, { pricePrecision: 2, currencySymbol: '$' });
    const value = (label: string) => lines.find((l) => l.label === label)?.value;
    expect(value('Recorded entry')).toBe('50,000.00');
    expect(value('Recorded exit')).toBe('50,200.00');
    expect(value('Price movement')).toBe('+200 (+0.40%)');
    expect(value('Reference leverage')).toBe('170×');
    expect(value('Return before charges')).toBe('+68.00%');
    expect(value('Brokerage')).toBe('0.07% × 170 = −11.90%');
    expect(value('Net return')).toBe('+56.10%');
    expect(notes.join(' ')).toMatch(/reference assumptions/);
  });
  it('says why a figure is missing', async () => {
    const { explainReturns } = await import('../src/index.js');
    const r = computeTradeReturns(closed(NIFTY, 'SELL', '200', '160'));
    expect(explainReturns(r, { pricePrecision: 2 }).notes[0]).toMatch(/margin per lot/);
  });
});
