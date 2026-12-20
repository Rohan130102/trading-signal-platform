import {
  type Direction,
  DIRECTIONS,
  INSTRUMENT_TYPE_LABELS,
  INSTRUMENT_TYPES,
  type InstrumentType,
  SYMBOL_MAX,
  type TradeCategory,
  TRADING_METHODS,
  type TradingMethod,
  type TradeType,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
} from '@signaldesk/domain';

/**
 * The filters on the public record, and how they live in the page address, so a view can be shared as a link.
 * Every filter chooses which published signals are counted (by publication date, instrument, type or direction),
 * never which outcomes: no filter can leave out the losses.
 */
export type Period = 'ALL' | '30' | '90' | '365' | 'CUSTOM';

export interface RecordFilters {
  category: TradeCategory;
  period: Period;
  /** Local dates, YYYY-MM-DD, used when the period is CUSTOM. */
  from: string;
  to: string;
  symbol: string;
  tradeType: TradeType | '';
  direction: Direction | '';
  /** Instruments of one type, such as index options. With a side: options buying or options selling. */
  instrumentType: InstrumentType | '';
  /** Regular trades or options trades, on any instrument. */
  method: TradingMethod | '';
}

export const PERIODS: { value: Period; label: string; days?: number }[] = [
  { value: 'ALL', label: 'All time' },
  { value: '30', label: '30 days', days: 30 },
  { value: '90', label: '90 days', days: 90 },
  { value: '365', label: '1 year', days: 365 },
  { value: 'CUSTOM', label: 'Custom' },
];

export const DEFAULT_FILTERS: RecordFilters = {
  category: 'REGULAR',
  period: 'ALL',
  from: '',
  to: '',
  symbol: '',
  tradeType: '',
  direction: '',
  instrumentType: '',
  method: '',
};

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

type Search = Record<string, string | string[] | undefined>;

function one(q: Search, key: string): string {
  const v = q[key];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
}

/** Reads the filters from the address. Anything unrecognised is ignored rather than refused. */
export function parseFilters(q: Search): RecordFilters {
  const period = one(q, 'period').toUpperCase();
  const type = one(q, 'type').toUpperCase();
  const side = one(q, 'side').toUpperCase();
  const kind = one(q, 'kind').toUpperCase().replace(/-/g, '_');
  const method = one(q, 'method').toUpperCase();
  // start/end, not from/to: `from=app` already says the page was opened from the phone app.
  const from = one(q, 'start');
  const to = one(q, 'end');
  const custom = period === 'CUSTOM' || (period === '' && (LOCAL_DATE.test(from) || LOCAL_DATE.test(to)));
  return {
    category: one(q, 'record').toLowerCase() === 'positional' ? 'POSITIONAL' : 'REGULAR',
    period: custom ? 'CUSTOM' : (PERIODS.find((p) => p.value === period && p.value !== 'CUSTOM')?.value ?? 'ALL'),
    from: custom && LOCAL_DATE.test(from) ? from : '',
    to: custom && LOCAL_DATE.test(to) ? to : '',
    symbol: one(q, 'instrument').slice(0, SYMBOL_MAX),
    tradeType: (TRADE_TYPES as readonly string[]).includes(type) ? (type as TradeType) : '',
    direction: (DIRECTIONS as readonly string[]).includes(side) ? (side as Direction) : '',
    instrumentType: (INSTRUMENT_TYPES as readonly string[]).includes(kind) ? (kind as InstrumentType) : '',
    method: (TRADING_METHODS as readonly string[]).includes(method) ? (method as TradingMethod) : '',
  };
}

/** The address parameters the record uses. Others (such as `from=app`) are left as they are. */
const KEYS = ['record', 'period', 'start', 'end', 'instrument', 'type', 'side', 'kind', 'method'];

/** Writes these filters into an address: only what differs from the default, in plain words. */
export function writeFilters(q: URLSearchParams, f: RecordFilters): URLSearchParams {
  for (const key of KEYS) q.delete(key);
  if (f.category === 'POSITIONAL') q.set('record', 'positional');
  if (f.period === 'CUSTOM') {
    q.set('period', 'custom');
    if (f.from) q.set('start', f.from);
    if (f.to) q.set('end', f.to);
  } else if (f.period !== 'ALL') q.set('period', f.period);
  if (f.symbol) q.set('instrument', f.symbol);
  if (f.tradeType) q.set('type', f.tradeType.toLowerCase());
  if (f.direction) q.set('side', f.direction.toLowerCase());
  if (f.instrumentType) q.set('kind', f.instrumentType.toLowerCase().replace(/_/g, '-'));
  if (f.method) q.set('method', f.method.toLowerCase());
  return q;
}

/** Any filter besides the record itself (regular or positional). */
export function isFiltered(f: RecordFilters): boolean {
  return (
    f.period !== 'ALL' ||
    f.symbol !== '' ||
    f.tradeType !== '' ||
    f.direction !== '' ||
    f.instrumentType !== '' ||
    f.method !== ''
  );
}

function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The API's query for these filters. Presets count back from today in the reader's calendar. */
export function apiQuery(f: RecordFilters, now = new Date()) {
  const days = PERIODS.find((p) => p.value === f.period)?.days;
  const from = days ? localDate(new Date(now.getTime() - days * 86_400_000)) : f.period === 'CUSTOM' ? f.from : '';
  const to = f.period === 'CUSTOM' ? f.to : '';
  return {
    category: f.category,
    from: from || undefined,
    to: to || undefined,
    symbol: f.symbol || undefined,
    tradeType: f.tradeType || undefined,
    direction: f.direction || undefined,
    instrumentType: f.instrumentType || undefined,
    method: f.method || undefined,
  };
}

/** One sentence naming the slice on screen, e.g. "Sell signals on BTC/USD, swing trades, last 90 days". */
export function describeFilters(f: RecordFilters, formatDate: (d: string) => string): string {
  const side = f.direction === 'BUY' ? 'Buy signals' : f.direction === 'SELL' ? 'Sell signals' : 'All signals';
  const parts = [f.symbol ? `${side} on ${f.symbol}` : side];
  if (f.instrumentType) parts.push(INSTRUMENT_TYPE_LABELS[f.instrumentType].toLowerCase());
  if (f.method) parts.push(f.method === 'OPTIONS' ? 'options trades' : 'regular trades');
  if (f.tradeType) parts.push(`${TRADE_TYPE_LABELS[f.tradeType].toLowerCase()} trades`);
  const period = PERIODS.find((p) => p.value === f.period);
  if (period?.days) parts.push(`published in the last ${period.days === 365 ? 'year' : period.label}`);
  if (f.period === 'CUSTOM' && f.from && f.to) parts.push(`published ${formatDate(f.from)} to ${formatDate(f.to)}`);
  else if (f.period === 'CUSTOM' && f.from) parts.push(`published from ${formatDate(f.from)}`);
  else if (f.period === 'CUSTOM' && f.to) parts.push(`published up to ${formatDate(f.to)}`);
  if (f.period === 'ALL') parts.push('since the record began');
  return parts.join(', ');
}
