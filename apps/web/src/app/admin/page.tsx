'use client';

import type { DashboardResponse, TradeStatus, TradeSummary } from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  FileEdit,
  Megaphone,
  Plus,
  Siren,
} from 'lucide-react';
import Link from 'next/link';
import { type FormEvent, type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { DispatchStatus } from '@/components/admin/dispatch';
import { RoiHeadline } from '@/components/returns';
import { AwaitingActions } from '@/components/admin/quick-activate';
import { DirectionBadge, StatusBadge } from '@/components/trade';
import { PositionalBadge, TrialBadge } from '@/components/trade-extras';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  CardHeader,
  Dialog,
  ErrorState,
  Field,
  FormError,
  Input,
  Loading,
  PageHeader,
  Stat,
  Switch,
  Textarea,
} from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative, newKey, signedPoints } from '@/lib/format';
import { formatPrice, tradeName } from '@signaldesk/domain';

type Trade = DashboardResponse['active'][number];

/** The direction, in a column of its own width so the names line up. */
function Direction({ trade }: { trade: TradeSummary }) {
  return (
    <span className="flex w-14 shrink-0">
      <DirectionBadge direction={trade.direction} />
    </span>
  );
}

/**
 * The name on the first line, with the room to be read in full on a phone; under it the reference and only what
 * sets this trade apart (its state when it is not the list's usual one, positional, trial, priority), then any note.
 */
function TradeSummaryLine({ trade, usual, note }: { trade: TradeSummary; usual: TradeStatus; note?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <Direction trade={trade} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold [overflow-wrap:anywhere]">{tradeName(trade)}</p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="num text-xs text-subtle">{trade.ref}</span>
          {trade.status !== usual && <StatusBadge status={trade.status} />}
          <PositionalBadge category={trade.category} />
          <TrialBadge trial={trade.publishMode === 'TRIAL'} />
          {trade.priority === 'PRIORITY' && (
            <Badge tone="update">
              <Siren className="size-3" aria-hidden /> Priority
            </Badge>
          )}
          {note && <span className="text-xs text-subtle">{note}</span>}
        </div>
      </div>
    </div>
  );
}

/** Rows open their trade; the arrow says so where there is room for it. */
const Chevron = () => <ChevronRight className="hidden size-4 shrink-0 text-subtle sm:block" aria-hidden />;

/** One level on the right of a row: what to watch for this trade. */
function Level({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <p className="shrink-0 text-right">
      <span className="block text-[11px] text-muted">{label}</span>
      <span className={`num block text-[13px] font-medium ${className ?? ''}`}>{children}</span>
    </p>
  );
}

function entryText(trade: TradeSummary): string {
  return trade.entryType === 'RANGE'
    ? `${formatPrice(trade, trade.entryLow)} – ${formatPrice(trade, trade.entryHigh)}`
    : formatPrice(trade, trade.entryLow);
}

/** A trade awaiting entry: its entry, how long it has waited, and Open Trade beside Activate Trade. */
function AwaitingRow({ trade }: { trade: Trade }) {
  return (
    <li className="border-t border-line px-4 py-3 sm:px-5">
      <div className="flex items-center gap-3">
        <TradeSummaryLine
          trade={trade}
          usual="PUBLISHED"
          note={
            <time dateTime={trade.publishedAt} title={formatDateTime(trade.publishedAt)}>
              Published {formatRelative(trade.publishedAt)}
            </time>
          }
        />
        <Level label="Entry">{entryText(trade)}</Level>
      </div>
      <div className="mt-2.5 sm:ml-auto sm:max-w-80">
        <AwaitingActions trade={trade} />
      </div>
    </li>
  );
}

/** A live trade: where its stop-loss is, one tap from its page. */
function ActiveRow({ trade }: { trade: Trade }) {
  return (
    <li>
      <Link
        href={`/admin/trades/${trade.id}`}
        className="flex items-center gap-3 border-t border-line px-4 py-3 transition-colors hover:bg-neutral-soft sm:px-5"
      >
        <TradeSummaryLine trade={trade} usual="ACTIVE" />
        {trade.stopLoss === null ? (
          <Level label="Stop-loss" className="text-muted">
            Upcoming
          </Level>
        ) : (
          <Level label="Stop-loss" className="text-stop">
            {formatPrice(trade, trade.stopLoss)}
          </Level>
        )}
        <Chevron />
      </Link>
    </li>
  );
}

/** A finished trade, led by its net return like a statement line. */
function ClosedRow({ trade }: { trade: Trade }) {
  const when = trade.closedAt ?? trade.publishedAt;
  return (
    <li>
      <Link
        href={`/admin/trades/${trade.id}`}
        className="flex items-center gap-3 border-t border-line px-4 py-3 transition-colors hover:bg-neutral-soft sm:px-5"
      >
        <Direction trade={trade} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold [overflow-wrap:anywhere]">{tradeName(trade)}</p>
          <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
            <span className="num text-subtle">{trade.ref}</span>
            <span className="num">
              {trade.aggregate?.weightedPoints ? signedPoints(trade.aggregate.weightedPoints) : 'Not measured'}
            </span>
            <time dateTime={when} title={formatDateTime(when)} className="text-subtle">
              {formatRelative(when)}
            </time>
          </p>
        </div>
        <RoiHeadline value={trade.returns?.netRoiPct} />
        <Chevron />
      </Link>
    </li>
  );
}

/** Trial trades are listed, marked, but never counted with live ones. */
const liveOnly = (trades: TradeSummary[]) => trades.filter((t) => t.publishMode === 'LIVE').length;
function trialHint(trades: TradeSummary[]): string | undefined {
  const trials = trades.length - liveOnly(trades);
  return trials > 0 ? `plus ${trials} trial${trials === 1 ? '' : 's'}` : undefined;
}

const cardLink = 'text-[13px] text-muted underline underline-offset-2 hover:text-text';

function AnnouncementDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState(false);
  const [key] = useState(newKey);
  const send = useMutation({
    mutationFn: () =>
      api.post('/admin/announcements', {
        title: title.trim() || undefined,
        message: message.trim(),
        priority: priority ? 'PRIORITY' : 'NORMAL',
        idempotencyKey: key,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success('Announcement sent to subscribers');
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Send an announcement"
      description="A general update, not tied to any trade. It goes to every active subscriber straight away."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Title" hint="Optional. Defaults to “Market update”.">
          {(c) => <Input {...c} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field label="Message">
          {(c) => (
            <Textarea
              {...c}
              rows={4}
              maxLength={2000}
              autoFocus
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          )}
        </Field>
        <div className="rounded-lg border border-line px-3">
          <Switch
            label="Priority"
            description="Time-critical: louder alerts for subscribers."
            checked={priority}
            onChange={setPriority}
          />
        </div>
        <FormError error={send.error} />
        <Button type="submit" variant="primary" size="lg" loading={send.isPending} disabled={!message.trim()}>
          Send to subscribers
        </Button>
      </form>
    </Dialog>
  );
}

export default function AdminDashboard() {
  const [announcing, setAnnouncing] = useState(false);
  const dash = useQuery({
    queryKey: ['admin', 'dashboard'],
    queryFn: () => api.get<DashboardResponse>('/admin/dashboard'),
    refetchInterval: 15_000,
  });
  const publish = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="lg" onClick={() => setAnnouncing(true)}>
        <Megaphone className="size-4" aria-hidden /> Announcement
      </Button>
      <Link href="/admin/compose" className={buttonClass('primary', 'lg')}>
        <Plus className="size-5" aria-hidden /> Publish new signal
      </Link>
      {announcing && <AnnouncementDialog onClose={() => setAnnouncing(false)} />}
    </div>
  );
  if (dash.isPending) {
    return (
      <>
        <PageHeader title="Dashboard" action={publish} />
        <Loading rows={3} label="Loading the dashboard" />
      </>
    );
  }
  if (dash.isError) {
    return (
      <>
        <PageHeader title="Dashboard" action={publish} />
        <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />
      </>
    );
  }
  const d = dash.data;
  const waiting = d.awaitingEntry.length > 0;
  return (
    <>
      <PageHeader title="Dashboard" action={publish} />
      {d.alerts.length > 0 && (
        <ul className="mb-4 flex flex-col gap-2">
          {d.alerts.map((alert) => (
            <li key={alert.message}>
              <Link
                href={alert.href}
                className={`flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm font-medium ${alert.level === 'CRITICAL' ? 'bg-stop-soft text-stop' : 'bg-update-soft text-update'}`}
              >
                {alert.level === 'CRITICAL' ? (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                ) : (
                  <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                )}
                {alert.message}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Card className="mb-4">
        <dl className="grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
          <Stat label="Active trades" value={liveOnly(d.active)} hint={trialHint(d.active)} />
          <Stat
            label="Awaiting entry"
            value={liveOnly(d.awaitingEntry)}
            hint={trialHint(d.awaitingEntry)}
            tone={liveOnly(d.awaitingEntry) > 0 ? 'update' : undefined}
          />
          <Stat
            label="Active subscribers"
            value={d.subscribers.active}
            hint={`of ${d.subscribers.total}, ${d.subscribers.expired} expired`}
          />
          <Stat
            label="Expiring in 7 days"
            value={d.subscribers.expiringSoon}
            tone={d.subscribers.expiringSoon > 0 ? 'update' : undefined}
          />
        </dl>
      </Card>
      {/* One column on a phone, never wider than the screen: long activity lines are cut off, not allowed to widen it. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          {/* What needs a decision comes first: trades waiting for their entry. */}
          <Card className={waiting ? 'border-update/40' : undefined}>
            <CardHeader
              title={`Awaiting entry (${d.awaitingEntry.length})`}
              description={waiting ? 'Activate each one when its entry is reached.' : undefined}
            />
            {waiting ? (
              <ul>
                {d.awaitingEntry.map((t) => (
                  <AwaitingRow key={t.id} trade={t} />
                ))}
              </ul>
            ) : (
              <p className="border-t border-line px-4 py-4 text-sm text-muted sm:px-5">
                No signals are waiting for entry.
              </p>
            )}
          </Card>
          <Card>
            <CardHeader
              title={`Active (${d.active.length})`}
              action={
                <Link href="/admin/trades" className={cardLink}>
                  All trades
                </Link>
              }
            />
            {d.active.length === 0 ? (
              <p className="border-t border-line px-4 py-4 text-sm text-muted sm:px-5">No trades are active.</p>
            ) : (
              <ul>
                {d.active.map((t) => (
                  <ActiveRow key={t.id} trade={t} />
                ))}
              </ul>
            )}
          </Card>
          {d.drafts > 0 && (
            <Link
              href="/admin/compose"
              className="flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm font-medium hover:border-line-strong"
            >
              <FileEdit className="size-4 text-muted" aria-hidden /> {d.drafts} saved{' '}
              {d.drafts === 1 ? 'draft' : 'drafts'}
              <ArrowRight className="ml-auto size-4 text-muted" aria-hidden />
            </Link>
          )}
          <Card>
            <CardHeader
              title="Recently closed"
              action={
                <Link href="/admin/performance" className={cardLink}>
                  Performance
                </Link>
              }
            />
            {d.recentlyClosed.length === 0 ? (
              <p className="border-t border-line px-4 py-4 text-sm text-muted sm:px-5">Nothing has closed yet.</p>
            ) : (
              <ul>
                {d.recentlyClosed.map((t) => (
                  <ClosedRow key={t.id} trade={t} />
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="flex flex-col gap-4">
          <Card>
            <CardHeader
              title="Notification system"
              action={
                <Link href="/admin/notifications" className={cardLink}>
                  Details
                </Link>
              }
            />
            <div className="flex flex-col gap-1.5 border-t border-line px-4 py-3 text-sm sm:px-5">
              <p className="flex items-center gap-2">
                {d.health.worker.healthy ? (
                  <CheckCircle2 className="size-4 text-success" aria-hidden />
                ) : (
                  <AlertTriangle className="size-4 text-stop" aria-hidden />
                )}
                {d.health.worker.healthy ? 'Worker running' : 'Worker not running'}
              </p>
              <p className="text-muted">
                {d.health.outbox.pending} queued · {d.health.outbox.dead} failed permanently · push{' '}
                {d.health.push.transport === 'webpush' ? 'configured' : d.health.push.transport}
              </p>
            </div>
          </Card>
          {d.expiring.length > 0 && (
            <Card>
              <CardHeader
                title="Expiring soon"
                action={
                  <Link href="/admin/subscribers?access=EXPIRING" className={cardLink}>
                    All
                  </Link>
                }
              />
              <ul>
                {d.expiring.map((u) => (
                  <li key={u.id}>
                    <Link
                      href={`/admin/subscribers/${u.id}`}
                      className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-sm hover:bg-neutral-soft sm:px-5"
                    >
                      <span className="min-w-0 truncate font-medium">{u.name}</span>
                      {u.expiresAt && (
                        <span className="shrink-0 text-[13px] text-update">{formatRelativeFuture(u.expiresAt)}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card>
            <CardHeader title="Recent signals and updates" />
            {d.recentEvents.length === 0 ? (
              <p className="border-t border-line px-4 py-4 text-sm text-muted sm:px-5">
                Nothing has been published yet.
              </p>
            ) : (
              <ul>
                {d.recentEvents.map((e) => {
                  const inner = (
                    <>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{e.title}</span>
                        <time
                          dateTime={e.createdAt}
                          title={formatDateTime(e.createdAt)}
                          className="shrink-0 text-xs text-subtle"
                        >
                          {formatRelative(e.createdAt)}
                        </time>
                      </div>
                      <div className="mt-1">
                        <DispatchStatus dispatch={e.dispatch} detailed={false} />
                      </div>
                    </>
                  );
                  return (
                    <li key={e.seq} className="border-t border-line">
                      {e.tradeId ? (
                        <Link
                          href={`/admin/trades/${e.tradeId}`}
                          className="block px-4 py-2.5 hover:bg-neutral-soft sm:px-5"
                        >
                          {inner}
                        </Link>
                      ) : (
                        <div className="px-4 py-2.5 sm:px-5">{inner}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function formatRelativeFuture(iso: string): string {
  const hours = (new Date(iso).getTime() - Date.now()) / 3_600_000;
  if (hours < 24) return `in ${Math.max(1, Math.round(hours))}h`;
  return `in ${Math.round(hours / 24)}d`;
}
