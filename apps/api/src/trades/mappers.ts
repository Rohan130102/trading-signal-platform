import {
  aggregateClosures,
  type AdminClosure,
  type CalculationBasis,
  type ClosureRecord,
  type ClosureState,
  computeTradeReturns,
  eventCategory,
  ROI_CALCULATION_VERSION,
  type FinancialConfig,
  financialConfigForMethod,
  type FinancialTerms,
  type InstrumentSetups,
  type OptionLabels,
  type OptionsSetup,
  type TradeOption,
  type TradingMethod,
  type EventPayload,
  type EventType,
  type FeedEvent,
  type InstrumentSpec,
  type PublicOutcome,
  type TargetState,
  type TemplateTone,
  type TradeReturns,
  type TradeState,
  type TradeSummary,
} from '@signaldesk/domain';
import { Prisma, str } from '../db/prisma.service.js';
import { NO_EXTRAS, type TradeExtras } from './trade-extras.js';

type EventRow = Prisma.SignalEventGetPayload<object>;
type ClosureRow = Prisma.TradeClosureGetPayload<object>;
type TradeRow = Prisma.TradeGetPayload<object>;

export function toFeedEvent(row: EventRow, tradeStatus: FeedEvent['tradeStatus']): FeedEvent {
  const type = row.type as EventType;
  return {
    seq: Number(row.seq),
    id: row.id,
    tradeId: row.tradeId,
    tradeVersion: row.tradeVersion,
    type,
    category: eventCategory(type),
    tone: row.tone as TemplateTone,
    priority: row.priority,
    title: row.title,
    body: row.body,
    payload: row.payload as EventPayload,
    tradeStatus,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toClosureState(row: ClosureRow): ClosureState {
  return {
    id: row.id,
    kind: row.kind,
    fraction: str(row.fraction),
    quantity: str(row.quantity),
    exitPrice: str(row.exitPrice),
    exitedAt: row.exitedAt.toISOString(),
    reason: row.reason,
    basis: row.basis,
    entryPriceUsed: str(row.entryPriceUsed),
    multiplierUsed: str(row.multiplierUsed),
    fees: str(row.fees),
    priceMove: str(row.priceMove),
    points: str(row.points),
    grossPnl: str(row.grossPnl),
    netPnl: str(row.netPnl),
    methodologyVersion: row.methodologyVersion,
  };
}

export function toAdminClosure(row: ClosureRow): AdminClosure {
  return {
    ...toClosureState(row),
    superseded: row.supersededByEventId !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toClosureRecord(row: ClosureRow): ClosureRecord {
  return {
    fraction: str(row.fraction),
    exitPrice: str(row.exitPrice),
    basis: row.basis as CalculationBasis,
    priceMove: str(row.priceMove),
    points: str(row.points),
    grossPnl: str(row.grossPnl),
    netPnl: str(row.netPnl),
    fees: str(row.fees),
  };
}

/** Requires a published trade. The database CHECK guarantees these columns are present. */
export function toTradeState(row: TradeRow & { closures: ClosureRow[] }): TradeState {
  return {
    ref: row.ref as string,
    status: row.status,
    version: row.version,
    spec: row.instrumentSpec as unknown as InstrumentSpec,
    direction: row.direction as TradeState['direction'],
    entry: {
      type: row.entryType as TradeState['entry']['type'],
      low: str(row.entryLow) as string,
      high: str(row.entryHigh) as string,
    },
    originalStopLoss: str(row.originalStopLoss) as string,
    stopLoss: str(row.stopLoss) as string,
    targets: row.targets as unknown as TargetState[],
    closedFraction: str(row.closedFraction),
    closureBasis: row.closureBasis,
    execution: row.executionEntry
      ? {
          basis: 'ADMIN_DECLARED_EXECUTION',
          entryPrice: str(row.executionEntry),
          quantity: str(row.executionQuantity),
        }
      : null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    tradeType: row.tradeType ?? null,
    closures: row.closures.filter((c) => c.supersededByEventId === null).map(toClosureState),
    option: toOptionContract(row),
  };
}

export type TradeWithLast = TradeRow & {
  events?: EventRow[];
  _count?: { events: number };
};

/** Pass the extras read for the page (see TradeExtrasService); without them the card shows none. */
export function toTradeSummary(row: TradeWithLast, extras: TradeExtras = NO_EXTRAS): TradeSummary {
  const spec = row.instrumentSpec as unknown as InstrumentSpec;
  const last = row.events?.[0];
  return {
    id: row.id,
    ref: row.ref as string,
    symbol: spec.symbol,
    displayName: spec.displayName,
    pricePrecision: spec.pricePrecision,
    quoteCurrency: spec.quoteCurrency,
    unitLabel: spec.unitLabel,
    pointSize: spec.pointSize,
    direction: row.direction as TradeSummary['direction'],
    entryType: row.entryType as TradeSummary['entryType'],
    entryLow: str(row.entryLow) as string,
    entryHigh: str(row.entryHigh) as string,
    stopLoss: str(row.stopLoss) as string,
    originalStopLoss: str(row.originalStopLoss) as string,
    targets: row.targets as unknown as TargetState[],
    status: row.status,
    priority: row.priority,
    closedFraction: str(row.closedFraction),
    version: row.version,
    publishedAt: (row.publishedAt as Date).toISOString(),
    activatedAt: row.activatedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    entryExpiresAt: row.entryExpiresAt?.toISOString() ?? null,
    commentary: row.commentary,
    lastEventAt: last?.createdAt.toISOString() ?? null,
    lastEventTitle: last?.title ?? null,
    updatesCount: Math.max(0, (row._count?.events ?? 1) - 1),
    tradeType: row.tradeType ?? null,
    category: row.category,
    publishMode: row.publishMode,
    stopUpdatedAt: extras.stopUpdatedAt,
    latestInstruction: extras.latestInstruction,
    attachmentCount: extras.attachmentCount,
    assetClass: spec.assetClass,
    exchange: spec.exchange ?? null,
    tradingMethod: row.optionRight ? 'OPTIONS' : 'REGULAR',
    option: toOptionContract(row),
  };
}

/**
 * The option contract of an options trade, or null, with the call/put naming it was published with. The database
 * keeps all three parts together or none.
 */
export function toOptionContract(
  row: Pick<TradeRow, 'optionExpiry' | 'optionStrike' | 'optionRight' | 'instrumentSpec'>,
): TradeOption | null {
  if (!row.optionExpiry || row.optionStrike === null || !row.optionRight) return null;
  const labels = (row.instrumentSpec as unknown as InstrumentSpec | null)?.optionLabels;
  return {
    expiry: row.optionExpiry.toISOString().slice(0, 10),
    strike: str(row.optionStrike) as string,
    right: row.optionRight,
    ...(labels ? { labels } : {}),
  };
}

type ReturnsRow = Pick<TradeRow, 'status' | 'direction' | 'financialTerms'> & { closures: ClosureRow[] };

/**
 * The percentage return of a closed trade, from its own recorded terms and its current (not superseded) closures.
 * Null for a trade that has not closed: cancelled trades were never executed and have no return.
 */
export function toTradeReturns(row: ReturnsRow): TradeReturns | null {
  if (row.status !== 'CLOSED' || !row.direction) return null;
  const current = row.closures.filter((c) => c.supersededByEventId === null);
  if (current.length === 0) return null;
  return computeTradeReturns({
    terms: (row.financialTerms as unknown as FinancialTerms | null) ?? null,
    direction: row.direction,
    fullyClosed: true,
    closures: current.map((c) => ({
      fraction: str(c.fraction) as string,
      exitPrice: str(c.exitPrice) as string,
      entryPrice: str(c.entryPriceUsed),
    })),
  });
}

/** A subscriber's view of an outcome: movement, basis and percentage return. Position size and money stay internal. */
export function toPublicOutcome(row: ReturnsRow): PublicOutcome | null {
  const current = row.closures.filter((c) => c.supersededByEventId === null);
  if (current.length === 0) return null;
  const aggregate = aggregateClosures(current.map(toClosureRecord), row.status === 'CLOSED');
  return {
    basis: aggregate.basis,
    closedFraction: aggregate.closedFraction,
    averageExit: aggregate.averageExit,
    weightedPoints: aggregate.weightedPoints,
    outcome: aggregate.outcome,
    reason: current.find((c) => c.kind === 'FINAL')?.reason ?? null,
    returns: toTradeReturns(row),
  };
}

type InstrumentDbRow = Prisma.InstrumentGetPayload<object>;

/** The instrument's identity and regular price settings, as stored. */
export function instrumentToSpec(row: InstrumentDbRow): InstrumentSpec {
  return {
    symbol: row.symbol,
    displayName: row.displayName,
    assetClass: row.assetClass,
    quoteCurrency: row.quoteCurrency,
    pricePrecision: row.pricePrecision,
    tickSize: str(row.tickSize) as string,
    pointSize: str(row.pointSize) as string,
    defaultTargetPoints: str(row.defaultTargetPoints),
    defaultStopPoints: str(row.defaultStopPoints),
    defaultTarget2Points: str(row.defaultTarget2Points),
    defaultTarget3Points: str(row.defaultTarget3Points),
    contractMultiplier: str(row.contractMultiplier),
    unitLabel: row.unitLabel,
    exchange: row.exchange,
  };
}

/** The options setup as stored, or null if options were never set up on this instrument. */
export function instrumentOptions(row: InstrumentDbRow): OptionsSetup | null {
  if (row.optionPricePrecision === null || row.optionTickSize === null || row.optionLabels === null) return null;
  return {
    exchange: row.optionExchange,
    labels: row.optionLabels as OptionLabels,
    pricePrecision: row.optionPricePrecision,
    tickSize: str(row.optionTickSize) as string,
    pointSize: (str(row.optionPointSize) ?? '1') as string,
    defaultTargetPoints: str(row.optionDefaultTargetPoints),
    defaultStopPoints: str(row.optionDefaultStopPoints),
    defaultTarget2Points: str(row.optionDefaultTarget2Points),
    defaultTarget3Points: str(row.optionDefaultTarget3Points),
    lotSize: str(row.optionLotSize),
    brokerageModel: row.optionBrokerageModel,
    brokerageRoundTripPct: str(row.optionBrokerageRoundTripPct),
    brokerageEntryPct: str(row.optionBrokerageEntryPct),
    brokerageExitPct: str(row.optionBrokerageExitPct),
    brokerageFixed: str(row.optionBrokerageFixed),
    referenceMargin: str(row.optionReferenceMargin),
  };
}

/** Everything about an instrument a trade can be built from: identity, regular setup and options setup. */
export function instrumentSetups(row: InstrumentDbRow): InstrumentSetups {
  return {
    ...instrumentToSpec(row),
    ...instrumentFinancials(row),
    regularEnabled: row.regularEnabled,
    optionsEnabled: row.optionsEnabled,
    options: instrumentOptions(row),
  };
}

/** The instrument's regular financial settings as configured now. Trades keep a copy taken when they were published. */
export function instrumentFinancials(row: InstrumentDbRow): FinancialConfig {
  return {
    roiModel: row.roiModel,
    leverage: str(row.leverage),
    brokerageModel: row.brokerageModel,
    brokerageRoundTripPct: str(row.brokerageRoundTripPct),
    brokerageEntryPct: str(row.brokerageEntryPct),
    brokerageExitPct: str(row.brokerageExitPct),
    brokerageFixed: str(row.brokerageFixed),
    lotSize: str(row.lotSize),
    referenceMargin: str(row.referenceMargin),
  };
}

/**
 * The financial terms a new trade keeps: a copy of the settings of its trading method as they are at publication, so a
 * later change never alters its return. A regular trade copies the regular settings; an options trade copies the
 * options settings only (measured on the premium, or a sale on its margin), never the regular leverage or brokerage.
 * Null when a regular trade's instrument has no settings: the trade then shows no return, never zero.
 */
export function financialTermsAt(
  row: InstrumentDbRow,
  now: Date,
  method: TradingMethod = 'REGULAR',
): FinancialTerms | null {
  const config = financialConfigForMethod(instrumentSetups(row), method);
  if (Object.values(config).every((v) => v === null)) return null;
  return {
    ...config,
    source: 'PUBLICATION',
    symbol: row.symbol,
    instrumentType: row.assetClass,
    currency: row.quoteCurrency,
    configVersion: row.financialConfigVersion,
    calculationVersion: ROI_CALCULATION_VERSION,
    recordedAt: now.toISOString(),
  };
}
