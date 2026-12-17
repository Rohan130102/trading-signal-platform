import type { FeedEvent, SignalCard, SignalsPage, TradeDetail, TradeSummary } from '@signaldesk/domain';
import { type InfiniteData, QueryClient } from '@tanstack/react-query';
import { applyLiveEvent, changesState } from '@/lib/live-cache';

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
    status: 'PUBLISHED',
    priority: 'NORMAL',
    closedFraction: '0',
    version: 1,
    publishedAt: '2026-11-05T09:00:00Z',
    activatedAt: null,
    closedAt: null,
    entryExpiresAt: '2026-11-05T12:00:00Z',
    commentary: null,
    lastEventAt: null,
    lastEventTitle: null,
    updatesCount: 0,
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

const card = (overrides: Partial<SignalCard> = {}): SignalCard => ({
  ...summary(overrides),
  recentUpdates: [],
  unread: false,
  activitySeq: 1,
  outcome: null,
  ...overrides,
});

function activation(version = 2, seq = 10, tradeId = 'trade-1'): FeedEvent {
  return {
    seq,
    id: `event-${seq}`,
    tradeId,
    tradeVersion: version,
    type: 'ENTRY_ACTIVATED',
    category: 'UPDATE',
    tone: 'UPDATE',
    priority: 'NORMAL',
    title: 'SCALPING · Entry Activated',
    body: '',
    payload: {
      after: {
        status: 'ACTIVE',
        stopLoss: '80',
        targets: [{ index: 1, price: '150', status: 'OPEN' }],
        closedFraction: '0',
      },
    },
    tradeStatus: 'ACTIVE',
    createdAt: '2026-11-05T10:00:00.000Z',
  };
}

const clients: QueryClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
});

function seed() {
  const client = new QueryClient();
  clients.push(client);
  const pages: InfiniteData<SignalsPage> = {
    pages: [
      {
        cards: [card({ id: 'other', activitySeq: 3 }), card({ activitySeq: 2 })],
        nextBefore: null,
        headSeq: 3,
        unread: 0,
      },
    ],
    pageParams: [undefined],
  };
  client.setQueryData(['signals', { status: 'ALL' }], pages);
  client.setQueryData<TradeDetail>(['trade', 'trade-1'], {
    ...summary(),
    events: [],
    attachments: [],
    outcome: null,
  } as unknown as TradeDetail);
  client.setQueryData(['active'], { trades: [summary({ id: 'other' }), summary()] });
  return client;
}

describe('live events on screen', () => {
  it('turns the awaiting trade into an active one where it is, with the same id', () => {
    const client = seed();
    applyLiveEvent(client, activation());
    const signals = client.getQueryData<InfiniteData<SignalsPage>>(['signals', { status: 'ALL' }]);
    const activated = signals?.pages[0]?.cards.find((c) => c.id === 'trade-1');
    expect(activated).toMatchObject({ id: 'trade-1', status: 'ACTIVE', version: 2, entryExpiresAt: null });
    expect(signals?.pages[0]?.cards).toHaveLength(2);
    // It moves to the top, as the newest activity, and nothing is removed or added.
    expect(signals?.pages[0]?.cards[0]?.id).toBe('trade-1');
    expect(client.getQueryData<TradeDetail>(['trade', 'trade-1'])).toMatchObject({ status: 'ACTIVE', version: 2 });
    const active = client.getQueryData<{ trades: TradeSummary[] }>(['active']);
    expect(active?.trades.map((t) => [t.id, t.status])).toEqual([
      ['other', 'PUBLISHED'],
      ['trade-1', 'ACTIVE'],
    ]);
  });

  it('changes nothing for a repeated, late or unrelated event', () => {
    const client = seed();
    applyLiveEvent(client, activation());
    const after = client.getQueryData(['signals', { status: 'ALL' }]);
    const detail = client.getQueryData(['trade', 'trade-1']);
    applyLiveEvent(client, activation(2, 10));
    applyLiveEvent(client, activation(1, 9));
    applyLiveEvent(client, activation(5, 11, 'not-on-screen'));
    expect(client.getQueryData(['signals', { status: 'ALL' }])).toBe(after);
    expect(client.getQueryData(['trade', 'trade-1'])).toBe(detail);
  });

  it('animates only changes of state', () => {
    expect(changesState(activation())).toBe(true);
    expect(changesState({ ...activation(), type: 'STOP_MOVED' })).toBe(false);
    expect(changesState({ ...activation(), type: 'TRADE_CLOSED' })).toBe(true);
  });
});
