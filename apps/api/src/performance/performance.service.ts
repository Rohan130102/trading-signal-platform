import { Injectable } from '@nestjs/common';
import {
  aggregateClosures,
  averageReturnBy,
  type Direction,
  endOfLocalDateExclusive,
  type FinishedTrade,
  localDateToInstant,
  monthlyReturns,
  weeklyReturns,
  type PerformanceReport,
  type PublicTradeRecord,
  type ReportTrade,
  resultsBy,
  resultsTimeline,
  runningTotals,
  type ReturnsTrade,
  summarizePerformance,
  summarizeReturns,
  TRADE_TYPES,
  TRADING_METHODS,
  type TradeAggregate,
  type TradeCategory,
  type TradeType,
  type TradingMethod,
} from '@signaldesk/domain';
import { env } from '../config/env.js';
import { Prisma, PrismaService } from '../db/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { toClosureRecord, toOptionContract, toTradeReturns, toTradeSummary } from '../trades/mappers.js';

const MAX_TRADES = 5000;
const FINISHED = new Set(['CLOSED', 'CANCELLED', 'EXPIRED']);

export interface PerformanceFilter {
  from?: string;
  to?: string;
  symbol?: string;
  /** Only trades of this type. Trades from before types existed count only when no type is chosen. */
  tradeType?: TradeType;
  /** Only buy or only sell signals. */
  direction?: Direction;
  /** Regular and positional trades are separate records: one category at a time, never combined. */
  category: TradeCategory;
  /** Instruments of one type, as they were when each trade was published. */
  instrumentType?: string;
  /** Regular or options trades only. */
  method?: TradingMethod;
}

/**
 * Performance, from the trades themselves. The administrators' dashboard, the subscriber history and the public
 * results all read the same trades and closures, and the figures come from one calculation (`summarizePerformance`).
 * A closed trade appears here the moment it closes, whatever its outcome: there is no approval step for any trade.
 * Trial trades are never counted, anywhere. Regular and positional trades are measured separately.
 * Only the Master Admin can take a trade off the record: by removing it from subscriber screens, taking it off the
 * About Us page, or deleting it. Such a trade is then in no figure and no list here, internal or public, so the
 * About Us page always counts exactly the signals it lists. Each of those steps is in the audit log with the
 * trade's outcome.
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
      // Off the record: taken off subscriber screens, off the About Us page, or deleted.
      removal: { is: null },
      unlisting: { is: null },
      deletion: { is: null },
      ...(filter.symbol ? { instrument: { symbol: filter.symbol } } : {}),
      ...(filter.tradeType ? { tradeType: filter.tradeType } : {}),
      ...(filter.direction ? { direction: filter.direction } : {}),
      ...(filter.instrumentType ? { instrumentSpec: { path: ['assetClass'], equals: filter.instrumentType } } : {}),
      ...(filter.method ? { optionRight: filter.method === 'OPTIONS' ? { not: null } : null } : {}),
      ...(filter.from || filter.to
        ? {
            publishedAt: {
              ...(filter.from ? { gte: localDateToInstant(filter.from, tz) } : {}),
              ...(filter.to ? { lt: endOfLocalDateExclusive(filter.to, tz) } : {}),
            },
          }
        : {}),
    };
    const rows = await this.prisma.trade.findMany({
      where,
      include: {
        closures: { orderBy: { createdAt: 'asc' } },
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
        const spec = row.instrumentSpec as unknown as {
          symbol: string;
          assetClass: string;
          pricePrecision: number;
          quoteCurrency: string;
        };
        // The same return the trade's own page shows: one calculation, from the trade's recorded terms.
        const returns = toTradeReturns(row);
        return { row, aggregate, finishedAt, symbol: spec.symbol, spec, returns };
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
      direction: row.direction,
      tradeType: row.tradeType ?? null,
    }));
  }

  private static returnsTrades(rows: Awaited<ReturnType<PerformanceService['load']>>['rows']): ReturnsTrade[] {
    return rows
      .filter(({ row }) => row.status === 'CLOSED')
      .map(({ row, finishedAt, symbol, returns }) => ({ ref: row.ref, symbol, finishedAt, returns }));
  }

  async report(filter: PerformanceFilter): Promise<PerformanceReport> {
    const { rows, truncated } = await this.load(filter);
    const summary = summarizePerformance(PerformanceService.reportTrades(rows), filter.symbol || undefined);
    const trades: FinishedTrade[] = rows
      .filter(({ row }) => FINISHED.has(row.status))
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .slice(0, 500)
      .map(({ row, aggregate, finishedAt, returns }) => ({
        ...toTradeSummary(row),
        exit: aggregate?.averageExit ?? null,
        points: aggregate?.outcome === 'UNRESOLVED' ? null : (aggregate?.weightedPoints ?? null),
        outcome: aggregate && aggregate.outcome !== 'UNRESOLVED' ? aggregate.outcome : null,
        finishedAt,
        corrected: row._count.events > 0,
        returns,
      }));
    return { ...summary, trades, truncated, returns: summarizeReturns(PerformanceService.returnsTrades(rows)) };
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
   * The same report, without money or position sizes: counts, results, points, the recorded entry and exit of each
   * closed trade, and percentage returns per trade. `records` lists every finished trade the figures count.
   */
  async publicResults(filter: PerformanceFilter) {
    const { rows } = await this.load(filter);
    const tz = await this.settings.timezone();
    const trades = PerformanceService.reportTrades(rows);
    const summary = summarizePerformance(trades, filter.symbol || undefined);
    const first = rows[0]?.row.publishedAt ?? null;
    const last = rows[rows.length - 1]?.row.publishedAt ?? null;
    const finished = rows.filter(({ row }) => FINISHED.has(row.status));
    const records: PublicTradeRecord[] = finished
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
      .slice(0, 1000)
      .map(({ row, aggregate, finishedAt, symbol, spec, returns }) => {
        // Prices of a closed trade only: a cancelled or expired signal was never entered, so it has none.
        const closed = row.status === 'CLOSED' && aggregate !== null && aggregate.outcome !== 'UNRESOLVED';
        return {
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
          assetClass: spec.assetClass,
          option: toOptionContract(row),
          activatedAt: row.activatedAt?.toISOString() ?? null,
          entryPrice: closed ? (returns?.entryPrice ?? null) : null,
          exitPrice: closed ? aggregate.averageExit : null,
          pricePrecision: spec.pricePrecision,
          quoteCurrency: spec.quoteCurrency,
          returns: closed ? returns : null,
        };
      });
    const returnsTrades = PerformanceService.returnsTrades(rows);
    return {
      ...summary,
      measurementPeriod: { from: first?.toISOString() ?? null, to: last?.toISOString() ?? null },
      records,
      timeline: resultsTimeline(trades, tz),
      byDirection: resultsBy(trades, (t) => t.direction ?? null, ['BUY', 'SELL']),
      byTradeType: resultsBy(trades, (t) => t.tradeType ?? null, [...TRADE_TYPES, null]),
      runningByInstrument: runningTotals(trades),
      // Net returns per trade: averages, and totals that add them up as if each trade had the same margin. Never
      // compounded.
      returns: summarizeReturns(returnsTrades),
      returnsByInstrument: averageReturnBy(returnsTrades, (t) => t.symbol),
      monthlyReturns: monthlyReturns(returnsTrades, tz),
      weeklyReturns: weeklyReturns(returnsTrades, tz),
      instrumentTypes: [...new Set(rows.map(({ spec }) => spec.assetClass))].sort(),
      methods: TRADING_METHODS.filter((m) => rows.some(({ row }) => (row.optionRight !== null) === (m === 'OPTIONS'))),
    };
  }
}
