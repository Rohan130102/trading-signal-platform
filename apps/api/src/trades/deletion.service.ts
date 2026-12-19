import { Injectable } from '@nestjs/common';
import { aggregateClosures, TERMINAL_STATUSES, type TradeStatus } from '@signaldesk/domain';
import { AppError } from '../common/http.js';
import { Prisma, PrismaService, TX_OPTIONS } from '../db/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { notifyRefresh } from '../db/listener.service.js';
import { toClosureRecord } from './mappers.js';

interface Actor {
  id: string;
  requestId: string;
}

/**
 * The Master Admin deleting finished trades. A deleted trade disappears for everyone: subscribers (it is also taken
 * off their screens), other administrators (lists, the trade page, the dashboard), the About Us page, and every
 * figure. Nothing is erased: the trade, its events and its exits stay exactly as recorded, the audit log keeps who
 * deleted it, why and its outcome, and the Master Admin can restore it. Live trades cannot be deleted: they must be
 * closed or cancelled first, with an alert, so no subscriber is left holding a trade that vanished.
 */
@Injectable()
export class TradeDeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async delete(tradeIds: string[], expectedCount: number, reason: string, actor: Actor) {
    const ids = [...new Set(tradeIds)];
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; ref: string | null; status: TradeStatus; removed: boolean; deleted: boolean }[]
      >`
        SELECT t.id, t.ref, t.status, (r.trade_id IS NOT NULL) AS removed, (d.trade_id IS NOT NULL) AS deleted
        FROM trades t
        LEFT JOIN trade_removals r ON r.trade_id = t.id
        LEFT JOIN trade_deletions d ON d.trade_id = t.id
        WHERE t.id = ANY(${ids}::uuid[]) AND t.status <> 'DRAFT' FOR UPDATE OF t`;
      const eligible = rows.filter((r) => TERMINAL_STATUSES.includes(r.status) && !r.deleted);
      if (eligible.length !== ids.length || eligible.length !== expectedCount) {
        const live = rows.filter((r) => !TERMINAL_STATUSES.includes(r.status)).length;
        throw new AppError(
          409,
          'SELECTION_CHANGED',
          live > 0
            ? `${live} of the selected trades are still live. Close or cancel them first, so subscribers are told.`
            : `${eligible.length} of the ${ids.length} selected can be deleted. Only finished trades that are not already deleted qualify.`,
          { eligible: eligible.map((r) => r.id) },
        );
      }
      // The outcome goes into the audit entry, so a deleted losing trade stays visible to anyone reviewing the log.
      const closures = await tx.tradeClosure.findMany({
        where: { tradeId: { in: ids }, supersededByEventId: null },
      });
      const summary = eligible.map((r) => {
        const own = closures.filter((c) => c.tradeId === r.id);
        const aggregate = own.length > 0 ? aggregateClosures(own.map(toClosureRecord), r.status === 'CLOSED') : null;
        return {
          id: r.id,
          ref: r.ref,
          status: r.status,
          outcome: aggregate?.outcome ?? null,
          weightedPoints: aggregate?.weightedPoints ?? null,
        };
      });
      // Every deleted trade is also off subscriber screens, so every subscriber query that already leaves removed
      // trades out leaves it out too. Restoring takes off only the removals made here.
      const onScreens = eligible.filter((r) => !r.removed);
      if (onScreens.length > 0) {
        await tx.tradeRemoval.createMany({
          data: onScreens.map((r) => ({ tradeId: r.id, removedById: actor.id, reason })),
        });
      }
      await tx.tradeDeletion.createMany({
        data: eligible.map((r) => ({ tradeId: r.id, deletedById: actor.id, reason, removedFromScreens: !r.removed })),
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADES_DELETED',
          targetType: 'trade',
          metadata: { count: ids.length, reason, trades: summary } as unknown as Prisma.InputJsonValue,
          requestId: actor.requestId,
        },
        tx,
      );
      // Open apps and admin screens drop the trades straight away instead of at their next refresh.
      await notifyRefresh(tx, 'TRADES_DELETED');
      return { deleted: ids.length };
    }, TX_OPTIONS);
  }

  async restore(tradeIds: string[], actor: Actor) {
    const ids = [...new Set(tradeIds)];
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.tradeDeletion.findMany({
        where: { tradeId: { in: ids } },
        select: { tradeId: true, removedFromScreens: true, trade: { select: { ref: true } } },
      });
      if (rows.length === 0) return { restored: 0 };
      await tx.tradeDeletion.deleteMany({ where: { tradeId: { in: rows.map((r) => r.tradeId) } } });
      const backOnScreens = rows.filter((r) => r.removedFromScreens).map((r) => r.tradeId);
      if (backOnScreens.length > 0) await tx.tradeRemoval.deleteMany({ where: { tradeId: { in: backOnScreens } } });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADES_RESTORED_FROM_DELETION',
          targetType: 'trade',
          metadata: {
            count: rows.length,
            trades: rows.map((r) => ({ id: r.tradeId, ref: r.trade.ref })),
            backOnScreens: backOnScreens.length,
          },
          requestId: actor.requestId,
        },
        tx,
      );
      await notifyRefresh(tx, 'TRADES_RESTORED');
      return { restored: rows.length };
    }, TX_OPTIONS);
  }
}
