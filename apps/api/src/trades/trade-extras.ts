import { Injectable } from '@nestjs/common';
import type { LatestInstruction } from '@signaldesk/domain';
import { Prisma, PrismaService } from '../db/prisma.service.js';

/** What a card shows beyond the trade row itself, read for a whole page of trades at once. */
export interface TradeExtras {
  latestInstruction: LatestInstruction | null;
  stopUpdatedAt: string | null;
  attachmentCount: number;
}

export const NO_EXTRAS: TradeExtras = { latestInstruction: null, stopUpdatedAt: null, attachmentCount: 0 };

@Injectable()
export class TradeExtrasService {
  constructor(private readonly prisma: PrismaService) {}

  /** Three indexed queries for any number of trades, so a list never loads trade by trade. */
  async forTrades(ids: readonly string[]): Promise<Map<string, TradeExtras>> {
    const out = new Map<string, TradeExtras>();
    if (ids.length === 0) return out;
    const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
    const [instructions, stops, attachments] = await Promise.all([
      this.prisma.$queryRaw<{ trade_id: string; message: string | null; created_at: Date; type: string }[]>`
        SELECT DISTINCT ON (trade_id) trade_id, payload->>'message' AS message, created_at, type::text AS type
        FROM signal_events
        WHERE trade_id IN (${list}) AND broadcast
          AND type::text IN ('TRAIL_INSTRUCTION', 'URGENT_INSTRUCTION')
        ORDER BY trade_id, seq DESC`,
      this.prisma.$queryRaw<{ trade_id: string; created_at: Date }[]>`
        SELECT DISTINCT ON (trade_id) trade_id, created_at
        FROM signal_events
        WHERE trade_id IN (${list}) AND broadcast
          AND (type::text = 'STOP_MOVED' OR (type::text = 'CORRECTION' AND payload ? 'correctedStop'))
        ORDER BY trade_id, seq DESC`,
      this.prisma.tradeAttachment.groupBy({
        by: ['tradeId'],
        where: { tradeId: { in: [...ids] }, removedAt: null },
        _count: { _all: true },
      }),
    ]);
    const get = (id: string) => {
      let extras = out.get(id);
      if (!extras) {
        extras = { ...NO_EXTRAS };
        out.set(id, extras);
      }
      return extras;
    };
    for (const row of instructions) {
      if (!row.message) continue;
      get(row.trade_id).latestInstruction = {
        message: row.message,
        at: row.created_at.toISOString(),
        urgent: row.type === 'URGENT_INSTRUCTION',
      };
    }
    for (const row of stops) get(row.trade_id).stopUpdatedAt = row.created_at.toISOString();
    for (const row of attachments) get(row.tradeId).attachmentCount = row._count._all;
    return out;
  }

  async forTrade(id: string): Promise<TradeExtras> {
    return (await this.forTrades([id])).get(id) ?? NO_EXTRAS;
  }
}
