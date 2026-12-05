import { Injectable } from '@nestjs/common';
import {
  endOfLocalDateExclusive,
  type FeedbackCategory,
  type FeedbackPage,
  type FeedbackRow,
  type FeedbackStatus,
  type FeedbackSubmitted,
  localDateToInstant,
  type MyFeedbackItem,
  type SubmitFeedbackInput,
} from '@signaldesk/domain';
import { processImage } from '../attachments/image.js';
import { AuditService } from '../audit/audit.service.js';
import { RateLimitService } from '../auth/rate-limit.service.js';
import { AppError, notFound } from '../common/http.js';
import { log } from '../common/log.js';
import { env } from '../config/env.js';
import { Prisma, PrismaService } from '../db/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

const DAY = 24 * 60 * 60;
/** A screenshot may be added to feedback only shortly after sending it, by its author. */
const SCREENSHOT_WINDOW_MS = 60 * 60 * 1000;
const SCREENSHOT_MAX_BYTES = 12 * 1024 * 1024;

const screenshotPath = (id: string) => `/admin/feedback/${id}/screenshot`;

/**
 * Private feedback from members to the desk. Only administrators can read it. Each piece belongs to the
 * account that sent it, which the server takes from the session, never from the request.
 */
@Injectable()
export class FeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly limits: RateLimitService,
    private readonly settings: SettingsService,
  ) {}

  async submit(userId: string, input: SubmitFeedbackInput): Promise<FeedbackSubmitted> {
    const replay = await this.prisma.feedback.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true, userId: true },
    });
    if (replay) {
      if (replay.userId !== userId) {
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used.');
      }
      return { id: replay.id, replayed: true };
    }
    const sent = await this.limits.hit(`feedback:${userId}`, DAY);
    if (sent > env.FEEDBACK_PER_DAY) {
      throw new AppError(
        429,
        'TOO_MUCH_FEEDBACK',
        'Thank you, we have plenty from you today. Please send more tomorrow.',
      );
    }
    try {
      const row = await this.prisma.feedback.create({
        data: {
          userId,
          category: input.category,
          rating: input.rating ?? null,
          message: input.message,
          appVersion: input.appVersion ?? null,
          platform: input.platform ?? null,
          idempotencyKey: input.idempotencyKey,
        },
        select: { id: true },
      });
      // Only the fact and the category: the message itself stays in its table, not in logs.
      log('info', 'feedback_received', { feedbackId: row.id, category: input.category });
      return { id: row.id, replayed: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const twin = await this.prisma.feedback.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
          select: { id: true, userId: true },
        });
        if (twin && twin.userId === userId) return { id: twin.id, replayed: true };
      }
      throw error;
    }
  }

  /** Adds the optional screenshot. Once only, by the author, within an hour of sending. */
  async attachScreenshot(userId: string, feedbackId: string, body: Buffer): Promise<{ ok: true; replayed: boolean }> {
    const feedback = await this.prisma.feedback.findFirst({
      where: { id: feedbackId, userId },
      select: { createdAt: true, screenshot: { select: { feedbackId: true } } },
    });
    if (!feedback) throw notFound('Feedback not found');
    if (feedback.screenshot) return { ok: true, replayed: true };
    if (Date.now() - feedback.createdAt.getTime() > SCREENSHOT_WINDOW_MS) {
      throw new AppError(409, 'TOO_LATE', 'A screenshot can be added only within an hour of sending feedback.');
    }
    const image = await processImage(body);
    try {
      await this.prisma.feedbackScreenshot.create({
        data: {
          feedbackId,
          mimeType: image.mimeType,
          width: image.width,
          height: image.height,
          bytes: image.image.length,
          image: new Uint8Array(image.image),
          thumb: new Uint8Array(image.thumb),
          thumbWidth: image.thumbWidth,
          thumbHeight: image.thumbHeight,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return { ok: true, replayed: true };
      }
      throw error;
    }
    return { ok: true, replayed: false };
  }

  screenshotLimit(): number {
    return SCREENSHOT_MAX_BYTES;
  }

  async mine(userId: string): Promise<MyFeedbackItem[]> {
    const rows = await this.prisma.feedback.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { screenshot: { select: { feedbackId: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      category: r.category as FeedbackCategory,
      rating: r.rating,
      message: r.message,
      status: r.status as FeedbackStatus,
      hasScreenshot: r.screenshot !== null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async list(query: {
    status?: FeedbackStatus;
    category?: FeedbackCategory;
    q?: string;
    from?: string;
    to?: string;
    page: number;
    pageSize: number;
  }): Promise<FeedbackPage> {
    const tz = await this.settings.timezone();
    const q = query.q?.trim();
    const where: Prisma.FeedbackWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: localDateToInstant(query.from, tz) } : {}),
              ...(query.to ? { lt: endOfLocalDateExclusive(query.to, tz) } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { message: { contains: q, mode: 'insensitive' } },
              { user: { name: { contains: q, mode: 'insensitive' } } },
              { user: { loginId: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total, newCount] = await Promise.all([
      this.prisma.feedback.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          user: { select: { id: true, name: true, loginId: true, email: true, phone: true } },
          screenshot: { select: { width: true, height: true } },
        },
      }),
      this.prisma.feedback.count({ where }),
      this.newCount(),
    ]);
    return {
      items: rows.map((r): FeedbackRow => ({
        id: r.id,
        category: r.category as FeedbackCategory,
        rating: r.rating,
        message: r.message,
        status: r.status as FeedbackStatus,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        appVersion: r.appVersion,
        platform: r.platform,
        screenshot: r.screenshot
          ? {
              url: screenshotPath(r.id),
              thumbUrl: `${screenshotPath(r.id)}?size=thumb`,
              width: r.screenshot.width,
              height: r.screenshot.height,
            }
          : null,
        member: r.user,
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
      newCount,
    };
  }

  newCount(): Promise<number> {
    return this.prisma.feedback.count({ where: { status: 'NEW' } });
  }

  async setStatus(id: string, status: FeedbackStatus, actor: { id: string; requestId: string }) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.feedback.findUnique({ where: { id }, select: { status: true } });
      if (!current) throw notFound('Feedback not found');
      if (current.status === status) return { status, newCount: await tx.feedback.count({ where: { status: 'NEW' } }) };
      await tx.feedback.update({ where: { id }, data: { status, statusAt: new Date() } });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'FEEDBACK_STATUS',
          targetType: 'feedback',
          targetId: id,
          metadata: { from: current.status, to: status },
          requestId: actor.requestId,
        },
        tx,
      );
      return { status, newCount: await tx.feedback.count({ where: { status: 'NEW' } }) };
    });
  }

  async screenshot(id: string, size: 'full' | 'thumb'): Promise<{ data: Buffer; mimeType: string }> {
    const row = await this.prisma.feedbackScreenshot.findUnique({
      where: { feedbackId: id },
      select: { thumb: size === 'thumb', image: size !== 'thumb', mimeType: true },
    });
    const bytes = row ? (size === 'thumb' ? row.thumb : row.image) : null;
    if (!row || !bytes) throw notFound('Screenshot not found');
    return { data: Buffer.from(bytes), mimeType: size === 'thumb' ? 'image/jpeg' : row.mimeType };
  }
}
