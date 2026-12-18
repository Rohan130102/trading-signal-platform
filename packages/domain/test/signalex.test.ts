import { describe, expect, it } from 'vitest';
import {
  applyEventToDetail,
  applyEventToList,
  applyEventToPages,
  applyEventToTrade,
  countActiveFilters,
  currencySymbol,
  decide,
  defaultTemplate,
  DomainError,
  EMPTY_SIGNAL_FILTER,
  type FeedEvent,
  filterToQuery,
  latestInstruction,
  moneyLabel,
  normaliseFilter,
  publishSignalSchema,
  renderTemplateText,
  type SignalCard,
  signalsQuerySchema,
  sniffImageType,
  stopChangeRisk,
  stopHistory,
  submitFeedbackSchema,
  type TradeCommand,
  tradeCommandSchema,
  type TradeDetail,
  type TradeState,
  type TradeSummary,
  trailInstructionText,
  TRAIL_INSTRUCTION_PRESETS,
  withTradeTypePrefix,
  allowedActions,
} from '../src/index.js';
import { KEY, NOW, tradeState, XAU } from './fixtures.js';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type Cmd = DistributiveOmit<TradeCommand, 'expectedVersion' | 'idempotencyKey'>;
const run = (state: TradeState, cmd: Cmd) =>
  decide(state, { expectedVersion: state.version, idempotencyKey: KEY, ...cmd } as TradeCommand, NOW);
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return 'NO_ERROR';
};

const INR = { ...XAU, symbol: 'NIFTY24500CE', quoteCurrency: 'INR' };

describe('trade types', () => {
  it('prefixes alert titles once, and leaves trades without a type alone', () => {
    expect(withTradeTypePrefix('BUY NIFTY 24500 CE', 'SCALPING')).toBe('SCALPING · BUY NIFTY 24500 CE');
    expect(withTradeTypePrefix('SCALPING · BUY NIFTY', 'SCALPING')).toBe('SCALPING · BUY NIFTY');
    expect(withTradeTypePrefix('BUY NIFTY', null)).toBe('BUY NIFTY');
  });

  it('defaults new signals to intraday, so older admin apps keep publishing', () => {
    const base = {
      instrumentId: '6b1f0a52-4f55-4b8e-9d10-222222222222',
      direction: 'BUY',
      entryType: 'SINGLE',
      entryLow: '100',
      entryHigh: '100',
      targets: ['120'],
      stopLoss: '80',
      idempotencyKey: KEY,
    };
    expect(publishSignalSchema.parse(base).tradeType).toBe('INTRADAY');
    expect(publishSignalSchema.parse({ ...base, tradeType: 'SCALPING' }).tradeType).toBe('SCALPING');
    expect(publishSignalSchema.safeParse({ ...base, tradeType: 'POSITIONAL' }).success).toBe(false);
  });

  it('is part of saved filters and of the query string, and unknown values are dropped', () => {
    const filter = normaliseFilter({ symbols: [], status: 'ALL', tradeType: 'SWING' });
    expect(filter.tradeType).toBe('SWING');
    expect(countActiveFilters(filter)).toBe(1);
    expect(filterToQuery(filter).tradeType).toBe('SWING');
    expect(normaliseFilter({ tradeType: 'HODL' }).tradeType).toBeNull();
    expect(signalsQuerySchema.parse({ tradeType: 'SCALPING' }).tradeType).toBe('SCALPING');
    expect(countActiveFilters(EMPTY_SIGNAL_FILTER)).toBe(0);
  });

  it('can be corrected after publication, as a recorded change, including on a closed trade', () => {
    const closed = tradeState({ status: 'CLOSED', tradeType: 'INTRADAY', closedFraction: '1' });
    const d = run(closed, { action: 'CORRECT', reason: 'It was a scalp', tradeType: 'SCALPING' });
    expect(d.next.tradeType).toBe('SCALPING');
    expect(d.events[0]?.type).toBe('CORRECTION');
    expect(d.events[0]?.payload.changes).toEqual([{ field: 'Trade type', from: 'Intraday', to: 'Scalping' }]);
    expect(d.events[0]?.payload.previousTradeType).toBe('INTRADAY');
    // A trade from before types existed can be given one.
    const legacy = run(tradeState(), { action: 'CORRECT', reason: 'Classify it', tradeType: 'SWING' });
    expect(legacy.events[0]?.payload.changes?.[0]).toEqual({ field: 'Trade type', from: null, to: 'Swing' });
    expect(
      code(() => run(tradeState({ tradeType: 'SWING' }), { action: 'CORRECT', reason: 'Same', tradeType: 'SWING' })),
    ).toBe('NO_CHANGE');
  });
});

describe('alert wording', () => {
  it('writes prices with the currency symbol when the currency has one', () => {
    expect(currencySymbol('INR')).toBe('₹');
    expect(currencySymbol('usdt')).toBe('');
    expect(moneyLabel(INR, '80')).toBe('₹80.00');
  });

  it('shows a stop-loss update as old → new', () => {
    const state = tradeState({
      spec: INR,
      entry: { type: 'SINGLE', low: '100', high: '100' },
      stopLoss: '80',
      originalStopLoss: '80',
      targets: [{ index: 1, price: '150', originalPrice: '150', status: 'OPEN', hitAt: null }],
    });
    const d = run(state, { action: 'MOVE_STOP', price: '110', allowWiden: false });
    const body = renderTemplateText(defaultTemplate('STOP_MOVED').body, d.events[0]!.templateContext);
    expect(body).toContain('SL: ₹80.00 → ₹110.00');
  });

  it('writes an activation as Entry and SL on one line', () => {
    const state = tradeState({
      spec: INR,
      status: 'PUBLISHED',
      entry: { type: 'SINGLE', low: '105', high: '105' },
      stopLoss: '85',
      originalStopLoss: '85',
      targets: [{ index: 1, price: '150', originalPrice: '150', status: 'OPEN', hitAt: null }],
      activatedAt: null,
    });
    const d = run(state, { action: 'ACTIVATE' });
    const t = defaultTemplate('ENTRY_ACTIVATED');
    expect(renderTemplateText(t.title, d.events[0]!.templateContext)).toBe('Entry Activated');
    expect(renderTemplateText(t.body, d.events[0]!.templateContext)).toContain('Entry: ₹105.00 | SL: ₹85.00');
  });
});

describe('stop-loss updates', () => {
  it('knows which way is tighter for each direction', () => {
    expect(stopChangeRisk('BUY', '80', '110')).toBe('TIGHTER');
    expect(stopChangeRisk('BUY', '110', '80')).toBe('LOOSER');
    expect(stopChangeRisk('SELL', '120', '100')).toBe('TIGHTER');
    expect(stopChangeRisk('SELL', '100', '120')).toBe('LOOSER');
    expect(stopChangeRisk('SELL', '100', '100.00')).toBe('SAME');
  });

  it('asks for confirmation before loosening, whichever way the trade runs', () => {
    expect(code(() => run(tradeState(), { action: 'MOVE_STOP', price: '3100', allowWiden: false }))).toBe(
      'WIDENS_RISK',
    );
    expect(run(tradeState(), { action: 'MOVE_STOP', price: '3100', allowWiden: true }).next.stopLoss).toBe('3100');
    const sell = tradeState({
      direction: 'SELL',
      stopLoss: '3400',
      originalStopLoss: '3400',
      targets: [{ index: 1, price: '3150', originalPrice: '3150', status: 'OPEN', hitAt: null }],
    });
    expect(code(() => run(sell, { action: 'MOVE_STOP', price: '3420', allowWiden: false }))).toBe('WIDENS_RISK');
    expect(run(sell, { action: 'MOVE_STOP', price: '3380', allowWiden: false }).next.stopLoss).toBe('3380');
  });

  it('keeps the original stop-loss when the current one moves', () => {
    const d = run(tradeState(), { action: 'MOVE_STOP', price: '3350', allowWiden: false });
    expect(d.next.stopLoss).toBe('3350');
    expect(d.next.originalStopLoss).toBe('3120');
    expect(d.events[0]?.payload).toMatchObject({ previousStop: '3120', newStop: '3350', stopKind: 'MANUAL' });
  });

  it('moving to the entry after a trail past it needs confirmation, because it gives profit back', () => {
    const trailed = tradeState({ stopLoss: '3350' });
    expect(code(() => run(trailed, { action: 'MOVE_STOP_BREAKEVEN' }))).toBe('WIDENS_RISK');
    expect(run(trailed, { action: 'MOVE_STOP_BREAKEVEN', allowWiden: true }).next.stopLoss).toBe('3300');
    // From below the entry it simply protects the trade.
    expect(run(tradeState(), { action: 'MOVE_STOP_BREAKEVEN' }).next.stopLoss).toBe('3300');
  });

  it('a trailing instruction is words only: the stop-loss on record does not change', () => {
    const state = tradeState();
    const message = trailInstructionText('TRAIL_BELOW_SWING', 'BUY');
    const d = run(state, { action: 'TRAIL_INSTRUCTION', message, preset: 'TRAIL_BELOW_SWING' });
    expect(d.next.stopLoss).toBe(state.stopLoss);
    expect(d.next.version).toBe(state.version + 1);
    expect(d.events).toHaveLength(1);
    expect(d.events[0]).toMatchObject({
      type: 'TRAIL_INSTRUCTION',
      broadcast: true,
      templateKind: 'TRAIL_INSTRUCTION',
    });
    expect(d.events[0]?.payload).toMatchObject({ message, instruction: 'TRAIL_BELOW_SWING' });
    expect(d.events[0]?.payload.after?.stopLoss).toBe('3120');
    const body = renderTemplateText(defaultTemplate('TRAIL_INSTRUCTION').body, d.events[0]!.templateContext);
    expect(body).toBe(`BUY XAU/USD\n${message}`);
  });

  it('trailing instructions are for running trades, and need words', () => {
    expect(allowedActions('ACTIVE')).toContain('TRAIL_INSTRUCTION');
    expect(allowedActions('PUBLISHED')).not.toContain('TRAIL_INSTRUCTION');
    expect(code(() => run(tradeState({ status: 'PUBLISHED' }), { action: 'TRAIL_INSTRUCTION', message: 'x' }))).toBe(
      'INVALID_TRANSITION',
    );
    const parsed = tradeCommandSchema.safeParse({
      action: 'TRAIL_INSTRUCTION',
      expectedVersion: 1,
      idempotencyKey: KEY,
      message: '   ',
    });
    expect(parsed.success).toBe(false);
    for (const preset of TRAIL_INSTRUCTION_PRESETS) {
      expect(trailInstructionText(preset, 'SELL').length).toBeGreaterThan(10);
    }
    expect(trailInstructionText('TRAIL_BELOW_SWING', 'SELL')).toContain('swing high');
  });

  it('reads the stop-loss history from the published updates, newest first', () => {
    const events: FeedEvent[] = [
      feedEvent({ seq: 1, type: 'SIGNAL_PUBLISHED', stop: '80', at: '2026-11-05T09:00:00Z' }),
      feedEvent({ seq: 2, type: 'ENTRY_ACTIVATED', stop: '80', at: '2026-11-05T09:05:00Z' }),
      feedEvent({ seq: 5, type: 'STOP_MOVED', stop: '110', at: '2026-11-05T09:30:00Z', stopKind: 'MANUAL' }),
      feedEvent({ seq: 3, type: 'STOP_MOVED', stop: '100', at: '2026-11-05T09:20:00Z', stopKind: 'BREAKEVEN' }),
      feedEvent({
        seq: 6,
        type: 'TRAIL_INSTRUCTION',
        stop: '110',
        at: '2026-11-05T09:40:00Z',
        message: 'Trail to cost.',
      }),
    ];
    expect(stopHistory(events)).toEqual([
      { at: '2026-11-05T09:30:00Z', from: '100', to: '110', kind: 'UPDATE' },
      { at: '2026-11-05T09:20:00Z', from: '80', to: '100', kind: 'BREAKEVEN' },
    ]);
    expect(latestInstruction(events)).toEqual({ message: 'Trail to cost.', at: '2026-11-05T09:40:00Z', urgent: false });
  });
});

describe('live updates applied in place', () => {
  it('activates the same trade: status, time and expiry change, nothing else is created', () => {
    const awaiting = summary({ status: 'PUBLISHED', version: 1, entryExpiresAt: '2026-11-05T12:00:00Z' });
    const event = feedEvent({ seq: 10, type: 'ENTRY_ACTIVATED', stop: '80', version: 2, status: 'ACTIVE' });
    const next = applyEventToTrade(awaiting, event);
    expect(next.id).toBe(awaiting.id);
    expect(next.status).toBe('ACTIVE');
    expect(next.activatedAt).toBe(event.createdAt);
    expect(next.entryExpiresAt).toBeNull();
    expect(next.version).toBe(2);
  });

  it('ignores repeats and anything older than what is shown', () => {
    const active = summary({ status: 'ACTIVE', version: 3 });
    const stale = feedEvent({ seq: 9, type: 'ENTRY_ACTIVATED', stop: '80', version: 2, status: 'ACTIVE' });
    expect(applyEventToTrade(active, stale)).toBe(active);
    const same = feedEvent({ seq: 11, type: 'STOP_MOVED', stop: '90', version: 3 });
    expect(applyEventToTrade(active, same)).toBe(active);
    const other = feedEvent({ seq: 12, type: 'STOP_MOVED', stop: '90', version: 4, tradeId: 'another' });
    expect(applyEventToTrade(active, other)).toBe(active);
  });

  it('records the time of a stop-loss change and the newest instruction', () => {
    const active = summary({ status: 'ACTIVE', version: 3, stopLoss: '80' });
    const moved = applyEventToTrade(active, feedEvent({ seq: 11, type: 'STOP_MOVED', stop: '110', version: 4 }));
    expect(moved.stopLoss).toBe('110');
    expect(moved.originalStopLoss).toBe('80');
    expect(moved.stopUpdatedAt).toBe('2026-11-05T10:00:00.000Z');
    const told = applyEventToTrade(
      moved,
      feedEvent({ seq: 12, type: 'TRAIL_INSTRUCTION', stop: '110', version: 5, message: 'Hold and trail.' }),
    );
    expect(told.stopLoss).toBe('110');
    expect(told.latestInstruction?.message).toBe('Hold and trail.');
  });

  it('moves the card to the top of the list without duplicating it', () => {
    const a = card({ id: 'a', activitySeq: 30 });
    const b = card({ id: 'b', activitySeq: 20, status: 'PUBLISHED', version: 1 });
    const c = card({ id: 'c', activitySeq: 10 });
    const pages = [{ cards: [a, b] }, { cards: [c] }];
    const event = feedEvent({
      seq: 40,
      type: 'ENTRY_ACTIVATED',
      stop: '80',
      version: 2,
      status: 'ACTIVE',
      tradeId: 'b',
    });
    const next = applyEventToPages(pages, event);
    expect(next[0]?.cards.map((x) => x.id)).toEqual(['b', 'a']);
    expect(next[0]?.cards[0]?.status).toBe('ACTIVE');
    expect(next[0]?.cards[0]?.recentUpdates[0]?.seq).toBe(40);
    expect(next[1]).toBe(pages[1]);
    // Applying the same update again changes nothing.
    expect(applyEventToPages(next, event)).toBe(next);
    // A trade that is not on screen is left to the reload.
    expect(applyEventToPages(pages, { ...event, tradeId: 'zzz' })).toBe(pages);
  });

  it('adds the update to the trade page once, and patches flat lists', () => {
    const detail: TradeDetail = {
      ...summary({ status: 'PUBLISHED', version: 1 }),
      events: [],
      outcome: null,
      attachments: [],
    };
    const event = feedEvent({ seq: 40, type: 'ENTRY_ACTIVATED', stop: '80', version: 2, status: 'ACTIVE' });
    const once = applyEventToDetail(detail, event);
    expect(once.events.map((e) => e.seq)).toEqual([40]);
    expect(applyEventToDetail(once, event)).toBe(once);
    const list = [summary({ status: 'PUBLISHED', version: 1 }), summary({ id: 'other' })];
    expect(applyEventToList(list, event)[0]?.status).toBe('ACTIVE');
    expect(applyEventToList(list, event)[1]).toBe(list[1]);
  });
});

describe('attachments and feedback', () => {
  it('recognises images by their content, not their name', () => {
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(new TextEncoder().encode('\0\0\0\x18ftypheic'))).toBe('image/heic');
    expect(sniffImageType(new TextEncoder().encode('%PDF-1.7'))).toBeNull();
    expect(sniffImageType(new Uint8Array([]))).toBeNull();
  });

  it('validates feedback before it is sent', () => {
    const ok = submitFeedbackSchema.safeParse({ category: 'BUG', message: 'The alert came late', idempotencyKey: KEY });
    expect(ok.success).toBe(true);
    expect(submitFeedbackSchema.safeParse({ category: 'BUG', message: 'hi', idempotencyKey: KEY }).success).toBe(false);
    expect(
      submitFeedbackSchema.safeParse({ category: 'BUG', message: 'Fine message', rating: 6, idempotencyKey: KEY })
        .success,
    ).toBe(false);
    expect(
      submitFeedbackSchema.safeParse({ category: 'PRAISE', message: 'Fine message', idempotencyKey: KEY }).success,
    ).toBe(false);
  });
});

/* ---------- helpers ---------- */

function summary(overrides: Partial<TradeSummary> = {}): TradeSummary {
  return {
    id: 'trade-1',
    ref: 'T-0001',
    symbol: 'NIFTY24500CE',
    displayName: 'NIFTY 24500 CE',
    pricePrecision: 2,
    quoteCurrency: 'INR',
    unitLabel: 'lot',
    pointSize: '1',
    direction: 'BUY',
    entryType: 'SINGLE',
    entryLow: '100',
    entryHigh: '100',
    stopLoss: '80',
    originalStopLoss: '80',
    targets: [{ index: 1, price: '150', originalPrice: '150', status: 'OPEN', hitAt: null }],
    status: 'ACTIVE',
    priority: 'NORMAL',
    closedFraction: '0',
    version: 2,
    publishedAt: '2026-11-05T09:00:00Z',
    activatedAt: null,
    closedAt: null,
    entryExpiresAt: null,
    commentary: null,
    lastEventAt: null,
    lastEventTitle: null,
    updatesCount: 1,
    tradeType: 'SCALPING',
    stopUpdatedAt: null,
    latestInstruction: null,
    attachmentCount: 0,
    assetClass: 'CRYPTO',
    exchange: null,
    option: null,
    category: 'REGULAR',
    publishMode: 'LIVE',
    ...overrides,
  };
}

function card(overrides: Partial<SignalCard> = {}): SignalCard {
  return { ...summary(overrides), recentUpdates: [], unread: false, activitySeq: 1, outcome: null, ...overrides };
}

function feedEvent(o: {
  seq: number;
  type: FeedEvent['type'];
  stop: string;
  at?: string;
  version?: number;
  status?: FeedEvent['tradeStatus'];
  stopKind?: 'MANUAL' | 'BREAKEVEN' | 'TRAIL';
  message?: string;
  tradeId?: string;
}): FeedEvent {
  const status = o.status ?? 'ACTIVE';
  return {
    seq: o.seq,
    id: `event-${o.seq}`,
    tradeId: o.tradeId ?? 'trade-1',
    tradeVersion: o.version ?? o.seq,
    type: o.type,
    category: 'UPDATE',
    tone: 'UPDATE',
    priority: 'NORMAL',
    title: o.type,
    body: '',
    payload: {
      ...(o.stopKind ? { stopKind: o.stopKind } : {}),
      ...(o.message ? { message: o.message } : {}),
      after: {
        status: status ?? 'ACTIVE',
        stopLoss: o.stop,
        targets: [{ index: 1, price: '150', status: 'OPEN' }],
        closedFraction: '0',
      },
    },
    tradeStatus: status,
    createdAt: o.at ?? '2026-11-05T10:00:00.000Z',
  };
}
