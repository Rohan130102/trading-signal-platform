import { Injectable } from '@nestjs/common';
import {
  aggregateClosures,
  endOfLocalDateExclusive,
  type FinishedTrade,
  localDateToInstant,
  type PerformanceReport,
  type PublicTradeRecord,
  type ReportTrade,
  summarizePerformance,
  type TradeAggregate,
  type TradeCategory,
  type TradeType,
} from '@signaldesk/domain';
import { env } from '../config/env.js';
import { Prisma, PrismaService } from '../db/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { toClosureRecord, toTradeSummary } from '../trades/mappers.js';

const MAX_TRADES = 5000;
const FINISHED = new Set(['CLOSED', 'CANCELLED', 'EXPIRED']);

export interface PerformanceFilter {
  from?: string;
  to?: string;
  symbol?: string;
  /** Only trades of this type. Trades from before types existed count only when no type is chosen. */
  tradeType?: TradeType;
  /** Regular and positional trades are separate records: one category at a time, never combined. */
  category: TradeCategory;
}

/**
 * Performance, from the trades themselves. The administrators' dashboard, the subscriber history and the public
 * results all read the same trades and closures, and the figures come from one calculation (`summarizePerformance`).
 * A closed trade appears here the moment it closes, whatever its outcome: there is no approval step for any trade.
 * Trial trades are never counted, anywhere. Regular and positional trades are measured separately.
 * On the public page an administrator may leave a trade off the list of signals; it is still in every figure.
 */
@Injectable()
export class PerformanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  private async load(filter: PerformanceFilter) {
    const tz = await this.settings.timezone();
    const where: Prisma.TradeWhereInput = {
      status: { not: 'DRAFT' },
      publishMode: 'LIVE',
      category: filter.category,
      ...(filter.symbol ? { instrument: { symbol: filter.symbol } } : {}),
      ...(filter.tradeType ? { tradeType: filter.tradeType } : {}),
      ...(filter.from || filter.to
        ? {
            publishedAt: {
              ...(filter.from ? { gte: localDateToInstant(filter.from, tz) } : {}),
              ...(filter.to ? { lt: endOfLocalDateExclusive(filter.to, tz) } : {}),
            },
          }
        : {}),
    };
    // Removed trades are loaded like any other: every figure counts them, so hiding a trade never improves results.
    const rows = await this.prisma.trade.findMany({
      where,
      include: {
        closures: { orderBy: { createdAt: 'asc' } },
        removal: { select: { tradeId: true } },
        unlisting: { select: { tradeId: true } },
        _count: { select: { events: { where: { type: 'CORRECTION' } } } },
      },
      orderBy: { publishedAt: 'asc' },
      take: MAX_TRADES + 1,
    });
    return {
      truncated: rows.length > MAX_TRADES,
      rows: rows.slice(0, MAX_TRADES).map((row) => {
        const current = row.closures.filter((c) => c.supersededByEventId === null);
        const aggregate: TradeAggregate | null =
          current.length > 0 ? aggregateClosures(current.map(toClosureRecord), row.status === 'CLOSED') : null;
        const lastExit = current.reduce<Date | null>(
          (at, c) => (at === null || c.exitedAt > at ? c.exitedAt : at),
          null,
        );
        const finishedAt = (row.closedAt ?? lastExit)?.toISOString() ?? null;
        const symbol = (row.instrumentSpec as unknown as { symbol: string }).symbol;
        return { row, aggregate, finishedAt, symbol };
      }),
    };
  }

  private static reportTrades(rows: Awaited<ReturnType<PerformanceService['load']>>['rows']): ReportTrade[] {
    return rows.map(({ row, aggregate, finishedAt, symbol }) => ({
      status: row.status,
      aggregate,
      symbol,
      ref: row.ref ?? '',
      finishedAt,
    }));
  }

  async report(filter: PerformanceFilter): Promise<PerformanceReport> {
    const { rows, truncated } = await this.load(filter);
    const summary = summarizePerformance(PerformanceService.reportTrades(rows), filter.symbol || undefined);
    const trades: FinishedTrade[] = rows
      .filter(({ row }) => FINISHED.has(row.status))
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .slice(0, 500)
      .map(({ row, aggregate, finishedAt }) => ({
        ...toTradeSummary(row),
        exit: aggregate?.averageExit ?? null,
        points: aggregate?.outcome === 'UNRESOLVED' ? null : (aggregate?.weightedPoints ?? null),
        outcome: aggregate && aggregate.outcome !== 'UNRESOLVED' ? aggregate.outcome : null,
        finishedAt,
        corrected: row._count.events > 0,
      }));
    return { ...summary, trades, truncated };
  }

  /** A deployment flag and a current, unrevoked approval are both required. */
  async publicGate(now = new Date()) {
    const approval = await this.prisma.publicPerformanceApproval.findFirst({
      where: { revokedAt: null, effectiveFrom: { lte: now }, expiresAt: { gt: now } },
      orderBy: { expiresAt: 'desc' },
    });
    return {
      flagEnabled: env.PUBLIC_PERFORMANCE_ENABLED,
      approval,
      enabled: env.PUBLIC_PERFORMANCE_ENABLED && approval !== null,
    };
  }

  /**
   * The same report, without prices or money: counts, results and points only. Trades an administrator took off
   * the list are left out of `records` and nowhere else: the figures are calculated from every trade, and
   * `unlisted` says how many finished trades are counted but not listed.
   */
  async publicResults(filter: PerformanceFilter) {
    const { rows } = await this.load(filter);
    const summary = summarizePerformance(PerformanceService.reportTrades(rows), filter.symbol || undefined);
    const first = rows[0]?.row.publishedAt ?? null;
    const last = rows[rows.length - 1]?.row.publishedAt ?? null;
    const finished = rows.filter(({ row }) => FINISHED.has(row.status));
    const unlistedRefs = new Set(rows.filter(({ row }) => row.unlisting !== null).map(({ row }) => row.ref ?? ''));
    const records: PublicTradeRecord[] = finished
      .filter(({ row }) => row.unlisting === null)
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .slice(0, 1000)
      .map(({ row, aggregate, finishedAt, symbol }) => ({
        ref: row.ref,
        symbol,
        direction: row.direction,
        tradeType: row.tradeType ?? null,
        category: row.category,
        status: row.status,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        finishedAt,
        weightedPoints: aggregate?.outcome === 'UNRESOLVED' ? null : (aggregate?.weightedPoints ?? null),
        outcome: aggregate && aggregate.outcome !== 'UNRESOLVED' ? aggregate.outcome : null,
        corrected: row._count.events > 0,
      }));
    return {
      ...summary,
      // The running total keeps every step, so it still adds up; an unlisted trade's step just carries no name.
      running: summary.running?.map((p) => (unlistedRefs.has(p.ref) ? { ...p, ref: '' } : p)) ?? null,
      measurementPeriod: { from: first?.toISOString() ?? null, to: last?.toISOString() ?? null },
      records,
      unlisted: finished.length - finished.filter(({ row }) => row.unlisting === null).length,
    };
  }
}
