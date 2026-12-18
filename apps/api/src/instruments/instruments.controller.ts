import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  type FinancialConfig,
  type InstrumentInput,
  instrumentSchema,
  type InstrumentSpec,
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
import { instrumentFinancials, instrumentToSpec } from '../trades/mappers.js';

function assertValid(input: InstrumentInput): void {
  const spec: InstrumentSpec = {
    ...input,
    defaultTarget2Points: input.defaultTarget2Points,
    defaultTarget3Points: input.defaultTarget3Points,
    contractMultiplier: input.contractMultiplier,
  };
  const issues = validateInstrumentSpec(spec);
  if (issues.length > 0) throw new AppError(422, 'VALIDATION', issues[0]?.message ?? 'Invalid instrument', { issues });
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
  'maxLossPct',
] as const satisfies readonly (keyof FinancialConfig)[];

/**
 * The financial settings after this request: what was sent, and the stored value for anything not sent (admin apps
 * from before these settings existed send none, and must not clear them). Checked on the server whatever the app did.
 */
function financialsAfter(input: InstrumentInput, before: FinancialConfig | null): FinancialConfig {
  const config = {} as Record<keyof FinancialConfig, string | null>;
  for (const field of FINANCIAL_FIELDS) {
    const sent = input[field];
    config[field] = sent === undefined ? (before?.[field] ?? null) : sent === null || sent === '' ? null : sent;
  }
  const result = config as unknown as FinancialConfig;
  const issues = validateFinancialConfig(result, input.assetClass);
  if (issues.length > 0) {
    throw new AppError(422, 'VALIDATION', issues[0]?.message ?? 'Invalid financial settings', { issues });
  }
  return result;
}

function sameFinancials(a: FinancialConfig, b: FinancialConfig): boolean {
  const norm = (v: string | null) => (v === null ? null : Number.isNaN(Number(v)) ? v : String(Number(v)));
  return FINANCIAL_FIELDS.every((f) => norm(a[f] as string | null) === norm(b[f] as string | null));
}

const PUBLISHED_TRADES = { _count: { select: { trades: { where: { status: { not: 'DRAFT' as const } } } } } };

function present(row: Prisma.InstrumentGetPayload<object> & { _count?: { trades: number } }) {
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
  };
}

@Controller()
export class InstrumentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('instruments/symbols')
  @RequireSignalAccess()
  @Summary('Instruments for the filters: every current one, and archived ones that still have trades')
  async symbols() {
    const rows = await this.prisma.instrument.findMany({
      where: { OR: [{ archivedAt: null }, { trades: { some: { status: { not: 'DRAFT' } } } }] },
      orderBy: [{ sortOrder: 'asc' }, { symbol: 'asc' }],
      select: { symbol: true, displayName: true, assetClass: true, exchange: true, archivedAt: true },
    });
    return {
      symbols: rows.map((r) => ({
        symbol: r.symbol,
        displayName: r.displayName,
        assetClass: r.assetClass,
        exchange: r.exchange,
        archived: r.archivedAt !== null,
      })),
    };
  }

  @Get('admin/instruments')
  @AdminOnly()
  @Summary('List instruments with full configuration')
  async list() {
    const rows = await this.prisma.instrument.findMany({
      orderBy: [{ sortOrder: 'asc' }, { symbol: 'asc' }],
      include: PUBLISHED_TRADES,
    });
    return { instruments: rows.map(present) };
  }

  @Post('admin/instruments')
  @AdminOnly()
  @Summary('Add an instrument without code changes')
  async create(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(instrumentSchema) body: InstrumentInput,
  ) {
    assertValid(body);
    const financials = financialsAfter(body, null);
    const configured = Object.values(financials).some((v) => v !== null);
    try {
      const row = await this.prisma.instrument.create({
        data: { ...body, ...financials, financialConfigVersion: configured ? 1 : 0 },
        include: PUBLISHED_TRADES,
      });
      await this.audit.record({
        actorId: auth.user.id,
        action: 'INSTRUMENT_CREATED',
        targetType: 'instrument',
        targetId: row.id,
        metadata: { symbol: row.symbol, ...(configured ? { financials } : {}) } as unknown as Prisma.InputJsonValue,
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
    @ZBody(instrumentSchema) body: InstrumentInput,
  ) {
    assertValid(body);
    const before = await this.prisma.instrument.findUnique({ where: { id } });
    if (!before) throw notFound('Instrument not found');
    if (before.archivedAt && body.active) {
      throw new AppError(409, 'INSTRUMENT_ARCHIVED', 'Restore this instrument before switching it on.');
    }
    const previous = instrumentFinancials(before) as FinancialConfig;
    const financials = financialsAfter(body, previous);
    const changed = !sameFinancials(previous, financials);
    try {
      const row = await this.prisma.instrument.update({
        where: { id },
        // Trades already published keep the copy they were published with; only new trades use the new settings.
        data: { ...body, ...financials, ...(changed ? { financialConfigVersion: { increment: 1 } } : {}) },
        include: PUBLISHED_TRADES,
      });
      await this.audit.record({
        actorId: auth.user.id,
        action: 'INSTRUMENT_UPDATED',
        targetType: 'instrument',
        targetId: id,
        metadata: { before: present(before), after: present(row) },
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
            after: financials,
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
