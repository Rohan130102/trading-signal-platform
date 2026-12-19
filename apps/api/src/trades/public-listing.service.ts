import { Injectable } from '@nestjs/common';
import { aggregateClosures, type TradeStatus } from '@signaldesk/domain';
import { AuditService } from '../audit/audit.service.js';
import { AppError, notFound } from '../common/http.js';
import { PrismaService, TX_OPTIONS } from '../db/prisma.service.js';
import { toClosureRecord } from './mappers.js';

interface Actor {
  id: string;
  requestId: string;
}

/**
 * The Master Admin taking a trade off the public About Us page, or putting it back. Every published live trade is
 * listed there by itself when it finishes, and the page counts exactly what it lists: a trade taken off is neither
 * listed nor counted in any figure. Subscribers still see the trade. The audit log keeps who did it, why, and the
 * trade's outcome at the time. A trade can be taken off before it finishes; it then never appears there.
 */
@Injectable()
export class PublicListingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async unlist(tradeId: string, reason: string, actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<
        {
          id: string;
          ref: string | null;
          status: TradeStatus;
          publish_mode: string;
          unlisted: boolean;
          deleted: boolean;
        }[]
      >`
        SELECT t.id, t.ref, t.status, t.publish_mode::text AS publish_mode, (u.trade_id IS NOT NULL) AS unlisted,
          (d.trade_id IS NOT NULL) AS deleted
        FROM trades t
        LEFT JOIN trade_public_unlistings u ON u.trade_id = t.id
        LEFT JOIN trade_deletions d ON d.trade_id = t.id
        WHERE t.id = ${tradeId}::uuid FOR UPDATE OF t`;
      if (!row || row.status === 'DRAFT' || row.deleted) throw notFound('Trade not found');
      if (row.publish_mode !== 'LIVE') {
        throw new AppError(409, 'NOT_ON_PUBLIC_RECORD', 'Trial trades are never on the About Us page.');
      }
      if (row.unlisted) {
        throw new AppError(409, 'ALREADY_UNLISTED', 'This trade is already off the About Us list.');
      }
      // The outcome goes into the audit entry, so an unlisted losing trade is plain to anyone reviewing it.
      const closures = await tx.tradeClosure.findMany({ where: { tradeId, supersededByEventId: null } });
      const aggregate =
        closures.length > 0 ? aggregateClosures(closures.map(toClosureRecord), row.status === 'CLOSED') : null;
      await tx.tradePublicUnlisting.create({ data: { tradeId, unlistedById: actor.id, reason } });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADE_UNLISTED_FROM_PUBLIC_RECORD',
          targetType: 'trade',
          targetId: tradeId,
          metadata: {
            ref: row.ref,
            status: row.status,
            outcome: aggregate?.outcome ?? null,
            weightedPoints: aggregate?.weightedPoints ?? null,
            reason,
          },
          requestId: actor.requestId,
        },
        tx,
      );
      return { unlisted: true };
    }, TX_OPTIONS);
  }

  async relist(tradeId: string, actor: Actor) {
    return this.prisma.$transaction(async (tx) => {
      if ((await tx.tradeDeletion.count({ where: { tradeId } })) > 0) throw notFound('Trade not found');
      const removed = await tx.tradePublicUnlisting.deleteMany({ where: { tradeId } });
      if (removed.count === 0) throw new AppError(409, 'NOT_UNLISTED', 'This trade is already on the About Us list.');
      const trade = await tx.trade.findUnique({ where: { id: tradeId }, select: { ref: true } });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADE_RELISTED_ON_PUBLIC_RECORD',
          targetType: 'trade',
          targetId: tradeId,
          metadata: { ref: trade?.ref ?? null },
          requestId: actor.requestId,
        },
        tx,
      );
      return { unlisted: false };
    }, TX_OPTIONS);
  }
}
