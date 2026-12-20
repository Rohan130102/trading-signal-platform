import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  calculateLevels,
  canon,
  decide,
  defaultTargetPoints,
  DomainError,
  type DraftInput,
  type EventPayload,
  type InstrumentSpec,
  isUpcomingSignal,
  type NewClosure,
  publishSignalSchema,
  resolveEntryExpiry,
  type SignalFields,
  snapshot,
  startsActive,
  type TemplateContext,
  type TemplateKind,
  type TradeCommand,
  type TradeState,
  type TargetState,
  type TradeCategory,
  type PublishMode,
  validateEntryAndTargets,
  validateSignalLevels,
  entryMoneyLabel,
  moneyLabel,
  withAlertPrefix,
  aggregateClosures,
  canonicalContract,
  closedResultLine,
  computeTradeReturns,
  type DecimalString,
  type FinancialTerms,
  type TradeReturns,
  isOptionsSpec,
  hasDefaultLevels,
  specForMethod,
  supportedMethods,
  TRADING_METHOD_LABELS,
  type TradingMethod,
  type OptionContract,
  optionInstrumentLabel,
  optionSignalAlert,
  validateOptionContract,
} from '@signaldesk/domain';
import type { z } from 'zod';
import { AppError, notFound } from '../common/http.js';
import { log } from '../common/log.js';
import { isUniqueViolation, Prisma, PrismaService, type Tx, TX_OPTIONS } from '../db/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { TemplatesService } from '../templates/templates.service.js';
import { EventStore } from './event-store.js';
import { financialTermsAt, instrumentSetups, toClosureRecord, toTradeState } from './mappers.js';

type PublishInput = z.infer<typeof publishSignalSchema>;

export interface Actor {
  id: string | null;
  requestId?: string;
}

const SIGNAL_KINDS: TemplateKind[] = ['BUY_STANDARD', 'SELL_STANDARD', 'PRIORITY_SIGNAL'];
const DUPLICATE_WINDOW_MS = 24 * 3_600_000;

/** A stable UUID-shaped key for the automatic expiry of one trade at one version. */
export function expiryKey(tradeId: string, version: number): string {
  const hex = createHash('sha256').update(`entry-expiry:${tradeId}:${version}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function normalizeFields(fields: SignalFields) {
  return {
    entry: { type: fields.entryType, low: canon(fields.entryLow), high: canon(fields.entryHigh) },
    targets: fields.targets.map(canon),
    stopLoss: fields.stopLoss === undefined ? null : canon(fields.stopLoss),
  };
}

@Injectable()
export class TradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventStore,
    private readonly templates: TemplatesService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private async loadInstrument(instrumentId: string) {
    const instrument = await this.prisma.instrument.findUnique({ where: { id: instrumentId } });
    if (!instrument) throw new AppError(422, 'INSTRUMENT_NOT_FOUND', 'That instrument no longer exists.');
    if (!instrument.active) throw new AppError(422, 'INSTRUMENT_INACTIVE', `${instrument.symbol} is switched off.`);
    return instrument;
  }

  /**
   * The settings a trade of the requested method uses. The method is checked here, whatever the app did: an instrument
   * takes only the methods switched on for it. Apps from before trading methods send none: a contract means options.
   */
  private specFor(instrument: Prisma.InstrumentGetPayload<object>, fields: SignalFields) {
    const setups = instrumentSetups(instrument);
    const offered = supportedMethods(setups);
    const method: TradingMethod =
      fields.tradingMethod ??
      (fields.option || (offered.length === 1 && offered[0] === 'OPTIONS') ? 'OPTIONS' : 'REGULAR');
    const spec = specForMethod(setups, method);
    if (!spec) {
      const label = TRADING_METHOD_LABELS[method].toLowerCase();
      throw new AppError(422, 'METHOD_NOT_SUPPORTED', `${instrument.symbol} is not set up for ${label} trading.`, {
        issues: [
          { field: 'tradingMethod', code: 'NOT_SUPPORTED', message: `${instrument.symbol} has no ${label} trading.` },
        ],
      });
    }
    return { method, spec };
  }

  /** An options trade needs a contract (expiry, strike, call or put); a regular trade must not have one. */
  private async checkOptionContract(
    spec: InstrumentSpec,
    option: OptionContract | null | undefined,
  ): Promise<OptionContract | null> {
    if (!isOptionsSpec(spec)) {
      if (option) {
        throw new AppError(422, 'VALIDATION', 'A regular trade takes no option contract.', {
          issues: [{ field: 'option', code: 'NOT_APPLICABLE', message: 'Only options trades take a contract.' }],
        });
      }
      return null;
    }
    if (!option) {
      throw new AppError(422, 'VALIDATION', 'Choose the expiry, the strike, and call or put.', {
        issues: [{ field: 'option', code: 'REQUIRED', message: 'Choose the expiry, the strike, and call or put.' }],
      });
    }
    const issues = validateOptionContract(option, {
      pricePrecision: spec.strikePrecision ?? spec.pricePrecision,
      timezone: await this.settings.timezone(),
    });
    if (issues.length > 0) throw new AppError(422, 'VALIDATION', issues[0]?.message ?? 'Invalid contract', { issues });
    return canonicalContract(option);
  }

  /** Server-side recalculation of everything the composer shows, used for its authoritative preview. */
  async validateSignal(fields: SignalFields) {
    const instrument = await this.loadInstrument(fields.instrumentId);
    const { method, spec } = this.specFor(instrument, fields);
    const option = await this.checkOptionContract(spec, fields.option);
    const { entry, targets, stopLoss } = normalizeFields(fields);
    // An upcoming range trade has only its entry zone; its levels are checked when it is activated.
    const issues =
      stopLoss === null
        ? validateEntryAndTargets({ spec, direction: fields.direction, entry, targets }).filter(
            (issue) => !(issue.field === 'targets' && issue.code === 'REQUIRED'),
          )
        : validateSignalLevels({ spec, direction: fields.direction, entry, targets, stopLoss });
    if (issues.length > 0) throw new AppError(422, 'VALIDATION', issues[0]?.message ?? 'Invalid signal', { issues });
    return { spec, entry, targets, stopLoss, instrument, option, method };
  }

  private async findLikelyDuplicate(
    fields: SignalFields,
    entry: { low: string; high: string },
    option: OptionContract | null,
  ) {
    return this.prisma.trade.findFirst({
      where: {
        instrumentId: fields.instrumentId,
        direction: fields.direction,
        // Two strikes or expiries of one underlying are different contracts, never duplicates, and a regular trade
        // never duplicates an options trade on the same underlying.
        ...(option
          ? {
              optionExpiry: new Date(`${option.expiry}T00:00:00.000Z`),
              optionStrike: option.strike,
              optionRight: option.right,
            }
          : { optionRight: null }),
        entryLow: entry.low,
        entryHigh: entry.high,
        status: { in: ['PUBLISHED', 'ACTIVE', 'PARTIALLY_CLOSED'] },
        publishedAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
        // A test never blocks a real signal, and the other way round.
        publishMode: fields.publishMode,
      },
      select: { id: true, ref: true, publishedAt: true },
    });
  }

  private async replayedTradeId(key: string, tradeId?: string): Promise<string | null> {
    const existing = await this.prisma.signalEvent.findUnique({
      where: { idempotencyKey: key },
      select: { tradeId: true },
    });
    if (!existing) return null;
    if (tradeId && existing.tradeId !== tradeId) {
      throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used for another trade.');
    }
    return existing.tradeId;
  }

  async publish(input: PublishInput, actor: Actor): Promise<{ tradeId: string; replayed: boolean }> {
    const replay = await this.replayedTradeId(input.idempotencyKey);
    if (replay) return { tradeId: replay, replayed: true };

    const { spec, entry, targets, stopLoss, instrument, option, method } = await this.validateSignal(input);
    if (!input.confirmDuplicate) {
      const duplicate = await this.findLikelyDuplicate(input, entry, option);
      if (duplicate) {
        // It may be our own twin: a parallel copy of this very request that committed first.
        const twin = await this.replayedTradeId(input.idempotencyKey);
        if (twin) return { tradeId: twin, replayed: true };
        throw new AppError(
          409,
          'DUPLICATE_SIGNAL',
          `${duplicate.ref} is still live with the same instrument, direction and entry. Publish anyway?`,
          { tradeId: duplicate.id, ref: duplicate.ref },
        );
      }
    }

    if (input.basedOnTrialId) {
      const trial = await this.prisma.trade.findUnique({
        where: { id: input.basedOnTrialId },
        select: { publishMode: true },
      });
      if (trial?.publishMode !== 'TRIAL' || input.publishMode !== 'LIVE') {
        throw new AppError(422, 'VALIDATION', 'Only a trial can be published for real, and only as a new live trade.');
      }
    }

    const platform = await this.settings.platform();
    const now = new Date();
    const upcoming = isUpcomingSignal(input);
    if (upcoming && input.activateOnPublish === true) {
      throw new AppError(
        422,
        'LEVELS_REQUIRED',
        'An upcoming trade is activated later, with its final entry, target and stop-loss.',
      );
    }
    // An upcoming trade always waits for activation, whatever the platform's start mode.
    const active = !upcoming && startsActive(input.activateOnPublish, platform.signalStartMode);
    if (input.entryExpiresAt && !active && new Date(input.entryExpiresAt).getTime() <= now.getTime()) {
      throw new AppError(422, 'VALIDATION', 'The entry window must end in the future.');
    }
    const entryExpiresAt = resolveEntryExpiry(input.entryExpiresAt, platform.entryExpiryMinutesDefault, active, now);
    const defaults = hasDefaultLevels(spec) ? calculateLevels({ spec, direction: input.direction, entry }) : null;
    const usedDefaultLevels = upcoming
      ? null
      : defaults !== null &&
        defaults.stopLoss === stopLoss &&
        targets.length === defaultTargetPoints(spec).length &&
        defaults.targets.every((t, i) => t === targets[i]);

    try {
      const tradeId = await this.prisma.$transaction(async (tx) => {
        const template = upcoming
          ? await this.templates.resolve('UPCOMING_TRADE', tx)
          : await this.chooseSignalTemplate(tx, input);
        // Trials are numbered on their own, so the numbers subscribers see have no gaps.
        const trial = input.publishMode === 'TRIAL';
        const [{ next } = { next: 0n }] = trial
          ? await tx.$queryRaw<{ next: bigint }[]>`SELECT nextval('trial_trade_ref_seq') AS next`
          : await tx.$queryRaw<{ next: bigint }[]>`SELECT nextval('trade_ref_seq') AS next`;
        const ref = `${trial ? 'TT' : 'T'}-${String(next).padStart(4, '0')}`;
        const targetState: TargetState[] = targets.map((price, i) => ({
          index: i + 1,
          price,
          originalPrice: price,
          status: 'OPEN',
          hitAt: null,
        }));
        const data = {
          ref,
          status: 'PUBLISHED' as const,
          instrumentId: input.instrumentId,
          instrumentSpec: spec as unknown as Prisma.InputJsonValue,
          direction: input.direction,
          entryType: input.entryType,
          entryLow: entry.low,
          entryHigh: entry.high,
          originalStopLoss: stopLoss,
          stopLoss,
          targets: targetState as unknown as Prisma.InputJsonValue,
          priority: input.priority,
          tradeType: input.tradeType,
          category: input.category,
          publishMode: input.publishMode,
          commentary: input.commentary || null,
          templateId: template.id,
          usedDefaultLevels,
          version: 1,
          draft: Prisma.DbNull,
          entryExpiresAt,
          publishedAt: now,
          optionExpiry: option ? new Date(`${option.expiry}T00:00:00.000Z`) : null,
          optionStrike: option?.strike ?? null,
          optionRight: option?.right ?? null,
          // Copied now and never changed (database trigger), so editing the instrument later leaves this trade alone.
          financialTerms: financialTermsOrNull(financialTermsAt(instrument, now, method)),
        };
        let id: string;
        if (input.draftId) {
          const claimed = await tx.trade.updateMany({
            where: {
              id: input.draftId,
              status: 'DRAFT',
              ...(input.draftVersion !== undefined ? { version: input.draftVersion } : {}),
            },
            data,
          });
          if (claimed.count !== 1) {
            throw new AppError(
              409,
              'DRAFT_CHANGED',
              'This draft was changed or already published. Reopen it to continue.',
            );
          }
          id = input.draftId;
        } else {
          id = (await tx.trade.create({ data: { ...data, createdById: actor.id as string } })).id;
        }
        const context: TemplateContext = {
          ref,
          instrument: spec.symbol,
          direction: input.direction,
          entry: entryMoneyLabel(spec, entry),
          stop: stopLoss === null ? null : moneyLabel(spec, stopLoss),
          target1: targets[0] ? moneyLabel(spec, targets[0]) : null,
          target2: targets[1] ? moneyLabel(spec, targets[1]) : null,
          target3: targets[2] ? moneyLabel(spec, targets[2]) : null,
          targets: targets.map((t) => moneyLabel(spec, t)).join(', '),
          comment: input.commentary || null,
        };
        // An options signal names its contract and expiry in the desk's options format.
        const rendered =
          option && !upcoming
            ? optionSignalAlert({
                prefix: '',
                priority: input.priority,
                direction: input.direction,
                symbol: spec.symbol,
                option,
                labels: spec.optionLabels,
                entry: context.entry as string,
                stop: context.stop ?? null,
                targets: targets.map((t) => moneyLabel(spec, t)),
                comment: input.commentary || null,
              })
            : this.templates.render(template, {
                ...context,
                ...(option
                  ? { instrument: optionInstrumentLabel(spec.symbol, option, undefined, spec.optionLabels) }
                  : {}),
              });
        await this.events.append(tx, {
          tradeId: id,
          tradeVersion: 1,
          type: 'SIGNAL_PUBLISHED',
          broadcast: true,
          priority: input.priority,
          tone: template.tone,
          title: withAlertPrefix(rendered.title, input),
          body: rendered.body,
          templateId: template.id,
          actorId: actor.id,
          idempotencyKey: input.idempotencyKey,
          payload: {
            ref,
            symbol: spec.symbol,
            direction: input.direction,
            pricePrecision: spec.pricePrecision,
            entryType: input.entryType,
            entryLow: entry.low,
            entryHigh: entry.high,
            priority: input.priority,
            tradeType: input.tradeType,
            ...tradeMarks(input),
            ...(option ? { option: spec.optionLabels ? { ...option, labels: spec.optionLabels } : option } : {}),
            comment: input.commentary || null,
            after: {
              status: 'PUBLISHED',
              stopLoss,
              targets: targetState.map(({ index, price, status }) => ({ index, price, status })),
              closedFraction: '0',
            },
          },
        });
        if (active) await this.activateOnPublish(tx, id, input.idempotencyKey, actor);
        await this.audit.record(
          {
            actorId: actor.id,
            action: 'SIGNAL_PUBLISHED',
            targetType: 'trade',
            targetId: id,
            metadata: {
              ref,
              symbol: spec.symbol,
              direction: input.direction,
              entry,
              targets,
              stopLoss,
              usedDefaultLevels,
              upcoming,
              tradeType: input.tradeType,
              category: input.category,
              publishMode: input.publishMode,
              priority: input.priority,
              basedOnTrialId: input.basedOnTrialId ?? null,
              startedAs: active ? 'ACTIVE' : 'AWAITING_ENTRY',
              entryExpiresAt: entryExpiresAt?.toISOString() ?? null,
            },
            requestId: actor.requestId,
          },
          tx,
        );
        return id;
      }, TX_OPTIONS);
      return { tradeId, replayed: false };
    } catch (error) {
      const couldBeTwin =
        isUniqueViolation(error, 'idempotency_key') || (error instanceof AppError && error.code === 'DRAFT_CHANGED');
      if (couldBeTwin) {
        const again = await this.replayedTradeId(input.idempotencyKey);
        if (again) return { tradeId: again, replayed: true };
      }
      throw error;
    }
  }

  private async chooseSignalTemplate(tx: Tx, input: PublishInput) {
    const defaultKind: TemplateKind =
      input.priority === 'PRIORITY' ? 'PRIORITY_SIGNAL' : input.direction === 'BUY' ? 'BUY_STANDARD' : 'SELL_STANDARD';
    if (!input.templateId) return this.templates.resolve(defaultKind, tx);
    const chosen = await tx.signalTemplate.findFirst({ where: { id: input.templateId, active: true } });
    if (!chosen || !SIGNAL_KINDS.includes(chosen.kind as TemplateKind)) {
      throw new AppError(422, 'TEMPLATE_NOT_USABLE', 'That template is not available for new signals.');
    }
    const wrongSide =
      (chosen.kind === 'BUY_STANDARD' && input.direction !== 'BUY') ||
      (chosen.kind === 'SELL_STANDARD' && input.direction !== 'SELL');
    if (wrongSide) {
      throw new AppError(422, 'TEMPLATE_MISMATCH', `"${chosen.name}" is written for the opposite direction.`);
    }
    return chosen;
  }

  /**
   * The ordinary ACTIVATE action, applied inside the publish transaction: the same domain rules, its own
   * event and audit entry. The event is internal (not broadcast) because the new-signal alert already says
   * everything, so subscribers get one alert, not two. No execution record is created: active is not filled.
   */
  private async activateOnPublish(tx: Tx, tradeId: string, publishKey: string, actor: Actor): Promise<void> {
    const row = await tx.trade.findUniqueOrThrow({ where: { id: tradeId }, include: { closures: true } });
    const state = toTradeState(row);
    const command: TradeCommand = {
      action: 'ACTIVATE',
      expectedVersion: state.version,
      idempotencyKey: randomUUID(),
    };
    const decision = decide(state, command, new Date());
    let version = state.version;
    for (const [i, event] of decision.events.entries()) {
      version += 1;
      const template = event.templateKind ? await this.templates.resolve(event.templateKind, tx) : null;
      const rendered = template
        ? this.templates.render(template, event.templateContext)
        : { title: 'Activated on publication', body: '' };
      await this.events.append(tx, {
        tradeId,
        tradeVersion: version,
        type: event.type,
        broadcast: false,
        priority: row.priority,
        tone: template?.tone ?? 'NEUTRAL',
        title: withAlertPrefix(rendered.title, row),
        body: rendered.body,
        payload: { ...event.payload, ...tradeMarks(row) },
        templateId: template?.id ?? null,
        actorId: actor.id,
        idempotencyKey: `${publishKey}:activate${i === 0 ? '' : `:${i}`}`,
      });
    }
    const next = decision.next;
    await tx.trade.update({
      where: { id: tradeId },
      data: {
        status: next.status,
        version: next.version,
        activatedAt: next.activatedAt ? new Date(next.activatedAt) : new Date(),
        // Entry expiry only applies while a signal waits for entry.
        entryExpiresAt: null,
      },
    });
    await this.audit.record(
      {
        actorId: actor.id,
        action: 'TRADE_ACTIVATE',
        targetType: 'trade',
        targetId: tradeId,
        metadata: {
          ref: state.ref,
          fromStatus: state.status,
          toStatus: next.status,
          version: next.version,
          activatedOnPublish: true,
        } as unknown as Prisma.InputJsonValue,
        requestId: actor.requestId,
      },
      tx,
    );
  }

  async execute(tradeId: string, command: TradeCommand, actor: Actor): Promise<{ tradeId: string; replayed: boolean }> {
    const replay = await this.replayedTradeId(command.idempotencyKey, tradeId);
    if (replay) return { tradeId: replay, replayed: true };
    try {
      const replayed = await this.prisma.$transaction(async (tx) => {
        // Row lock: a second administrator waits here, then fails the version check instead of overwriting.
        const locked = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM trades WHERE id = ${tradeId}::uuid FOR UPDATE`;
        if (locked.length === 0) throw notFound('Trade not found');
        // Checked again under the lock: a parallel copy of this same request may have just committed.
        const twin = await tx.signalEvent.findUnique({
          where: { idempotencyKey: command.idempotencyKey },
          select: { id: true },
        });
        if (twin) return true;
        const row = await tx.trade.findUniqueOrThrow({
          where: { id: tradeId },
          include: { closures: true, removal: { select: { tradeId: true } } },
        });
        if (row.status === 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'Publish this draft first.');
        // A correction would alert subscribers about a trade they can no longer open.
        if (row.removal) {
          throw new AppError(409, 'TRADE_REMOVED', 'This trade was removed from subscriber screens. Restore it first.');
        }

        const state = toTradeState(row);
        const decision = decide(state, await this.withPlatformDefaults(command), new Date());
        // The alert that closes a trade carries its result: points, and the net return when it can be calculated.
        const result =
          decision.next.status === 'CLOSED' && state.status !== 'CLOSED'
            ? closingResult(row, decision.closures, state.direction)
            : null;
        const resultLine = result ? closedResultLine(result.points, result.returns) : null;
        const lastBroadcast = decision.events.findLastIndex((e) => e.broadcast);

        let version = state.version;
        let firstEventId: string | null = null;
        let lastEventId = '';
        for (const [i, event] of decision.events.entries()) {
          version += 1;
          const template = event.templateKind ? await this.templates.resolve(event.templateKind, tx) : null;
          const rendered = template
            ? this.templates.render(template, event.templateContext)
            : { title: 'Execution recorded (internal)', body: '' };
          const appended = await this.events.append(tx, {
            tradeId,
            tradeVersion: version,
            type: event.type,
            broadcast: event.broadcast,
            priority: event.type === 'URGENT_INSTRUCTION' ? 'PRIORITY' : row.priority,
            tone: template?.tone ?? 'NEUTRAL',
            // Every alert about a typed trade says its type first, from the type as it stands after this change.
            title: event.broadcast
              ? withAlertPrefix(rendered.title, { ...row, tradeType: decision.next.tradeType })
              : rendered.title,
            body:
              resultLine && i === lastBroadcast
                ? [rendered.body, resultLine].filter(Boolean).join('\n')
                : rendered.body,
            payload: {
              ...event.payload,
              ...tradeMarks(row),
              ...(result && i === lastBroadcast
                ? {
                    tradeResultPoints: result.points,
                    tradeNetRoiPct: result.returns.netRoiPct,
                  }
                : {}),
            },
            templateId: template?.id ?? null,
            actorId: actor.id,
            idempotencyKey: i === 0 ? command.idempotencyKey : `${command.idempotencyKey}:${i}`,
          });
          firstEventId ??= appended.id;
          lastEventId = appended.id;
          if (event.type === 'EXECUTION_RECORDED' && decision.execution) {
            await tx.tradeExecutionRecord.create({
              data: {
                tradeId,
                eventId: appended.id,
                basis: decision.execution.basis,
                entryPrice: decision.execution.entryPrice,
                quantity: decision.execution.quantity,
                recordedById: actor.id as string,
              },
            });
          }
        }
        for (const closure of decision.closures) await this.persistClosure(tx, tradeId, lastEventId, closure);

        const next = decision.next;
        await tx.trade.update({
          where: { id: tradeId },
          data: {
            status: next.status,
            version: next.version,
            entryType: next.entry.type,
            entryLow: next.entry.low,
            entryHigh: next.entry.high,
            originalStopLoss: next.originalStopLoss,
            stopLoss: next.stopLoss,
            targets: next.targets as unknown as Prisma.InputJsonValue,
            closedFraction: next.closedFraction,
            closureBasis: next.closureBasis,
            executionEntry: next.execution?.entryPrice ?? null,
            executionQuantity: next.execution?.quantity ?? null,
            activatedAt: next.activatedAt ? new Date(next.activatedAt) : null,
            closedAt: next.closedAt ? new Date(next.closedAt) : null,
            tradeType: next.tradeType ?? null,
            // A trade that is no longer waiting for its entry cannot expire.
            ...(state.status === 'PUBLISHED' && next.status !== 'PUBLISHED' ? { entryExpiresAt: null } : {}),
          },
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: `TRADE_${command.action}`,
            targetType: 'trade',
            targetId: tradeId,
            metadata: {
              ref: state.ref,
              fromStatus: state.status,
              toStatus: next.status,
              version: next.version,
              before: snapshot(state),
              after: snapshot(next),
              ...(state.tradeType !== next.tradeType
                ? { tradeTypeFrom: state.tradeType ?? null, tradeTypeTo: next.tradeType ?? null }
                : {}),
            } as unknown as Prisma.InputJsonValue,
            requestId: actor.requestId,
          },
          tx,
        );
        return false;
      }, TX_OPTIONS);
      return { tradeId, replayed };
    } catch (error) {
      if (isUniqueViolation(error, 'idempotency_key')) {
        const again = await this.replayedTradeId(command.idempotencyKey, tradeId);
        if (again) return { tradeId: again, replayed: true };
      }
      throw error;
    }
  }

  /** Fills in what the administrator left to the platform's rules. */
  private async withPlatformDefaults(command: TradeCommand): Promise<TradeCommand> {
    if (command.action === 'TRAIL_STOP' && command.wording === undefined) {
      return { ...command, wording: (await this.settings.platform()).trailingStopWording };
    }
    return command;
  }

  private async persistClosure(tx: Tx, tradeId: string, eventId: string, closure: NewClosure): Promise<void> {
    const created = await tx.tradeClosure.create({
      data: {
        tradeId,
        eventId,
        kind: closure.kind,
        fraction: closure.fraction,
        quantity: closure.quantity,
        exitPrice: closure.exitPrice,
        exitedAt: new Date(closure.exitedAt),
        reason: closure.reason,
        basis: closure.basis,
        entryPriceUsed: closure.entryPriceUsed,
        multiplierUsed: closure.multiplierUsed,
        fees: closure.fees,
        priceMove: closure.priceMove,
        points: closure.points,
        grossPnl: closure.grossPnl,
        netPnl: closure.netPnl,
        methodologyVersion: closure.methodologyVersion,
        supersedesId: closure.supersedesClosureId ?? null,
      },
    });
    if (closure.supersedesClosureId) {
      await tx.tradeClosure.update({
        where: { id: closure.supersedesClosureId },
        data: { supersededByEventId: eventId },
      });
      log('info', 'closure_superseded', { tradeId, closureId: created.id });
    }
  }

  /* ---------- Drafts ---------- */

  async createDraft(input: DraftInput, actor: Actor) {
    const row = await this.prisma.trade.create({
      data: { status: 'DRAFT', createdById: actor.id as string, draft: input as Prisma.InputJsonValue, version: 1 },
    });
    await this.audit.record({
      actorId: actor.id,
      action: 'DRAFT_CREATED',
      targetType: 'trade',
      targetId: row.id,
      requestId: actor.requestId,
    });
    return { id: row.id, version: row.version, draft: row.draft, updatedAt: row.updatedAt.toISOString() };
  }

  async updateDraft(id: string, input: DraftInput, actor: Actor) {
    const claimed = await this.prisma.trade.updateMany({
      where: { id, status: 'DRAFT' },
      data: { draft: input as Prisma.InputJsonValue, version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw notFound('Draft not found');
    const row = await this.prisma.trade.findUniqueOrThrow({ where: { id } });
    await this.audit.record({
      actorId: actor.id,
      action: 'DRAFT_UPDATED',
      targetType: 'trade',
      targetId: id,
      requestId: actor.requestId,
    });
    return { id: row.id, version: row.version, draft: row.draft, updatedAt: row.updatedAt.toISOString() };
  }

  /** Drafts were never sent to anyone, so removal is allowed. Published trades can never be deleted. */
  async deleteDraft(id: string, actor: Actor) {
    const removed = await this.prisma.trade.deleteMany({ where: { id, status: 'DRAFT' } });
    if (removed.count !== 1) throw notFound('Draft not found');
    await this.audit.record({
      actorId: actor.id,
      action: 'DRAFT_DELETED',
      targetType: 'trade',
      targetId: id,
      requestId: actor.requestId,
    });
  }

  async listDrafts() {
    const rows = await this.prisma.trade.findMany({
      where: { status: 'DRAFT' },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    return rows.map((r) => ({ id: r.id, version: r.version, draft: r.draft, updatedAt: r.updatedAt.toISOString() }));
  }

  /** Closes out signals whose entry deadline passed unfilled. Called by the worker's sweeper. */
  async expireDue(now = new Date()): Promise<number> {
    const due = await this.prisma.trade.findMany({
      where: { status: 'PUBLISHED', entryExpiresAt: { lte: now } },
      select: { id: true, version: true },
      take: 50,
    });
    let expired = 0;
    for (const trade of due) {
      try {
        await this.execute(
          trade.id,
          {
            action: 'EXPIRE',
            expectedVersion: trade.version,
            // One key per trade and version: several workers sweeping at once produce a single expiry.
            idempotencyKey: expiryKey(trade.id, trade.version),
            comment: 'Entry window ended before the signal became active.',
          },
          { id: null },
        );
        expired += 1;
      } catch (error) {
        // Another worker or an administrator got there first, which is fine.
        if (!(error instanceof DomainError)) throw error;
      }
    }
    return expired;
  }
}

/**
 * Events of a positional or a trial trade say so, so an alert or a card can be labelled without another lookup.
 * Regular live trades add nothing: their events read exactly as before.
 */
/** Prisma writes a JSON column's "no value" as DbNull. */
function financialTermsOrNull(terms: FinancialTerms | null) {
  return terms ? (terms as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
}

/**
 * Points and net return of a trade that this command closes: its current closures (minus any this command
 * supersedes) plus the new ones, with the terms the trade was published with.
 */
function closingResult(
  row: Prisma.TradeGetPayload<{ include: { closures: true } }>,
  fresh: NewClosure[],
  direction: TradeState['direction'],
): { points: DecimalString | null; returns: TradeReturns } | null {
  const superseded = new Set(fresh.map((c) => c.supersedesClosureId).filter(Boolean));
  const kept = row.closures.filter((c) => c.supersededByEventId === null && !superseded.has(c.id));
  const all = [
    ...kept.map((c) => ({ record: toClosureRecord(c), entryPrice: c.entryPriceUsed?.toFixed() ?? null })),
    ...fresh.map((c) => ({
      record: {
        fraction: c.fraction,
        exitPrice: c.exitPrice,
        basis: c.basis,
        priceMove: c.priceMove,
        points: c.points,
        grossPnl: c.grossPnl,
        netPnl: c.netPnl,
        fees: c.fees,
      },
      entryPrice: c.entryPriceUsed,
    })),
  ];
  if (all.length === 0) return null;
  const aggregate = aggregateClosures(
    all.map((c) => c.record),
    true,
  );
  const returns = computeTradeReturns({
    terms: (row.financialTerms as unknown as FinancialTerms | null) ?? null,
    direction,
    fullyClosed: true,
    closures: all.map((c) => ({
      fraction: c.record.fraction,
      exitPrice: c.record.exitPrice,
      entryPrice: c.entryPrice,
    })),
  });
  return { points: aggregate.weightedPoints, returns };
}

function tradeMarks(trade: { category: TradeCategory; publishMode: PublishMode }): Partial<EventPayload> {
  return {
    ...(trade.category === 'POSITIONAL' ? { tradeCategory: trade.category } : {}),
    ...(trade.publishMode === 'TRIAL' ? { trial: true as const } : {}),
  };
}
