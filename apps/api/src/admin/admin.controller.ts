import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  approvalSchema,
  auditQuery,
  emailSettingsSchema,
  emailTestSchema,
  LIVE_STATUSES,
  performanceQuery,
  settingsSchema,
  supportSettingsSchema,
  type TradeStatus,
} from '@signaldesk/domain';
import type { z } from 'zod';
import {
  AdminOnly,
  AppError,
  Auth,
  type AuthContext,
  MasterOnly,
  notFound,
  RequestId,
  Summary,
  ZBody,
  ZQuery,
} from '../common/http.js';
import { env } from '../config/env.js';
import { Prisma, PrismaService } from '../db/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PerformanceService } from '../performance/performance.service.js';
import { EmailTransport } from '../email/email-transport.js';
import { SettingsService } from '../settings/settings.service.js';
import { TradesQueries } from '../trades/trades.queries.js';
import { TradesService } from '../trades/trades.service.js';

/** Records of what only the Master Admin can do: other administrators never see these, or that they exist. */
const PRIVILEGED_AUDIT: Prisma.AuditLogWhereInput = {
  OR: [
    { action: { startsWith: 'ADMIN_' } },
    { action: { startsWith: 'MASTER_ADMIN' } },
    {
      action: {
        in: [
          'SETTINGS_UPDATED',
          'SUPPORT_CONTACT_UPDATED',
          'EMAIL_SETTINGS_UPDATED',
          'EMAIL_TEST_SENT',
          'EMAIL_TEST_FAILED',
          'PUBLIC_PERFORMANCE_APPROVAL_RECORDED',
          'PUBLIC_PERFORMANCE_APPROVAL_REVOKED',
          'SUBSCRIBER_SCREENSHOT_PERMISSION_SET',
          'TRADES_REMOVED_FROM_SCREENS',
          'TRADES_RESTORED_TO_SCREENS',
          'TRADES_DELETED',
          'TRADES_RESTORED_FROM_DELETION',
          'TRADE_UNLISTED_FROM_PUBLIC_RECORD',
          'TRADE_RELISTED_ON_PUBLIC_RECORD',
          'DEMO_DATA_RESET',
        ],
      },
    },
  ],
};

@Controller('admin')
@AdminOnly()
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queries: TradesQueries,
    private readonly trades: TradesService,
    private readonly notifications: NotificationsService,
    private readonly performance: PerformanceService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly email: EmailTransport,
  ) {}

  @Get('dashboard')
  @Summary('Everything the administrator needs at a glance')
  async dashboard(@Auth() auth: AuthContext) {
    const now = new Date();
    const soon = new Date(now.getTime() + 7 * 86_400_000);
    const [live, closed, recentEvents, drafts, total, active, expiring, expired, health] = await Promise.all([
      this.queries.adminList({ page: 1, pageSize: 50, live: true, status: undefined }),
      this.queries.adminList({ page: 1, pageSize: 8, status: 'CLOSED' as TradeStatus }),
      this.prisma.signalEvent.findMany({
        where: { broadcast: true, OR: [{ tradeId: null }, { trade: { deletion: { is: null } } }] },
        orderBy: { seq: 'desc' },
        take: 8,
        include: { trade: { select: { status: true } } },
      }),
      this.trades.listDrafts(),
      this.prisma.user.count({ where: { role: 'SUBSCRIBER' } }),
      this.prisma.user.count({
        where: {
          role: 'SUBSCRIBER',
          status: 'ACTIVE',
          subscription: { startsAt: { lte: now }, expiresAt: { gt: now } },
        },
      }),
      this.prisma.user.findMany({
        where: { role: 'SUBSCRIBER', status: 'ACTIVE', subscription: { expiresAt: { gt: now, lte: soon } } },
        select: { id: true, name: true, loginId: true, subscription: { select: { expiresAt: true } } },
        orderBy: { subscription: { expiresAt: 'asc' } },
        take: 10,
      }),
      this.prisma.user.count({ where: { role: 'SUBSCRIBER', subscription: { expiresAt: { lte: now } } } }),
      this.notifications.health(),
    ]);
    const dispatch = await this.queries.dispatchSummaries(recentEvents.map((e) => e.id));
    const alerts: { level: 'WARNING' | 'CRITICAL'; message: string; href: string }[] = [];
    if (!health.worker.healthy) {
      alerts.push({
        level: 'CRITICAL',
        message:
          'The notification worker is not running. In-app delivery still works, but push notifications are stalled.',
        href: '/admin/notifications',
      });
    }
    if (health.outbox.dead > 0) {
      alerts.push({
        level: 'CRITICAL',
        message: `${health.outbox.dead} notification job(s) failed permanently.`,
        href: '/admin/notifications',
      });
    }
    if (health.push.transport === 'disabled' && !health.push.nativeAvailable) {
      alerts.push({
        level: 'WARNING',
        message: 'Push notifications are not configured. Subscribers get in-app updates only.',
        href: '/admin/notifications',
      });
    }
    // Sign-up sends a code by email. Only those who can set email up are told about it.
    const [{ signupOpen }, emailStatus] = await Promise.all([this.settings.get(), this.email.status()]);
    if (auth.user.isMasterAdmin && signupOpen && emailStatus === 'NOT_SET_UP') {
      alerts.push({
        level: 'WARNING',
        message: 'Email is not set up, so sign-up codes cannot be sent. Set it up in Configuration, Email.',
        href: '/admin/settings?tab=email',
      });
    }
    if (health.push.last24h.failed > 0) {
      alerts.push({
        level: 'WARNING',
        message: `${health.push.last24h.failed} push notification(s) failed in the last 24 hours.`,
        href: '/admin/notifications',
      });
    }
    const liveStatuses = new Set<string>(LIVE_STATUSES);
    return {
      active: live.trades.filter((t) => t.status !== 'PUBLISHED' && liveStatuses.has(t.status)),
      awaitingEntry: live.trades.filter((t) => t.status === 'PUBLISHED'),
      recentlyClosed: closed.trades,
      recentEvents: recentEvents.map((e) => ({
        seq: Number(e.seq),
        id: e.id,
        tradeId: e.tradeId,
        title: e.title,
        type: e.type,
        tone: e.tone,
        createdAt: e.createdAt.toISOString(),
        dispatch: dispatch.get(e.id) ?? null,
      })),
      drafts: drafts.length,
      subscribers: { total, active, expired, expiringSoon: expiring.length },
      expiring: expiring.map((u) => ({
        id: u.id,
        name: u.name,
        loginId: u.loginId,
        expiresAt: u.subscription?.expiresAt.toISOString() ?? null,
      })),
      health: { status: health.status, worker: health.worker, outbox: health.outbox, push: health.push },
      alerts,
    };
  }

  @Get('performance')
  @Summary('Internal analytics. Never exposed publicly.')
  performanceReport(@ZQuery(performanceQuery) query: z.infer<typeof performanceQuery>) {
    return this.performance.report(query);
  }

  @Get('audit')
  @Summary('Audit log. Actions only the Master Admin can take are listed for the Master Admin only.')
  async auditLog(@ZQuery(auditQuery) query: z.infer<typeof auditQuery>, @Auth() auth: AuthContext) {
    const where: Prisma.AuditLogWhereInput = {
      ...(auth.user.isMasterAdmin ? {} : { NOT: PRIVILEGED_AUDIT }),
      ...(query.action ? { action: { contains: query.action, mode: 'insensitive' as const } } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { actor: { select: { name: true, loginId: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return {
      entries: rows.map((r) => ({
        id: Number(r.id),
        action: r.action,
        actorName: r.actor?.name ?? 'System',
        targetType: r.targetType,
        targetId: r.targetId,
        metadata: r.metadata,
        requestId: r.requestId,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  @Get('integrity')
  @Summary('Verify the tamper-evident hash chain over all signal events')
  async integrity() {
    const [result] = await this.prisma.$queryRaw<{ checked: bigint; first_bad_seq: bigint | null }[]>`
      SELECT * FROM verify_signal_event_chain()`;
    return {
      checked: Number(result?.checked ?? 0),
      intact: result?.first_bad_seq === null || result?.first_bad_seq === undefined,
      firstBadSeq: result?.first_bad_seq ? Number(result.first_bad_seq) : null,
    };
  }

  @Get('settings')
  @Summary('Application settings. Contains no secrets: the email account has its own Master Admin endpoint.')
  getSettings() {
    return this.settings.view();
  }

  @Get('settings/email')
  @MasterOnly()
  @Summary('The email account used for sign-up codes and account emails. The password is never returned.')
  getEmailSettings() {
    return this.settings.emailView();
  }

  @Put('settings/email')
  @MasterOnly()
  @Summary('Save the email account. A password left empty keeps the saved one. Master Admin only; audited.')
  updateEmailSettings(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(emailSettingsSchema) body: z.output<typeof emailSettingsSchema>,
  ) {
    return this.settings.updateEmail(body, auth.user.id, requestId);
  }

  @Post('settings/email/test')
  @MasterOnly()
  @HttpCode(200)
  @Summary('Send one test email with the saved account. Answers with what went wrong if it fails.')
  testEmail(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(emailTestSchema) body: z.output<typeof emailTestSchema>,
  ) {
    return this.settings.testEmail(body.to, auth.user.id, requestId);
  }

  @Put('settings')
  @MasterOnly()
  @Summary('Update settings and platform rules. Master Admin only.')
  updateSettings(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(settingsSchema) body: z.infer<typeof settingsSchema>,
  ) {
    return this.settings.update(body, auth.user.id, requestId);
  }

  @Put('settings/support')
  @MasterOnly()
  @Summary('Set the support WhatsApp number and email used by every enquiry. Master Admin only; audited.')
  updateSupport(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(supportSettingsSchema) body: z.output<typeof supportSettingsSchema>,
  ) {
    return this.settings.updateSupport(body, auth.user.id, requestId);
  }

  @Get('compliance/public-performance')
  @Summary('State of the public performance gate and its approval records')
  async gate() {
    const gate = await this.performance.publicGate();
    const approvals = await this.prisma.publicPerformanceApproval.findMany({
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { name: true } } },
    });
    return {
      flagEnabled: gate.flagEnabled,
      enabled: gate.enabled,
      currentApprovalId: gate.approval?.id ?? null,
      approvals: approvals.map((a) => ({
        id: a.id,
        jurisdiction: a.jurisdiction,
        scope: a.scope,
        reviewerName: a.reviewerName,
        documentReference: a.documentReference,
        effectiveFrom: a.effectiveFrom.toISOString(),
        expiresAt: a.expiresAt.toISOString(),
        revokedAt: a.revokedAt?.toISOString() ?? null,
        notes: a.notes,
        createdBy: a.createdBy.name,
        createdAt: a.createdAt.toISOString(),
      })),
      deploymentFlag: 'PUBLIC_PERFORMANCE_ENABLED',
      flagValue: env.PUBLIC_PERFORMANCE_ENABLED,
    };
  }

  @Post('compliance/public-performance/approvals')
  @MasterOnly()
  @Summary('Record a documented compliance sign-off. Master Admin only.')
  async addApproval(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(approvalSchema) body: z.infer<typeof approvalSchema>,
  ) {
    const effectiveFrom = new Date(body.effectiveFrom);
    const expiresAt = new Date(body.expiresAt);
    if (expiresAt.getTime() <= effectiveFrom.getTime()) {
      throw new AppError(422, 'VALIDATION', 'The approval must end after it starts.');
    }
    const row = await this.prisma.publicPerformanceApproval.create({
      data: { ...body, effectiveFrom, expiresAt, createdById: auth.user.id },
    });
    await this.audit.record({
      actorId: auth.user.id,
      action: 'PUBLIC_PERFORMANCE_APPROVAL_RECORDED',
      targetType: 'approval',
      targetId: row.id,
      metadata: { jurisdiction: body.jurisdiction, documentReference: body.documentReference },
      requestId,
    });
    return { id: row.id };
  }

  @Post('compliance/public-performance/approvals/:id/revoke')
  @MasterOnly()
  @HttpCode(200)
  @Summary('Revoke an approval. The public section closes straight away.')
  async revokeApproval(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const updated = await this.prisma.publicPerformanceApproval.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count !== 1) throw notFound('Approval not found');
    await this.audit.record({
      actorId: auth.user.id,
      action: 'PUBLIC_PERFORMANCE_APPROVAL_REVOKED',
      targetType: 'approval',
      targetId: id,
      requestId,
    });
    return { ok: true };
  }
}
