import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  type FinancialConfig,
  financialConfigForMethod,
  fromLegacyType,
  type InstrumentInput,
  instrumentBodySchema,
  type InstrumentSetups,
  type InstrumentSpec,
  isLegacyOptionType,
  type OptionsSetup,
  specForMethod,
  symbolKey,
  todayInZone,
  validateFinancialConfig,
  validateInstrumentSpec,
} from '@signaldesk/domain';
import {
  AdminOnly,
  AppError,
  Auth,
  type AuthContext,
  notFound,
  RequestId,
  RequireSignalAccess,
  Summary,
  ZBody,
} from '../common/http.js';
import { isUniqueViolation, Prisma, PrismaService } from '../db/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { instrumentFinancials, instrumentOptions, instrumentSetups, instrumentToSpec } from '../trades/mappers.js';

type InstrumentRow = Prisma.InstrumentGetPayload<object>;

function invalid(issues: { message: string; field?: string }[], fallback: string): never {
  throw new AppError(422, 'VALIDATION', issues[0]?.message ?? fallback, { issues });
}

const FINANCIAL_FIELDS = [
  'roiModel',
  'leverage',
  'brokerageModel',
  'brokerageRoundTripPct',
  'brokerageEntryPct',
  'brokerageExitPct',
  'brokerageFixed',
  'lotSize',
  'referenceMargin',
] as const satisfies readonly (keyof FinancialConfig)[];

/**
 * The regular financial settings after this request: what was sent, and the stored value for anything not sent
 * (admin apps from before these settings existed send none, and must not clear them).
 */
function regularFinancialsAfter(input: InstrumentInput, before: FinancialConfig | null): FinancialConfig {
  const config = {} as Record<keyof FinancialConfig, string | null>;
  for (const field of FINANCIAL_FIELDS) {
    const sent = input[field];
    config[field] = sent === undefined ? (before?.[field] ?? null) : sent === null || sent === '' ? null : sent;
  }
  return config as unknown as FinancialConfig;
}

/**
 * An admin app from before trading methods creating index or stock options: what it sent as the instrument's prices
 * and charges was the options setup.
 */
function legacyOptionsSetup(input: InstrumentInput): OptionsSetup {
  return {
    exchange: null,
    labels: 'CE_PE',
    pricePrecision: input.pricePrecision,
    tickSize: input.tickSize,
    pointSize: input.pointSize,
    defaultTargetPoints: input.defaultTargetPoints,
    defaultStopPoints: input.defaultStopPoints,
    defaultTarget2Points: input.defaultTarget2Points,
    defaultTarget3Points: input.defaultTarget3Points,
    lotSize: input.lotSize ?? input.contractMultiplier ?? null,
    brokerageModel: input.brokerageModel ?? null,
    brokerageRoundTripPct: input.brokerageRoundTripPct ?? null,
    brokerageEntryPct: input.brokerageEntryPct ?? null,
    brokerageExitPct: input.brokerageExitPct ?? null,
    brokerageFixed: input.brokerageFixed ?? null,
    referenceMargin: input.referenceMargin ?? null,
  };
}

/**
 * Everything an instrument will be after this request, checked on the server whatever the app did: its type, which
 * trading methods are on (at least one while active), the regular setup (with levels while regular is on), and the
 * options setup with its own charges, which never fall back to the regular ones.
 */
function resolveInstrument(input: InstrumentInput, before: InstrumentRow | null) {
  const legacy = isLegacyOptionType(input.assetClass) && input.options === undefined;
  const assetClass = fromLegacyType(input.assetClass).assetClass;
  const previousRegular = before ? instrumentFinancials(before) : null;
  // The charges an older app sends with an option type are the options charges: the regular ones stay as they were.
  const regularFinancials: FinancialConfig = legacy
    ? (previousRegular ?? regularFinancialsAfter({} as InstrumentInput, null))
    : regularFinancialsAfter(input, previousRegular);
  const options: OptionsSetup | null = legacy
    ? legacyOptionsSetup(input)
    : input.options !== undefined
      ? input.options
      : before
        ? instrumentOptions(before)
        : null;
  const regularEnabled = legacy
    ? (before?.regularEnabled ?? false)
    : (input.regularEnabled ?? before?.regularEnabled ?? true);
  const optionsEnabled = legacy ? true : (input.optionsEnabled ?? before?.optionsEnabled ?? false);

  if (input.active && !regularEnabled && !optionsEnabled) {
    invalid([{ message: 'Switch on regular or options trading, or switch the instrument off.' }], 'No trading method');
  }
  if (optionsEnabled && !options) {
    invalid([{ message: 'Set up options: the premium decimals and tick size.' }], 'Options not set up');
  }
  const setups: InstrumentSetups = {
    symbol: input.symbol,
    displayName: input.displayName,
    assetClass,
    quoteCurrency: input.quoteCurrency,
    pricePrecision: input.pricePrecision,
    tickSize: input.tickSize,
    pointSize: input.pointSize,
    defaultTargetPoints: input.defaultTargetPoints,
    defaultStopPoints: input.defaultStopPoints,
    defaultTarget2Points: input.defaultTarget2Points,
    defaultTarget3Points: input.defaultTarget3Points,
    contractMultiplier: input.contractMultiplier,
    unitLabel: input.unitLabel,
    exchange: input.exchange,
    ...regularFinancials,
    regularEnabled: true,
    optionsEnabled: options !== null,
    options,
  };
  const regularSpec = specForMethod(setups, 'REGULAR') as InstrumentSpec;
  if (regularEnabled && (regularSpec.defaultTargetPoints === null || regularSpec.defaultStopPoints === null)) {
    invalid(
      [
        {
          field: 'defaultTargetPoints',
          message: 'Enter the default stop-loss and Target 1 distance for regular trades.',
        },
      ],
      'Regular levels missing',
    );
  }
  const specIssues = validateInstrumentSpec(regularSpec);
  if (specIssues.length > 0) invalid(specIssues, 'Invalid instrument');
  const regularIssues = validateFinancialConfig(regularFinancials, 'REGULAR');
  if (regularIssues.length > 0) invalid(regularIssues, 'Invalid financial settings');
  const optionsFinancials = options ? financialConfigForMethod(setups, 'OPTIONS') : null;
  if (options) {
    const optionSpec = specForMethod(setups, 'OPTIONS') as InstrumentSpec;
    const optionIssues = validateInstrumentSpec(optionSpec).map((i) => ({
      ...i,
      field: `options.${i.field}`,
      message: `Options: ${i.message.charAt(0).toLowerCase()}${i.message.slice(1)}`,
    }));
    if (optionIssues.length > 0) invalid(optionIssues, 'Invalid options settings');
    const chargeIssues = validateFinancialConfig(optionsFinancials as FinancialConfig, 'OPTIONS').map((i) => ({
      ...i,
      field: `options.${i.field}`,
      message: `Options: ${i.message.charAt(0).toLowerCase()}${i.message.slice(1)}`,
    }));
    if (chargeIssues.length > 0) invalid(chargeIssues, 'Invalid options charges');
  }

  const data = {
    symbol: input.symbol,
    displayName: input.displayName,
    assetClass,
    quoteCurrency: input.quoteCurrency,
    pricePrecision: input.pricePrecision,
    tickSize: input.tickSize,
    pointSize: input.pointSize,
    defaultTargetPoints: input.defaultTargetPoints,
    defaultStopPoints: input.defaultStopPoints,
    defaultTarget2Points: input.defaultTarget2Points,
    defaultTarget3Points: input.defaultTarget3Points,
    contractMultiplier: input.contractMultiplier,
    unitLabel: input.unitLabel,
    active: input.active,
    sortOrder: input.sortOrder,
    exchange: input.exchange,
    ...regularFinancials,
    regularEnabled,
    optionsEnabled,
    optionExchange: options?.exchange ?? null,
    optionLabels: options?.labels ?? null,
    optionPricePrecision: options?.pricePrecision ?? null,
    optionTickSize: options?.tickSize ?? null,
    optionPointSize: options?.pointSize ?? null,
    optionDefaultTargetPoints: options?.defaultTargetPoints ?? null,
    optionDefaultTarget2Points: options?.defaultTarget2Points ?? null,
    optionDefaultTarget3Points: options?.defaultTarget3Points ?? null,
    optionDefaultStopPoints: options?.defaultStopPoints ?? null,
    optionLotSize: options?.lotSize ?? null,
    optionBrokerageModel: options?.brokerageModel ?? null,
    optionBrokerageRoundTripPct: options?.brokerageRoundTripPct ?? null,
    optionBrokerageEntryPct: options?.brokerageEntryPct ?? null,
    optionBrokerageExitPct: options?.brokerageExitPct ?? null,
    optionBrokerageFixed: options?.brokerageFixed ?? null,
    optionReferenceMargin: options?.referenceMargin ?? null,
  };
  return { data, regularFinancials, optionsFinancials };
}

function sameFinancials(a: FinancialConfig | null, b: FinancialConfig | null): boolean {
  if (a === null || b === null) return a === b;
  const norm = (v: string | null) => (v === null ? null : Number.isNaN(Number(v)) ? v : String(Number(v)));
  return FINANCIAL_FIELDS.every((f) => norm(a[f] as string | null) === norm(b[f] as string | null));
}

function optionsFinancialsOf(row: InstrumentRow): FinancialConfig | null {
  const setups = instrumentSetups(row);
  return setups.options ? financialConfigForMethod(setups, 'OPTIONS') : null;
}

const PUBLISHED_TRADES = { _count: { select: { trades: { where: { status: { not: 'DRAFT' as const } } } } } };

function present(row: InstrumentRow & { _count?: { trades: number } }, optionExpiries: string[] = []) {
  return {
    id: row.id,
    active: row.active,
    sortOrder: row.sortOrder,
    exchange: row.exchange,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    tradeCount: row._count?.trades ?? 0,
    ...instrumentToSpec(row),
    ...instrumentFinancials(row),
    financialConfigVersion: row.financialConfigVersion,
    regularEnabled: row.regularEnabled,
    optionsEnabled: row.optionsEnabled,
    options: instrumentOptions(row),
    optionExpiries,
  };
}

@Controller()
export class InstrumentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  /** Another instrument with the same symbol, ignoring case and spacing (the database index enforces the same). */
  private async assertSymbolFree(symbol: string, exceptId?: string) {
    const rows = await this.prisma.$queryRaw<{ id: string; symbol: string }[]>`
      SELECT id::text AS id, symbol FROM instruments
      WHERE upper(regexp_replace(btrim(symbol), '\s+', ' ', 'g')) = ${symbolKey(symbol)}`;
    const other = rows.find((r) => r.id !== exceptId);
    if (other)
      throw new AppError(409, 'SYMBOL_EXISTS', `${other.symbol} already exists. Edit it instead of adding it again.`);
  }

  /**
   * Expiries already used on each instrument's options trades that have not passed: offered as quick picks in the
   * composer. Only dates the desk entered itself; nothing is looked up or made up.
   */
  private async upcomingExpiries(): Promise<Map<string, string[]>> {
    const today = todayInZone(await this.settings.timezone());
    const rows = await this.prisma.trade.findMany({
      where: {
        optionExpiry: { gte: new Date(`${today}T00:00:00.000Z`) },
        status: { not: 'DRAFT' },
        deletion: { is: null },
      },
      select: { instrumentId: true, optionExpiry: true },
      distinct: ['instrumentId', 'optionExpiry'],
      orderBy: { optionExpiry: 'asc' },
      take: 500,
    });
    const byInstrument = new Map<string, string[]>();
    for (const r of rows) {
      if (!r.instrumentId || !r.optionExpiry) continue;
      const list = byInstrument.get(r.instrumentId) ?? [];
      if (list.length < 8) list.push(r.optionExpiry.toISOString().slice(0, 10));
      byInstrument.set(r.instrumentId, list);
    }
    return byInstrument;
  }

  @Get('instruments/symbols')
  @RequireSignalAccess()
  @Summary('Instruments for the filters: every current one, and archived ones that still have trades')
  async symbols() {
    const rows = await this.prisma.instrument.findMany({
      where: { OR: [{ archivedAt: null }, { trades: { some: { status: { not: 'DRAFT' } } } }] },
      orderBy: [{ sortOrder: 'asc' }, { symbol: 'asc' }],
      select: {
        symbol: true,
        displayName: true,
        assetClass: true,
        exchange: true,
        archivedAt: true,
        regularEnabled: true,
        optionsEnabled: true,
      },
    });
    return {
      symbols: rows.map((r) => ({
        symbol: r.symbol,
        displayName: r.displayName,
        assetClass: r.assetClass,
        exchange: r.exchange,
        archived: r.archivedAt !== null,
        regularEnabled: r.regularEnabled,
        optionsEnabled: r.optionsEnabled,
      })),
    };
  }

  @Get('admin/instruments')
  @AdminOnly()
  @Summary('List instruments with full configuration')
  async list() {
    const [rows, expiries] = await Promise.all([
      this.prisma.instrument.findMany({
        orderBy: [{ sortOrder: 'asc' }, { symbol: 'asc' }],
        include: PUBLISHED_TRADES,
      }),
      this.upcomingExpiries(),
    ]);
    return { instruments: rows.map((row) => present(row, expiries.get(row.id) ?? [])) };
  }

  @Post('admin/instruments')
  @AdminOnly()
  @Summary('Add an instrument without code changes')
  async create(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(instrumentBodySchema) body: InstrumentInput,
  ) {
    const { data, regularFinancials, optionsFinancials } = resolveInstrument(body, null);
    await this.assertSymbolFree(data.symbol);
    const configured =
      Object.values(regularFinancials).some((v) => v !== null) ||
      (optionsFinancials !== null &&
        Object.entries(optionsFinancials).some(([k, v]) => k !== 'roiModel' && v !== null));
    try {
      const row = await this.prisma.instrument.create({
        data: { ...data, financialConfigVersion: configured ? 1 : 0 },
        include: PUBLISHED_TRADES,
      });
      await this.audit.record({
        actorId: auth.user.id,
        action: 'INSTRUMENT_CREATED',
        targetType: 'instrument',
        targetId: row.id,
        metadata: {
          symbol: row.symbol,
          regularEnabled: row.regularEnabled,
          optionsEnabled: row.optionsEnabled,
          ...(configured ? { financials: regularFinancials, optionsFinancials } : {}),
        } as unknown as Prisma.InputJsonValue,
        requestId,
      });
      return present(row);
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AppError(409, 'SYMBOL_EXISTS', 'An instrument with that symbol already exists.');
      throw error;
    }
  }

  @Put('admin/instruments/:id')
  @AdminOnly()
  @Summary('Edit an instrument. Trades already published keep the configuration they were published with.')
  async update(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(instrumentBodySchema) body: InstrumentInput,
  ) {
    const before = await this.prisma.instrument.findUnique({ where: { id } });
    if (!before) throw notFound('Instrument not found');
    if (before.archivedAt && body.active) {
      throw new AppError(409, 'INSTRUMENT_ARCHIVED', 'Restore this instrument before switching it on.');
    }
    const { data, regularFinancials, optionsFinancials } = resolveInstrument(body, before);
    await this.assertSymbolFree(data.symbol, id);
    const previous = instrumentFinancials(before);
    const previousOptions = optionsFinancialsOf(before);
    const changed = !sameFinancials(previous, regularFinancials) || !sameFinancials(previousOptions, optionsFinancials);
    try {
      const row = await this.prisma.instrument.update({
        where: { id },
        // Trades already published keep the copy they were published with; only new trades use the new settings.
        // Switching a method off only stops new trades of it: trades already published keep everything.
        data: { ...data, ...(changed ? { financialConfigVersion: { increment: 1 } } : {}) },
        include: PUBLISHED_TRADES,
      });
      await this.audit.record({
        actorId: auth.user.id,
        action: 'INSTRUMENT_UPDATED',
        targetType: 'instrument',
        targetId: id,
        metadata: { before: present(before), after: present(row) } as unknown as Prisma.InputJsonValue,
        requestId,
      });
      if (changed) {
        await this.audit.record({
          actorId: auth.user.id,
          action: 'INSTRUMENT_FINANCIALS_UPDATED',
          targetType: 'instrument',
          targetId: id,
          metadata: {
            symbol: row.symbol,
            before: previous,
            after: regularFinancials,
            optionsBefore: previousOptions,
            optionsAfter: optionsFinancials,
            version: row.financialConfigVersion,
          } as unknown as Prisma.InputJsonValue,
          requestId,
        });
      }
      return present(row);
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AppError(409, 'SYMBOL_EXISTS', 'An instrument with that symbol already exists.');
      throw error;
    }
  }

  /**
   * Retires an instrument: it disappears from the composer and from filters once it has no trades. Trades
   * already published keep the configuration they were published with, so nothing in history changes.
   */
  @Post('admin/instruments/:id/archive')
  @AdminOnly()
  @HttpCode(200)
  @Summary('Archive an instrument. Its trades and their history are untouched.')
  async archive(@Auth() auth: AuthContext, @RequestId() requestId: string, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.setArchived(id, true);
    await this.audit.record({
      actorId: auth.user.id,
      action: 'INSTRUMENT_ARCHIVED',
      targetType: 'instrument',
      targetId: id,
      metadata: { symbol: row.symbol },
      requestId,
    });
    return row;
  }

  @Post('admin/instruments/:id/restore')
  @AdminOnly()
  @HttpCode(200)
  @Summary('Bring an archived instrument back. It stays switched off until you switch it on.')
  async restore(@Auth() auth: AuthContext, @RequestId() requestId: string, @Param('id', ParseUUIDPipe) id: string) {
    const row = await this.setArchived(id, false);
    await this.audit.record({
      actorId: auth.user.id,
      action: 'INSTRUMENT_RESTORED',
      targetType: 'instrument',
      targetId: id,
      metadata: { symbol: row.symbol },
      requestId,
    });
    return row;
  }

  private async setArchived(id: string, archived: boolean) {
    const existing = await this.prisma.instrument.findUnique({ where: { id } });
    if (!existing) throw notFound('Instrument not found');
    const row = await this.prisma.instrument.update({
      where: { id },
      data: archived ? { archivedAt: existing.archivedAt ?? new Date(), active: false } : { archivedAt: null },
      include: PUBLISHED_TRADES,
    });
    return present(row);
  }
}
