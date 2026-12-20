import { Injectable } from '@nestjs/common';
import {
  type AdminEvent,
  type AdminTradeDetail,
  aggregateClosures,
  allowedActions,
  type DispatchSummary,
  type Direction,
  type FeedPage,
  type HistoryResponse,
  LIVE_STATUSES,
  statusesForGroup,
  type StatusGroup,
  localDateToInstant,
  endOfLocalDateExclusive,
  type TradeDetail,
  type TradeStatus,
  type TradeSummary,
  type TradeType,
  type PublishMode,
  type TradeCategory,
  symbolSearchKey,
  type TradingMethod,
} from '@signaldesk/domain';
import { notFound } from '../common/http.js';
import { Prisma, PrismaService, str } from '../db/prisma.service.js';
import { AudienceService } from '../feed/audience.service.js';
import { broadcastHead } from '../feed/broadcast-head.js';
import { SettingsService } from '../settings/settings.service.js';
import { AttachmentsService } from '../attachments/attachments.service.js';
import {
  toAdminClosure,
  toClosureRecord,
  toFeedEvent,
  toPublicOutcome,
  toTradeReturns,
  toTradeSummary,
} from './mappers.js';
import { TradeExtrasService } from './trade-extras.js';

const WITH_LAST = {
  events: { where: { broadcast: true }, orderBy: { seq: 'desc' as const }, take: 1 },
  _count: { select: { events: { where: { broadcast: true } } } },
};

export interface HistoryFilter {
  q?: string;
  symbol?: string;
  symbols?: string[];
  direction?: Direction;
  tradeType?: TradeType;
  category?: TradeCategory;
  /** Regular or options trades only. Left out: both. */
  method?: TradingMethod;
  /** Administrators only. Subscriber queries never see a trial, whatever is asked (see AudienceService). */
  mode?: 'ANY' | PublishMode;
  status?: TradeStatus;
  group?: StatusGroup;
  visibility?: 'ALL' | 'SHOWN' | 'HIDDEN';
  archived?: 'ANY' | 'ARCHIVED' | 'NOT_ARCHIVED';
  removed?: 'ANY' | 'REMOVED' | 'NOT_REMOVED';
  /** Master Admin only (the controller enforces it). Anyone else never sees a deleted trade. */
  deleted?: 'NOT_DELETED' | 'DELETED';
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

@Injectable()
export class TradesQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audience: AudienceService,
    private readonly extras: TradeExtrasService,
    private readonly attachments: AttachmentsService,
  ) {}

  async feed(
    userId: string,
    query: { before?: number; after?: number; limit: number; symbol?: string },
  ): Promise<FeedPage> {
    const ascending = query.after !== undefined;
    // The head is read before the events: see broadcastHead.
    const [from, head] = await Promise.all([this.audience.periods(userId), broadcastHead(this.prisma)]);
    const where: Prisma.SignalEventWhereInput = {
      broadcast: true,
      ...this.audience.eventWhere(from),
      ...(ascending ? { seq: { gt: BigInt(query.after as number) } } : {}),
      ...(query.before !== undefined ? { seq: { lt: BigInt(query.before) } } : {}),
      ...(query.symbol ? { payload: { path: ['symbol'], equals: query.symbol } } : {}),
    };
    const rows = await this.prisma.signalEvent.findMany({
      where,
      orderBy: { seq: ascending ? 'asc' : 'desc' },
      take: query.limit + 1,
      include: { trade: { select: { status: true } } },
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const [user, unread] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { lastReadSeq: true } }),
      this.audience.unreadCount(userId),
    ]);
    return {
      events: page.map((r) => toFeedEvent(r, r.trade?.status ?? null)),
      headSeq: head,
      lastReadSeq: Number(user.lastReadSeq),
      unread,
      hasMore,
    };
  }

  async markRead(userId: string, seq: number): Promise<number> {
    const head = await this.prisma.signalEvent.aggregate({ where: { broadcast: true }, _max: { seq: true } });
    const bounded = BigInt(Math.min(seq, Number(head._max.seq ?? 0)));
    // Monotonic: a slower tab can never move the read marker backwards.
    await this.prisma
      .$executeRaw`UPDATE users SET last_read_seq = GREATEST(last_read_seq, ${bounded}) WHERE id = ${userId}::uuid`;
    return this.audience.unreadCount(userId);
  }

  /**
   * Trades live right now that this person may open. The same audience rule as the trade page: a list that showed
   * every live trade let a member whose access began after a trade was published (or who was between memberships)
   * see it in the list and then get "not available" on opening it, and showed them its levels.
   */
  async activeTrades(userId: string): Promise<TradeSummary[]> {
    const from = await this.audience.periods(userId);
    const rows = await this.prisma.trade.findMany({
      where: { status: { in: [...LIVE_STATUSES] as TradeStatus[] }, AND: [this.audience.tradeWhere(from)] },
      orderBy: { publishedAt: 'desc' },
      include: WITH_LAST,
    });
    const extras = await this.extras.forTrades(rows.map((r) => r.id));
    return rows.map((r) => toTradeSummary(r, extras.get(r.id)));
  }

  private async historyWhere(
    filter: HistoryFilter,
    hiddenIds?: string[],
    audience?: Prisma.TradeWhereInput,
  ): Promise<Prisma.TradeWhereInput> {
    const tz = await this.settings.timezone();
    const q = filter.q?.trim();
    const symbols = [...new Set([...(filter.symbols ?? []), ...(filter.symbol ? [filter.symbol] : [])])];
    // "btcusd" finds BTC/USD and BTC-USD: instruments matched on letters and digits only (a small table).
    const qKey = q ? symbolSearchKey(q) : '';
    const keyMatches = qKey
      ? (await this.prisma.instrument.findMany({ select: { id: true, symbol: true, displayName: true } }))
          .filter((i) => symbolSearchKey(i.symbol).includes(qKey) || symbolSearchKey(i.displayName).includes(qKey))
          .map((i) => i.id)
      : [];
    const grouped = filter.group ? statusesForGroup(filter.group) : null;
    return {
      AND: [
        { status: filter.status ?? (grouped ? { in: grouped as TradeStatus[] } : { not: 'DRAFT' }) },
        { status: { not: 'DRAFT' } },
        ...(audience ? [audience] : []),
        ...(filter.removed === 'REMOVED'
          ? [{ removal: { isNot: null } }]
          : filter.removed === 'NOT_REMOVED'
            ? [{ removal: { is: null } }]
            : []),
        filter.deleted === 'DELETED' ? { deletion: { isNot: null } } : { deletion: { is: null } },
      ],
      ...(symbols.length > 0 ? { instrument: { symbol: { in: symbols } } } : {}),
      ...(filter.direction ? { direction: filter.direction } : {}),
      ...(filter.tradeType ? { tradeType: filter.tradeType } : {}),
      ...(filter.category ? { category: filter.category } : {}),
      ...(filter.method ? { optionRight: filter.method === 'OPTIONS' ? { not: null } : null } : {}),
      ...(filter.mode && filter.mode !== 'ANY' ? { publishMode: filter.mode } : {}),
      ...(filter.visibility === 'HIDDEN' ? { id: { in: hiddenIds ?? [] } } : {}),
      ...(filter.visibility === 'SHOWN' && (hiddenIds?.length ?? 0) > 0 ? { id: { notIn: hiddenIds } } : {}),
      ...(filter.archived === 'ARCHIVED'
        ? { archive: { isNot: null } }
        : filter.archived === 'NOT_ARCHIVED'
          ? { archive: { is: null } }
          : {}),
      ...(q
        ? {
            OR: [
              { ref: { contains: q, mode: 'insensitive' } },
              { instrument: { symbol: { contains: q, mode: 'insensitive' } } },
              { instrument: { displayName: { contains: q, mode: 'insensitive' } } },
              ...(keyMatches.length > 0 ? [{ instrumentId: { in: keyMatches } }] : []),
              { commentary: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(filter.from || filter.to
        ? {
            publishedAt: {
              ...(filter.from ? { gte: localDateToInstant(filter.from, tz) } : {}),
              ...(filter.to ? { lt: endOfLocalDateExclusive(filter.to, tz) } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * This subscriber's trade history: trades of their membership that are still on subscriber screens, with
   * whether they hid it and whether an administrator archived it.
   */
  async history(filter: HistoryFilter, userId: string): Promise<HistoryResponse> {
    const [hiddenRows, from] = await Promise.all([
      this.prisma.userHiddenItem.findMany({ where: { userId, itemType: 'TRADE' }, select: { itemId: true } }),
      this.audience.periods(userId),
    ]);
    const hidden = new Set(hiddenRows.map((r) => r.itemId));
    const where = await this.historyWhere(
      { ...filter, removed: 'ANY', deleted: 'NOT_DELETED' },
      [...hidden],
      this.audience.tradeWhere(from),
    );
    const [rows, total] = await Promise.all([
      this.prisma.trade.findMany({
        where,
        orderBy: { publishedAt: 'desc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: { ...WITH_LAST, closures: true, archive: { select: { tradeId: true } } },
      }),
      this.prisma.trade.count({ where }),
    ]);
    const extras = await this.extras.forTrades(rows.map((r) => r.id));
    return {
      trades: rows.map((r) => ({
        ...toTradeSummary(r, extras.get(r.id)),
        outcome: toPublicOutcome(r),
        hidden: hidden.has(r.id),
        archived: r.archive !== null,
      })),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async subscriberDetail(id: string, userId: string): Promise<TradeDetail> {
    const from = await this.audience.periods(userId);
    const row = await this.prisma.trade.findFirst({
      where: { id, status: { not: 'DRAFT' }, AND: [this.audience.tradeWhere(from)] },
      include: { ...WITH_LAST, closures: true, archive: { select: { tradeId: true } } },
    });
    if (!row) throw notFound('Trade not found');
    const events = await this.prisma.signalEvent.findMany({
      where: { tradeId: id, broadcast: true },
      orderBy: { seq: 'asc' },
    });
    const [hiddenCount, extras, attachments] = await Promise.all([
      this.prisma.userHiddenItem.count({ where: { userId, itemType: 'TRADE', itemId: id } }),
      this.extras.forTrade(id),
      this.attachments.listForTrade(id),
    ]);
    const hidden = hiddenCount > 0;
    return {
      ...toTradeSummary(row, extras),
      events: events.map((e) => toFeedEvent(e, row.status)),
      outcome: toPublicOutcome(row),
      attachments,
      hidden,
      archived: row.archive !== null,
    };
  }

  async adminList(filter: HistoryFilter & { live?: boolean }) {
    const base = await this.historyWhere(filter);
    const where: Prisma.TradeWhereInput =
      filter.live === true ? { ...base, status: { in: [...LIVE_STATUSES] as TradeStatus[] } } : base;
    const [rows, total] = await Promise.all([
      this.prisma.trade.findMany({
        where,
        orderBy: { publishedAt: 'desc' },
        skip: (filter.page - 1) * filter.pageSize,
        take: filter.pageSize,
        include: {
          ...WITH_LAST,
          closures: true,
          archive: { select: { archivedAt: true } },
          removal: { select: { removedAt: true } },
          deletion: { select: { deletedAt: true } },
        },
      }),
      this.prisma.trade.count({ where }),
    ]);
    const extras = await this.extras.forTrades(rows.map((r) => r.id));
    return {
      trades: rows.map((r) => {
        const closures = r.closures.filter((c) => c.supersededByEventId === null);
        return {
          ...toTradeSummary(r, extras.get(r.id)),
          archivedAt: r.archive?.archivedAt.toISOString() ?? null,
          removedAt: r.removal?.removedAt.toISOString() ?? null,
          deletedAt: r.deletion?.deletedAt.toISOString() ?? null,
          aggregate:
            closures.length > 0 ? aggregateClosures(closures.map(toClosureRecord), r.status === 'CLOSED') : null,
          returns: toTradeReturns(r),
        };
      }),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async dispatchSummaries(eventIds: string[]): Promise<Map<string, DispatchSummary>> {
    const out = new Map<string, DispatchSummary>();
    if (eventIds.length === 0) return out;
    const [events, grouped, fanouts] = await Promise.all([
      this.prisma.signalEvent.findMany({
        where: { id: { in: eventIds }, broadcast: true },
        select: { id: true, seq: true, outbox: { select: { status: true } } },
      }),
      this.prisma.pushDelivery.groupBy({
        by: ['eventId', 'status'],
        where: { eventId: { in: eventIds } },
        _count: { _all: true },
      }),
      this.prisma.fanoutMetric.groupBy({
        by: ['eventId'],
        where: { eventId: { in: eventIds } },
        _sum: { recipients: true },
      }),
    ]);
    for (const event of events) {
      const counts = (statuses: string[]) =>
        grouped
          .filter((g) => g.eventId === event.id && statuses.includes(g.status))
          .reduce((sum, g) => sum + g._count._all, 0);
      const pending = counts(['PENDING', 'SENDING', 'RETRY']);
      const failed = counts(['FAILED']);
      const accepted = counts(['ACCEPTED']);
      const invalidated = counts(['GONE']);
      const skipped = counts(['SKIPPED']);
      const outbox = event.outbox?.status;
      let stage: DispatchSummary['stage'];
      if (outbox === 'DEAD') stage = 'FAILED';
      else if (outbox === 'PENDING' || outbox === undefined) stage = 'PENDING';
      else if (outbox === 'PROCESSING' || pending > 0) stage = 'IN_PROGRESS';
      else stage = failed > 0 ? 'FAILED' : 'COMPLETED';
      out.set(event.id, {
        eventId: event.id,
        seq: Number(event.seq),
        stage,
        devices: pending + failed + accepted + invalidated + skipped,
        accepted,
        pending,
        failed,
        invalidated,
        skipped,
        liveSends: fanouts.find((f) => f.eventId === event.id)?._sum.recipients ?? 0,
      });
    }
    return out;
  }

  /** A deleted trade exists only for the Master Admin, who may open it to restore it. */
  async adminDetail(id: string, viewer: { master: boolean }): Promise<AdminTradeDetail> {
    const row = await this.prisma.trade.findFirst({
      where: { id, status: { not: 'DRAFT' }, ...(viewer.master ? {} : { deletion: { is: null } }) },
      include: {
        ...WITH_LAST,
        closures: { orderBy: { createdAt: 'asc' } },
        archive: { select: { archivedAt: true } },
        removal: { include: { removedBy: { select: { name: true } } } },
        unlisting: { include: { unlistedBy: { select: { name: true } } } },
        deletion: { include: { deletedBy: { select: { name: true } } } },
      },
    });
    if (!row) throw notFound('Trade not found');
    const events = await this.prisma.signalEvent.findMany({
      where: { tradeId: id },
      orderBy: { seq: 'asc' },
      include: { actor: { select: { name: true } } },
    });
    const [dispatch, extras, attachments] = await Promise.all([
      this.dispatchSummaries(events.filter((e) => e.broadcast).map((e) => e.id)),
      this.extras.forTrade(id),
      this.attachments.listForTrade(id),
    ]);
    const current = row.closures.filter((c) => c.supersededByEventId === null);
    const spec = row.instrumentSpec as unknown as { contractMultiplier: string | null; tickSize: string };
    return {
      ...toTradeSummary(row, extras),
      attachments,
      events: events.map((e): AdminEvent => ({
        ...toFeedEvent(e, row.status),
        actorName: e.actor?.name ?? null,
        broadcast: e.broadcast,
        dispatch: dispatch.get(e.id) ?? null,
      })),
      closures: row.closures.map(toAdminClosure),
      aggregate: current.length > 0 ? aggregateClosures(current.map(toClosureRecord), row.status === 'CLOSED') : null,
      returns: toTradeReturns(row),
      execution: row.executionEntry
        ? {
            basis: 'ADMIN_DECLARED_EXECUTION',
            entryPrice: str(row.executionEntry),
            quantity: str(row.executionQuantity),
          }
        : null,
      // A removed or deleted trade is frozen until it is restored: nothing may alert subscribers about it.
      allowedActions: row.removal || row.deletion ? [] : allowedActions(row.status, row.stopLoss === null),
      contractMultiplier: spec.contractMultiplier,
      tickSize: spec.tickSize,
      archivedAt: row.archive?.archivedAt.toISOString() ?? null,
      removal: row.removal
        ? {
            removedAt: row.removal.removedAt.toISOString(),
            removedBy: row.removal.removedBy.name,
            reason: row.removal.reason,
          }
        : null,
      publicUnlisting: row.unlisting
        ? {
            unlistedAt: row.unlisting.unlistedAt.toISOString(),
            unlistedBy: row.unlisting.unlistedBy.name,
            reason: row.unlisting.reason,
          }
        : null,
      deletion: row.deletion
        ? {
            deletedAt: row.deletion.deletedAt.toISOString(),
            deletedBy: row.deletion.deletedBy.name,
            reason: row.deletion.reason,
          }
        : null,
    };
  }
}
