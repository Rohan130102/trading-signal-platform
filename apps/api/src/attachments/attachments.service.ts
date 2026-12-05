import { Injectable } from '@nestjs/common';
import {
  ATTACHMENT_MIME_TYPES,
  attachmentCaptionSchema,
  type AttachmentLimits,
  type TradeAttachmentView,
} from '@signaldesk/domain';
import { AuditService } from '../audit/audit.service.js';
import { AppError, notFound } from '../common/http.js';
import { log } from '../common/log.js';
import { env } from '../config/env.js';
import { notifyRefresh } from '../db/listener.service.js';
import { Prisma, PrismaService, type Tx } from '../db/prisma.service.js';
import { AudienceService } from '../feed/audience.service.js';
import { processImage } from './image.js';

export interface Actor {
  id: string;
  requestId: string;
}

type AttachmentRow = Prisma.TradeAttachmentGetPayload<{ omit: { image: true; thumb: true } }>;

/** The refresh reason open apps use to reload one trade rather than everything. */
export const attachmentsRefreshReason = (tradeId: string) => `TRADE_ATTACHMENTS:${tradeId}`;

function toView(row: AttachmentRow): TradeAttachmentView {
  const base = `/trades/${row.tradeId}/attachments/${row.id}`;
  return {
    id: row.id,
    caption: row.caption,
    width: row.width,
    height: row.height,
    thumbWidth: row.thumbWidth,
    thumbHeight: row.thumbHeight,
    bytes: row.bytes,
    createdAt: row.createdAt.toISOString(),
    url: base,
    thumbUrl: `${base}?size=thumb`,
  };
}

/**
 * Screenshots on trades. A trade is published on its own; screenshots are added afterwards, one request
 * each, so a slow upload never holds back an alert. Each upload carries an id chosen by the app, which
 * makes a retry after a lost connection safe: the same id never creates a second screenshot.
 */
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly audience: AudienceService,
  ) {}

  limits(): AttachmentLimits {
    return {
      maxCount: env.ATTACHMENT_MAX_COUNT,
      maxBytes: env.ATTACHMENT_MAX_MB * 1024 * 1024,
      mimeTypes: ATTACHMENT_MIME_TYPES,
    };
  }

  async listForTrade(tradeId: string): Promise<TradeAttachmentView[]> {
    const rows = await this.prisma.tradeAttachment.findMany({
      where: { tradeId, removedAt: null },
      orderBy: { createdAt: 'asc' },
      omit: { image: true, thumb: true },
    });
    return rows.map(toView);
  }

  async upload(
    tradeId: string,
    attachmentId: string,
    body: Buffer,
    rawCaption: string | null,
    actor: Actor,
  ): Promise<{ attachment: TradeAttachmentView; replayed: boolean }> {
    const existing = await this.prisma.tradeAttachment.findUnique({
      where: { id: attachmentId },
      omit: { image: true, thumb: true },
    });
    if (existing) {
      if (existing.tradeId !== tradeId) {
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This upload id was already used for another trade.');
      }
      return { attachment: toView(existing), replayed: true };
    }
    const caption = this.caption(rawCaption);
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      select: { status: true, ref: true, removal: { select: { tradeId: true } } },
    });
    if (!trade || trade.status === 'DRAFT') throw notFound('Trade not found');
    if (trade.removal) {
      throw new AppError(409, 'TRADE_REMOVED', 'This trade was removed from subscriber screens. Restore it first.');
    }

    // The slow part happens before any lock is taken.
    const image = await processImage(body);

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // One upload at a time per trade, so two at once cannot pass the limit together.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`attachments:${tradeId}`}))`;
        const count = await tx.tradeAttachment.count({ where: { tradeId, removedAt: null } });
        if (count >= env.ATTACHMENT_MAX_COUNT) {
          throw new AppError(
            409,
            'TOO_MANY_ATTACHMENTS',
            `A trade can have up to ${env.ATTACHMENT_MAX_COUNT} screenshots. Remove one to add another.`,
          );
        }
        const created = await tx.tradeAttachment.create({
          data: {
            id: attachmentId,
            tradeId,
            caption,
            mimeType: image.mimeType,
            width: image.width,
            height: image.height,
            bytes: image.image.length,
            sha256: image.sha256,
            image: new Uint8Array(image.image),
            thumb: new Uint8Array(image.thumb),
            thumbWidth: image.thumbWidth,
            thumbHeight: image.thumbHeight,
            originalBytes: image.originalBytes,
            originalType: image.originalType,
            uploadedById: actor.id,
          },
          omit: { image: true, thumb: true },
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: 'TRADE_ATTACHMENT_ADDED',
            targetType: 'trade',
            targetId: tradeId,
            metadata: {
              ref: trade.ref,
              attachmentId,
              bytes: image.image.length,
              originalBytes: image.originalBytes,
              originalType: image.originalType,
              width: image.width,
              height: image.height,
              sha256: image.sha256,
              captioned: caption !== null,
            },
            requestId: actor.requestId,
          },
          tx,
        );
        await this.refreshScreens(tx, tradeId);
        return created;
      });
      log('info', 'attachment_added', { tradeId, attachmentId, bytes: row.bytes });
      return { attachment: toView(row), replayed: false };
    } catch (error) {
      // A parallel copy of the same upload committed first: answer with it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const twin = await this.prisma.tradeAttachment.findUnique({
          where: { id: attachmentId },
          omit: { image: true, thumb: true },
        });
        if (twin && twin.tradeId === tradeId) return { attachment: toView(twin), replayed: true };
      }
      throw error;
    }
  }

  async updateCaption(
    tradeId: string,
    attachmentId: string,
    rawCaption: string | null,
    actor: Actor,
  ): Promise<TradeAttachmentView> {
    const caption = this.caption(rawCaption);
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.tradeAttachment.findFirst({
        where: { id: attachmentId, tradeId, removedAt: null },
        omit: { image: true, thumb: true },
      });
      if (!current) throw notFound('Screenshot not found');
      if (current.caption === caption) return toView(current);
      const row = await tx.tradeAttachment.update({
        where: { id: attachmentId },
        data: { caption },
        omit: { image: true, thumb: true },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADE_ATTACHMENT_CAPTIONED',
          targetType: 'trade',
          targetId: tradeId,
          metadata: { attachmentId, from: current.caption, to: caption },
          requestId: actor.requestId,
        },
        tx,
      );
      await this.refreshScreens(tx, tradeId);
      return toView(row);
    });
  }

  /**
   * Takes a screenshot off the trade. The image itself is deleted (nothing is left orphaned in storage);
   * the record that it existed, who added it and who removed it stays, for the audit trail.
   */
  async remove(tradeId: string, attachmentId: string, actor: Actor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.tradeAttachment.findFirst({
        where: { id: attachmentId, tradeId },
        omit: { image: true, thumb: true },
      });
      if (!current) throw notFound('Screenshot not found');
      if (current.removedAt) return;
      await tx.tradeAttachment.update({
        where: { id: attachmentId },
        data: { removedAt: new Date(), removedById: actor.id, image: null, thumb: null },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'TRADE_ATTACHMENT_REMOVED',
          targetType: 'trade',
          targetId: tradeId,
          metadata: { attachmentId, sha256: current.sha256 },
          requestId: actor.requestId,
        },
        tx,
      );
      await this.refreshScreens(tx, tradeId);
    });
  }

  /**
   * The image bytes, for someone allowed to see the trade: administrators always; members only for a trade
   * of their membership that is still on subscriber screens (the same rule as the trade itself).
   */
  async read(
    tradeId: string,
    attachmentId: string,
    size: 'full' | 'thumb',
    viewer: { id: string; role: string },
  ): Promise<{ data: Buffer; mimeType: string }> {
    if (viewer.role !== 'ADMIN') {
      const periods = await this.audience.periods(viewer.id);
      const visible = await this.prisma.trade.count({
        where: { id: tradeId, status: { not: 'DRAFT' }, AND: [this.audience.tradeWhere(periods)] },
      });
      if (visible === 0) throw notFound('Screenshot not found');
    }
    const row = await this.prisma.tradeAttachment.findFirst({
      where: { id: attachmentId, tradeId, removedAt: null },
      select: { thumb: size === 'thumb', image: size !== 'thumb', mimeType: true },
    });
    const bytes = row ? (size === 'thumb' ? row.thumb : row.image) : null;
    if (!row || !bytes) throw notFound('Screenshot not found');
    return { data: Buffer.from(bytes), mimeType: size === 'thumb' ? 'image/jpeg' : row.mimeType };
  }

  /** Open screens reload the trade's screenshots. About a trial trade, only administrators' screens are told. */
  private async refreshScreens(tx: Tx, tradeId: string): Promise<void> {
    const trade = await tx.trade.findUnique({ where: { id: tradeId }, select: { publishMode: true } });
    await notifyRefresh(tx, attachmentsRefreshReason(tradeId), { adminOnly: trade?.publishMode !== 'LIVE' });
  }

  private caption(raw: string | null): string | null {
    if (raw === null) return null;
    const parsed = attachmentCaptionSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(422, 'VALIDATION', parsed.error.issues[0]?.message ?? 'Check the caption');
    }
    return parsed.data.length > 0 ? parsed.data : null;
  }
}
