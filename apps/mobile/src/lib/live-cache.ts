import {
  type AdminTradeDetail,
  applyEventToDetail,
  applyEventToList,
  applyEventToPages,
  applyEventToTrade,
  type FeedEvent,
  type SignalsPage,
  type TradeDetail,
  type TradeSummary,
} from '@signaldesk/domain';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';

type WithTrades = { trades: TradeSummary[] };
const hasTrades = (d: unknown): d is WithTrades =>
  typeof d === 'object' && d !== null && Array.isArray((d as WithTrades).trades);

/** Events that move a trade from one state to another, so a card may change group or badge. */
const STATE_CHANGES = new Set<FeedEvent['type']>([
  'ENTRY_ACTIVATED',
  'PARTIAL_BOOKED',
  'TRADE_CLOSED',
  'TRADE_CANCELLED',
  'ENTRY_EXPIRED',
]);

export function changesState(event: FeedEvent): boolean {
  return STATE_CHANGES.has(event.type);
}

/**
 * Applies a live event to every copy of its trade already on screen, at once and in place: the same card, the same
 * id, nothing removed and added back. Each copy changes only if the event is newer than it (by trade version), so a
 * repeated or late event changes nothing. The lists are still read again afterwards, and the server's answer wins.
 */
export function applyLiveEvent(client: QueryClient, event: FeedEvent): void {
  const tradeId = event.tradeId;
  if (!tradeId || event.tradeVersion === null) return;
  client.setQueriesData<InfiniteData<SignalsPage>>({ queryKey: ['signals'] }, (data) => {
    if (!data?.pages) return data;
    const pages = applyEventToPages(data.pages, event);
    return pages === data.pages ? data : { ...data, pages };
  });
  client.setQueryData<TradeDetail>(['trade', tradeId], (d) => (d ? applyEventToDetail(d, event) : d));
  client.setQueryData<AdminTradeDetail>(['admin', 'trade', tradeId], (d) => {
    if (!d) return d;
    const next = applyEventToTrade(d, event);
    // Administrator events carry delivery details the stream does not; the refetch brings the new one in.
    return next === d ? d : { ...next, events: d.events };
  });
  for (const key of [['active'], ['history'], ['admin', 'trades']]) {
    client.setQueriesData<unknown>({ queryKey: key }, (d: unknown) => {
      if (Array.isArray(d)) return applyEventToList(d as TradeSummary[], event);
      if (!hasTrades(d)) return d;
      const trades = applyEventToList(d.trades, event);
      return trades === d.trades ? d : { ...d, trades };
    });
  }
}
