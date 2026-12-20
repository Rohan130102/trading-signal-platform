'use client';

import {
  type AdminClosure,
  type AdminEvent,
  type AdminTradeDetail,
  CLOSE_REASON_LABELS,
  formatPrice,
  formatRoi,
  tradeName,
} from '@signaldesk/domain';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import {
  ArrowLeft,
  Ban,
  BookCheck,
  CircleCheck,
  Ellipsis,
  EyeOff,
  Flag,
  Images,
  Lock,
  Navigation,
  OctagonX,
  PencilLine,
  Play,
  ShieldCheck,
  Siren,
  Target,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { DispatchStatus } from '@/components/admin/dispatch';
import { PublicListing } from '@/components/admin/public-listing';
import { canDelete, DeleteTradesDialog, useRestoreDeleted } from '@/components/admin/delete-trades';
import { canRemove, RemoveTradesDialog, useRestoreTrades } from '@/components/admin/remove-trades';
import { StopLossSheet, type StopSheetMode } from '@/components/admin/stop-loss-sheet';
import { ActionDialog, type ActionKind } from '@/components/admin/trade-actions';
import { AdminScreenshots } from '@/components/admin/trade-screenshots';
import { TrialPanel } from '@/components/admin/trial-panel';
import { OptionLine, ReturnsDetails, ReturnsGapNote } from '@/components/returns';
import { DirectionBadge, Levels, StatusBadge, Timeline } from '@/components/trade';
import { PositionalBadge, StopPanel, TradeTypeBadge, TrialBadge } from '@/components/trade-extras';
import { Badge, Button, Card, CardHeader, Dialog, ErrorState, Kbd, Loading, Stat } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatDateTime, money, percent, signedPoints } from '@/lib/format';
import { useMediaQuery } from '@/lib/media';
import { useMe } from '@/lib/session';

/** Actions that open the stop-loss sheet rather than their own dialog. */
const SHEET: Partial<Record<PrimaryKind, StopSheetMode>> = {
  MOVE_STOP: 'CUSTOM',
  MOVE_STOP_BREAKEVEN: 'BREAKEVEN',
  TRAIL_INSTRUCTION: 'INSTRUCTION',
};

type PrimaryKind = ActionKind | 'TRAIL_INSTRUCTION';

type Group = 'Entry' | 'Stop-loss' | 'Targets and exit' | 'Other';
const GROUPS: Group[] = ['Entry', 'Stop-loss', 'Targets and exit', 'Other'];

interface ActionItem {
  kind: PrimaryKind;
  label: string;
  /** A shorter label for the phone's quick row. */
  short?: string;
  icon: typeof Play;
  key?: string;
  variant?: 'primary' | 'danger';
  group: Group;
  /** One line on what it does, for the More actions sheet. */
  hint: string;
}

const PRIMARY: ActionItem[] = [
  {
    kind: 'ACTIVATE',
    label: 'Activate Trade',
    icon: Play,
    key: 'A',
    variant: 'primary',
    group: 'Entry',
    hint: 'The entry has been reached.',
  },
  {
    kind: 'EXPIRE',
    label: 'Expired, No Entry',
    icon: OctagonX,
    group: 'Entry',
    hint: 'The entry was not reached in time.',
  },
  {
    kind: 'CANCEL',
    label: 'Cancel Signal',
    icon: Ban,
    variant: 'danger',
    group: 'Entry',
    hint: 'Tells subscribers not to enter. Cannot be undone.',
  },
  {
    kind: 'MOVE_STOP',
    label: 'Update SL / Trail SL',
    short: 'Update SL',
    icon: ShieldCheck,
    key: 'M',
    group: 'Stop-loss',
    hint: 'A new stop-loss price, or SL to entry.',
  },
  {
    kind: 'MOVE_STOP_BREAKEVEN',
    label: 'Move SL to Entry',
    icon: Flag,
    key: 'E',
    group: 'Stop-loss',
    hint: 'The stop-loss to the entry price.',
  },
  {
    kind: 'TRAIL_INSTRUCTION',
    label: 'Trailing Instruction',
    icon: Navigation,
    key: 'I',
    group: 'Stop-loss',
    hint: 'Guidance in words. The stop-loss price stays.',
  },
  {
    kind: 'TRAIL_STOP',
    label: 'Trail by Distance',
    icon: TrendingUp,
    key: 'T',
    group: 'Stop-loss',
    hint: 'A new stop-loss a set distance from a price you give.',
  },
  {
    kind: 'TARGET_HIT',
    label: 'Target Reached',
    icon: Target,
    key: 'H',
    group: 'Targets and exit',
    hint: 'Mark a target as reached.',
  },
  {
    kind: 'MODIFY_TARGETS',
    label: 'Change Targets',
    icon: PencilLine,
    group: 'Targets and exit',
    hint: 'Change the remaining targets.',
  },
  {
    kind: 'BOOK_PARTIAL',
    label: 'Book Partial',
    icon: BookCheck,
    key: 'P',
    group: 'Targets and exit',
    hint: 'Close part of the trade.',
  },
  {
    kind: 'CLOSE',
    label: 'Close Trade',
    icon: CircleCheck,
    key: 'C',
    variant: 'primary',
    group: 'Targets and exit',
    hint: 'Close all that is left of the trade.',
  },
  {
    kind: 'URGENT',
    label: 'Urgent Instruction',
    icon: Siren,
    key: 'U',
    group: 'Other',
    hint: 'An urgent message about this trade.',
  },
  {
    kind: 'RECORD_EXECUTION',
    label: 'Record Entry',
    icon: Lock,
    group: 'Other',
    hint: 'Your own entry and quantity. Only administrators see it.',
  },
  {
    kind: 'CORRECT',
    label: 'Correct Trade',
    icon: PencilLine,
    group: 'Other',
    hint: 'Put a published mistake right. The correction stays in the history.',
  },
];

/** On a phone, the few actions a trade in this state most often needs; the rest are one tap away in a sheet. */
const QUICK_IN_POSITION: PrimaryKind[] = ['MOVE_STOP', 'MODIFY_TARGETS', 'URGENT', 'CLOSE'];

function quickActions(available: PrimaryKind[]): PrimaryKind[] {
  if (available.includes('ACTIVATE')) return ['ACTIVATE'];
  const inPosition = QUICK_IN_POSITION.filter((k) => available.includes(k));
  if (inPosition.length > 0) return inPosition;
  return available.includes('CORRECT') ? ['CORRECT'] : [];
}

const FINISHED = ['CLOSED', 'CANCELLED', 'EXPIRED'];

export default function AdminTradePage() {
  const { id } = useParams<{ id: string }>();
  const trade = useQuery({
    queryKey: ['admin', 'trade', id],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${id}`),
    refetchInterval: (query) =>
      query.state.data?.events.some(
        (e) => e.dispatch && (e.dispatch.stage === 'PENDING' || e.dispatch.stage === 'IN_PROGRESS'),
      )
        ? 1500
        : 15_000,
  });
  const [action, setAction] = useState<{ kind: ActionKind; targetIndex?: number } | null>(null);
  const [sheet, setSheet] = useState<StopSheetMode | null>(null);
  const [menu, setMenu] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const master = useMe().data?.isMasterAdmin === true;
  const putBack = useRestoreTrades();
  const undelete = useRestoreDeleted();
  const data = trade.data;
  const available = useMemo(() => (data?.allowedActions ?? []) as PrimaryKind[], [data?.allowedActions]);
  const open = (kind: PrimaryKind) => {
    const mode = SHEET[kind];
    if (mode) setSheet(mode);
    else setAction({ kind: kind as ActionKind });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        action ||
        sheet ||
        menu ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const match = PRIMARY.find((p) => p.key?.toLowerCase() === event.key.toLowerCase() && available.includes(p.kind));
      if (match) {
        event.preventDefault();
        const mode = SHEET[match.kind];
        if (mode) setSheet(mode);
        else setAction({ kind: match.kind as ActionKind });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [action, available, menu, sheet]);

  const back = (
    <Link
      href="/admin/trades"
      className="-ml-1 inline-flex min-h-9 items-center gap-1 rounded px-1 text-[13px] text-muted hover:text-text"
    >
      <ArrowLeft className="size-3.5" aria-hidden /> Trades
    </Link>
  );
  if (trade.isPending) return <Loading rows={3} label="Loading trade" />;
  if (trade.isError) {
    return (
      <>
        {back}
        <ErrorState
          error={trade.error}
          onRetry={() => void trade.refetch()}
          title={
            trade.error instanceof ApiError && trade.error.status === 404 ? 'That trade does not exist' : undefined
          }
        />
      </>
    );
  }
  const t = trade.data;
  const shown = PRIMARY.filter((p) => available.includes(p.kind));
  const quick = quickActions(available)
    .map((k) => PRIMARY.find((p) => p.kind === k))
    .filter((p): p is ActionItem => p !== undefined);
  const more = shown.filter((p) => !quick.includes(p));
  const grouped = GROUPS.map((group) => ({ group, items: shown.filter((p) => p.group === group) })).filter(
    (g) => g.items.length > 0,
  );
  const finished = FINISHED.includes(t.status);
  const inPlay = !finished && t.stopLoss !== null;
  const note = finished
    ? shown.length > 0
      ? 'This trade is finished. You can still correct a published error.'
      : 'This signal is finished.'
    : t.status === 'PUBLISHED'
      ? 'Waiting for its entry. Activate it once the entry is reached.'
      : t.status === 'PARTIALLY_CLOSED'
        ? 'Part of this trade has been closed. The rest is still open.'
        : null;
  const removable =
    master && !t.deletion && t.publishMode === 'LIVE' && canRemove({ ...t, removedAt: t.removal?.removedAt ?? null });
  const deletable = master && canDelete({ ...t, deletedAt: t.deletion?.deletedAt ?? null });

  return (
    <>
      {back}
      <header className="mb-4 mt-1">
        <div className="flex items-center gap-2.5">
          <DirectionBadge direction={t.direction} large />
          <h1 className="min-w-0 text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">
            {tradeName(t)}
          </h1>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <StatusBadge status={t.status} />
          {t.priority === 'PRIORITY' && (
            <Badge tone="update">
              <Siren className="size-3" aria-hidden /> Priority
            </Badge>
          )}
          <TradeTypeBadge type={t.tradeType} />
          <PositionalBadge category={t.category} />
          <TrialBadge trial={t.publishMode === 'TRIAL'} />
        </div>
        <p className="mt-1.5 text-[13px] text-muted">
          <span className="num">{t.ref}</span> · Published {formatDateTime(t.publishedAt)} · Version {t.version}
        </p>
        <OptionLine direction={t.direction} option={t.option} className="mt-0.5" />
      </header>
      {t.publishMode === 'TRIAL' && <TrialPanel trade={t} />}
      {t.deletion && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-stop/30 bg-stop-soft p-3 text-sm text-stop"
        >
          <p className="flex items-start gap-2">
            <Trash2 className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Deleted by {t.deletion.deletedBy} on {formatDateTime(t.deletion.deletedAt)}:{' '}
              <span className="text-text">“{t.deletion.reason}”</span>. Hidden from everyone else, and no figure counts
              it.
            </span>
          </p>
          <Button size="sm" loading={undelete.isPending} onClick={() => undelete.mutate([t.id])}>
            Restore trade
          </Button>
        </div>
      )}
      {t.removal && !t.deletion && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-stop/30 bg-stop-soft p-3 text-sm text-stop"
        >
          <p className="flex items-start gap-2">
            <EyeOff className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Removed from subscriber screens by {t.removal.removedBy} on {formatDateTime(t.removal.removedAt)}:{' '}
              <span className="text-text">“{t.removal.reason}”</span>. It is not counted in any performance figure, here
              or on the About Us page. Nothing can be changed until it is put back.
            </span>
          </p>
          {master && (
            <Button size="sm" loading={putBack.isPending} onClick={() => putBack.mutate([t.id])}>
              Put back on screens
            </Button>
          )}
        </div>
      )}

      {quick.length > 0 && (
        <section aria-label="Quick actions" className="mb-4 lg:hidden">
          <div className={clsx('grid gap-1.5', quick.length > 1 && 'grid-cols-2')}>
            {quick.map(({ kind, label, short, icon: Icon, variant }) => (
              <Button
                key={kind}
                variant={variant ?? 'secondary'}
                className="h-auto! min-h-12 justify-start py-2 text-left leading-tight whitespace-normal!"
                onClick={() => open(kind)}
              >
                <Icon className="size-4 shrink-0" aria-hidden />
                {short ?? label}
              </Button>
            ))}
          </div>
          {more.length > 0 && (
            <Button variant="ghost" className="mt-1.5 min-h-11 w-full" onClick={() => setMenu(true)}>
              <Ellipsis className="size-4" aria-hidden /> More actions ({more.length})
            </Button>
          )}
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,19rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="p-4 sm:p-5">
            {note && <p className="mb-3 text-sm text-muted">{note}</p>}
            <Levels
              precision={t.pricePrecision}
              entryLow={t.entryLow}
              entryHigh={t.entryHigh}
              entryType={t.entryType}
              targets={t.targets}
              stopLoss={t.stopLoss}
              originalStopLoss={inPlay ? undefined : t.originalStopLoss}
              hideStop={inPlay}
              currency={t.option ? t.quoteCurrency : undefined}
            />
            {inPlay && (
              <div className="mt-4">
                <StopPanel
                  stopLoss={t.stopLoss}
                  originalStopLoss={t.originalStopLoss}
                  stopUpdatedAt={t.stopUpdatedAt}
                  latestInstruction={t.latestInstruction}
                  precision={t.pricePrecision}
                  quoteCurrency={t.quoteCurrency}
                  events={t.events}
                  footnote={
                    t.publishMode === 'TRIAL'
                      ? 'Trial: only administrators see these levels. No order at any broker is placed or changed.'
                      : 'Subscribers see this stop-loss on their trade. No order at any broker is placed or changed.'
                  }
                />
              </div>
            )}
            {t.entryExpiresAt && t.status === 'PUBLISHED' && (
              <p className="mt-3 text-[13px] text-muted">Entry valid until {formatDateTime(t.entryExpiresAt)}.</p>
            )}
            {t.execution && (
              <p className="mt-3 border-t border-line pt-3 text-[13px] text-muted">
                Your entry <span className="num text-text">{formatPrice(t, t.execution.entryPrice)}</span>
                {t.execution.quantity && (
                  <>
                    , quantity{' '}
                    <span className="num text-text">
                      {t.execution.quantity} {t.unitLabel}
                    </span>
                  </>
                )}
                . Only administrators see this.
              </p>
            )}
          </Card>
          {t.aggregate && <ResultCard trade={t} aggregate={t.aggregate} />}
          {!t.removal && (
            <Card className="p-4 sm:p-5">
              <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
                <Images className="size-4 text-muted" aria-hidden /> Screenshots
              </h2>
              <AdminScreenshots tradeId={t.id} attachments={t.attachments} />
            </Card>
          )}
          <Card className="p-4 sm:p-5">
            <h2 className="mb-3 text-sm font-semibold">Timeline</h2>
            <Timeline
              events={t.events}
              renderExtra={(event) => {
                const e = event as AdminEvent;
                return (
                  <div className="mt-1.5 flex flex-col gap-1">
                    {e.broadcast ? (
                      <DispatchStatus dispatch={e.dispatch} />
                    ) : (
                      <Badge className="self-start">
                        <Lock className="size-3" aria-hidden /> Internal, not sent
                      </Badge>
                    )}
                    {e.payload.correctionReason && (
                      <p className="text-xs text-muted">Reason (administrators only): {e.payload.correctionReason}</p>
                    )}
                    <p className="text-xs text-subtle">{e.actorName ? `By ${e.actorName}` : 'By the system'}</p>
                  </div>
                );
              }}
            />
          </Card>
        </div>
        <aside aria-label="Actions" className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-7 lg:self-start">
          {grouped.length > 0 && (
            <Card className="max-lg:hidden">
              <CardHeader title="Actions" />
              {grouped.map(({ group, items }) => (
                <div key={group} className="border-t border-line p-3">
                  {grouped.length > 1 && <h3 className="mb-1.5 px-1 text-xs font-medium text-muted">{group}</h3>}
                  <div className="flex flex-col gap-1.5">
                    {items.map(({ kind, label, icon: Icon, key, variant }) => (
                      <Button
                        key={kind}
                        variant={variant ?? 'secondary'}
                        className="h-auto! min-h-10 w-full justify-start py-2 text-left leading-tight whitespace-normal!"
                        onClick={() => open(kind)}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden />
                        {label}
                        {key && (
                          <span className="ml-auto">
                            <Kbd>{key}</Kbd>
                          </span>
                        )}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </Card>
          )}
          <Card className="[&>*:first-child]:border-t-0">
            {removable && (
              <div className="border-t border-line p-3">
                <Button
                  variant="danger"
                  className="h-auto! min-h-10 w-full justify-start py-2 text-left leading-tight whitespace-normal!"
                  onClick={() => setRemoving(true)}
                >
                  <EyeOff className="size-4 shrink-0" aria-hidden /> Remove from subscriber screens
                </Button>
              </div>
            )}
            {deletable && (
              <div className="border-t border-line p-3">
                <Button
                  variant="danger"
                  className="h-auto! min-h-10 w-full justify-start py-2 text-left leading-tight whitespace-normal!"
                  onClick={() => setDeleting(true)}
                >
                  <Trash2 className="size-4 shrink-0" aria-hidden /> Delete trade
                </Button>
              </div>
            )}
            {!t.deletion && <PublicListing trade={t} />}
            <div className="border-t border-line p-3">
              <Link
                href={`/admin/compose?symbol=${encodeURIComponent(t.symbol)}&direction=${t.direction}${t.option ? '&method=OPTIONS' : ''}`}
                className="inline-flex min-h-9 items-center text-[13px] text-muted underline underline-offset-2 hover:text-text"
              >
                Publish a new signal on {t.symbol}
              </Link>
            </div>
          </Card>
        </aside>
      </div>
      {menu && (
        <Dialog
          open
          sheet
          onOpenChange={(o) => !o && setMenu(false)}
          title="More actions"
          description={`${t.direction} ${tradeName(t)} · ${t.ref}`}
        >
          <div className="flex flex-col gap-4">
            {GROUPS.map((group) => {
              const items = more.filter((p) => p.group === group);
              if (items.length === 0) return null;
              return (
                <section key={group} aria-label={group}>
                  <h3 className="mb-1.5 text-xs font-medium text-muted">{group}</h3>
                  <ul className="flex flex-col gap-1.5">
                    {items.map(({ kind, label, hint, icon: Icon, variant }) => (
                      <li key={kind}>
                        <button
                          type="button"
                          onClick={() => {
                            setMenu(false);
                            open(kind);
                          }}
                          className={clsx(
                            'flex min-h-14 w-full items-start gap-3 rounded-xl border border-line px-3 py-2.5 text-left transition-colors hover:border-line-strong hover:bg-neutral-soft focus-visible:outline-2 focus-visible:outline-text',
                            variant === 'danger' && 'text-stop',
                          )}
                        >
                          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                          <span className="min-w-0">
                            <span className="block text-sm font-medium">{label}</span>
                            <span className="block text-xs text-muted">{hint}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </Dialog>
      )}
      {action && (
        <ActionDialog
          key={action.kind}
          trade={t}
          kind={action.kind}
          targetIndex={action.targetIndex}
          onClose={() => setAction(null)}
        />
      )}
      {sheet && t.stopLoss !== null && (
        <StopLossSheet key={sheet} trade={t} initialMode={sheet} onClose={() => setSheet(null)} />
      )}
      {removing && <RemoveTradesDialog trades={[t]} onClose={() => setRemoving(false)} />}
      {deleting && <DeleteTradesDialog trades={[t]} onClose={() => setDeleting(false)} />}
    </>
  );
}

const EXIT_COLUMNS = ['Exit', 'Portion', 'Price', 'Entry used', 'Move', 'Net', 'When'];

function exitName(c: AdminClosure) {
  return (
    <>
      {c.kind === 'FINAL' ? 'Final' : 'Partial'}
      {c.reason && <span className="text-muted"> · {CLOSE_REASON_LABELS[c.reason]}</span>}
      {c.superseded && <span className="ml-1 no-underline">(corrected)</span>}
    </>
  );
}

/** How the trade went: the figures, then each exit. A table where there is room for it, a list on a phone. */
function ResultCard({
  trade: t,
  aggregate,
}: {
  trade: AdminTradeDetail;
  aggregate: NonNullable<AdminTradeDetail['aggregate']>;
}) {
  const roomy = useMediaQuery('(min-width: 640px)');
  return (
    <Card>
      <CardHeader title="Result" />
      <dl className="grid grid-cols-2 border-t border-line sm:grid-cols-4">
        <Stat label="Closed" value={percent(aggregate.closedFraction)} />
        <Stat label="Average exit" value={aggregate.averageExit ? formatPrice(t, aggregate.averageExit) : 'n/a'} />
        <Stat
          label="Move, weighted by portion"
          value={aggregate.weightedPoints ? signedPoints(aggregate.weightedPoints) : 'Not measured'}
        />
        <Stat
          label="Net result"
          value={aggregate.netPnl ? money(aggregate.netPnl, t.quoteCurrency) : 'None'}
          hint={
            aggregate.netPnl
              ? aggregate.grossPnl
                ? `Gross ${money(aggregate.grossPnl, t.quoteCurrency)}`
                : undefined
              : 'No position recorded'
          }
        />
        {t.returns?.netRoiPct && <Stat label="Net ROI, modelled" value={formatRoi(t.returns.netRoiPct)} />}
      </dl>
      {t.returns && t.returns.gap !== 'NOT_FINISHED' && t.returns.gap !== 'NO_RESULT' && (
        <div className="border-t border-line px-4 pb-3">
          <ReturnsGapNote returns={t.returns} />
          <ReturnsDetails returns={t.returns} precision={t.pricePrecision} currency={t.quoteCurrency} />
        </div>
      )}
      {roomy ? (
        <div className="overflow-x-auto border-t border-line" role="region" aria-label="Exit records" tabIndex={0}>
          <table className="w-full min-w-[560px] text-left text-[13px]">
            <caption className="sr-only">Exit records</caption>
            <thead className="text-xs text-muted">
              <tr>
                {EXIT_COLUMNS.map((h) => (
                  <th key={h} scope="col" className="px-4 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.closures.map((c) => (
                <tr key={c.id} className={clsx('border-t border-line', c.superseded && 'text-subtle line-through')}>
                  <td className="px-4 py-2">{exitName(c)}</td>
                  <td className="num px-4 py-2">{percent(c.fraction, 2)}</td>
                  <td className="num px-4 py-2">{formatPrice(t, c.exitPrice)}</td>
                  <td className="num px-4 py-2">{c.entryPriceUsed ? formatPrice(t, c.entryPriceUsed) : 'n/a'}</td>
                  <td className="num px-4 py-2">{c.points ? signedPoints(c.points) : 'n/a'}</td>
                  <td className="num px-4 py-2">{c.netPnl ? money(c.netPnl, t.quoteCurrency) : 'n/a'}</td>
                  <td className="px-4 py-2 text-muted">{formatDateTime(c.exitedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <section aria-label="Exit records" className="border-t border-line">
          <ul className="divide-y divide-line">
            {t.closures.map((c) => (
              <li key={c.id} className={clsx('px-4 py-3 text-[13px]', c.superseded && 'text-subtle')}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-medium">{exitName(c)}</p>
                  <span className={clsx('num shrink-0', c.superseded && 'line-through')}>{percent(c.fraction, 2)}</span>
                </div>
                <dl className={clsx('mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1.5', c.superseded && 'line-through')}>
                  <ExitFigure label="Price" value={formatPrice(t, c.exitPrice)} />
                  <ExitFigure label="Entry used" value={c.entryPriceUsed ? formatPrice(t, c.entryPriceUsed) : 'n/a'} />
                  <ExitFigure label="Move" value={c.points ? signedPoints(c.points) : 'n/a'} />
                  <ExitFigure label="Net" value={c.netPnl ? money(c.netPnl, t.quoteCurrency) : 'n/a'} />
                </dl>
                <p className="mt-1.5 text-xs text-subtle">{formatDateTime(c.exitedAt)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Card>
  );
}

function ExitFigure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}
