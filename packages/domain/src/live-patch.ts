import type { FeedEvent, TradeDetail, TradeSummary } from './dto.js';
import type { TargetState } from './lifecycle.js';
import type { SignalCard, SignalsPage } from './signals-feed.js';

/**
 * Applies one live update to a trade as already shown, so the same card changes in place the moment the
 * update arrives: no refresh, no new card. Every published update carries the trade's state afterwards
 * and its version, so applying is exact, and anything older than what is shown (a repeat, or an update
 * overtaken by a reload) is ignored. The server stays the source of truth: clients still reload in the
 * background, and that reload simply agrees.
 */
export function applyEventToTrade<T extends TradeSummary>(trade: T, event: FeedEvent): T {
  if (event.tradeId !== trade.id || event.tradeVersion === null) return trade;
  if (event.tradeVersion <= trade.version) return trade;
  const next: T = {
    ...trade,
    version: event.tradeVersion,
    lastEventAt: event.createdAt,
    lastEventTitle: event.title,
    updatesCount: trade.updatesCount + 1,
  };
  const after = event.payload.after;
  if (after) {
    next.status = after.status;
    next.stopLoss = after.stopLoss;
    next.closedFraction = after.closedFraction;
    next.targets = after.targets.map((t): TargetState => {
      const known = trade.targets.find((k) => k.index === t.index);
      return {
        index: t.index,
        price: t.price,
        status: t.status,
        originalPrice: known?.originalPrice ?? t.price,
        hitAt: t.status === 'HIT' ? (known?.hitAt ?? event.createdAt) : null,
      };
    });
    if (trade.stopLoss !== null && after.stopLoss !== null && after.stopLoss !== trade.stopLoss) {
      next.stopUpdatedAt = event.createdAt;
    }
  }
  const p = event.payload;
  switch (event.type) {
    case 'ENTRY_ACTIVATED':
      next.activatedAt = event.createdAt;
      // A trade that is running no longer waits for its entry, so it cannot expire.
      next.entryExpiresAt = null;
      if (p.finalEntry) {
        next.entryType = 'SINGLE';
        next.entryLow = p.finalEntry;
        next.entryHigh = p.finalEntry;
      }
      if (next.originalStopLoss === null && p.activatedStop) next.originalStopLoss = p.activatedStop;
      break;
    case 'TRADE_CLOSED':
    case 'TRADE_CANCELLED':
    case 'ENTRY_EXPIRED':
      next.closedAt = event.createdAt;
      break;
    case 'CORRECTION':
      if (p.correctedEntry) {
        next.entryLow = p.correctedEntry.low;
        next.entryHigh = p.correctedEntry.high;
      }
      if (p.correctedActivatedAt) next.activatedAt = p.correctedActivatedAt;
      if (p.correctedTradeType) next.tradeType = p.correctedTradeType;
      break;
    case 'TRAIL_INSTRUCTION':
    case 'URGENT_INSTRUCTION':
      if (p.message) {
        next.latestInstruction = {
          message: p.message,
          at: event.createdAt,
          urgent: event.type === 'URGENT_INSTRUCTION',
        };
      }
      break;
    default:
      break;
  }
  return next;
}

/** The same, for a card in the Signals list: it also moves to the top and gains the update. */
export function applyEventToCard(card: SignalCard, event: FeedEvent): SignalCard {
  const trade = applyEventToTrade(card, event);
  if (trade === card) return card;
  const updates = card.recentUpdates.some((u) => u.seq === event.seq)
    ? card.recentUpdates
    : [{ ...event, tradeStatus: trade.status }, ...card.recentUpdates].slice(0, 4);
  return { ...trade, recentUpdates: updates, unread: true, activitySeq: Math.max(card.activitySeq, event.seq) };
}

/** The trade's own page: its state, and the update added to its history once. */
export function applyEventToDetail<T extends TradeDetail>(detail: T, event: FeedEvent): T {
  const trade = applyEventToTrade(detail, event);
  if (trade === detail) return detail;
  const events = detail.events.some((e) => e.seq === event.seq)
    ? detail.events
    : [{ ...event, tradeStatus: trade.status }, ...detail.events];
  return { ...trade, events };
}

/**
 * Applies an update across loaded pages of the Signals list. The card keeps its identity (same trade id)
 * and moves to the top, as the server orders by latest activity. A trade not on screen is left to the
 * background reload, which also brings in brand-new signals.
 */
export function applyEventToPages<P extends Pick<SignalsPage, 'cards'>>(pages: readonly P[], event: FeedEvent): P[] {
  if (!event.tradeId) return pages as P[];
  let found: SignalCard | null = null;
  let changed: SignalCard | null = null;
  for (const page of pages) {
    const card = page.cards.find((c) => c.id === event.tradeId);
    if (card) {
      found = card;
      changed = applyEventToCard(card, event);
      break;
    }
  }
  if (!found || !changed || changed === found) return pages as P[];
  const updated = changed;
  return pages.map((page, i) => {
    const rest = page.cards.filter((c) => c.id !== updated.id);
    if (i !== 0) return rest.length === page.cards.length ? page : { ...page, cards: rest };
    const cards = [...rest];
    const at = cards.findIndex((c) => c.activitySeq < updated.activitySeq);
    cards.splice(at === -1 ? cards.length : at, 0, updated);
    return { ...page, cards };
  });
}

/** For flat lists of trades (Active, History, the admin's list). */
export function applyEventToList<T extends TradeSummary>(list: readonly T[], event: FeedEvent): T[] {
  if (!event.tradeId || !list.some((t) => t.id === event.tradeId)) return list as T[];
  return list.map((t) => (t.id === event.tradeId ? applyEventToTrade(t, event) : t));
}
