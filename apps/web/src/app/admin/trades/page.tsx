'use client';

import {
  canArchiveTrade,
  formatPrice,
  type InstrumentRow,
  type PublishMode,
  STATUS_LABELS,
  TRADE_CATEGORY_LABELS,
  TRADE_STATUSES,
  TRADE_TYPE_LABELS,
  type TradeAggregate,
  type TradeCategory,
  TRADING_METHOD_LABELS,
  type TradingMethod,
  tradeName,
  type TradeStatus,
  type TradeSummary,
  type TradeType,
} from '@signaldesk/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Activity, Archive, Plus, Search, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { ActivateButton, AwaitingActions } from '@/components/admin/quick-activate';
import { canDelete, DeleteTradesDialog, useRestoreDeleted } from '@/components/admin/delete-trades';
import { canRemove, RemoveTradesDialog, useRestoreTrades } from '@/components/admin/remove-trades';
import { FilterChip } from '@/components/filter-chip';
import { InstrumentPicker } from '@/components/instrument-picker';
import { NetRoi } from '@/components/returns';
import { DirectionBadge, StatusBadge } from '@/components/trade';
import {
  CategoryFilter,
  MethodFilter,
  PositionalBadge,
  TradeTypeBadge,
  TradeTypeFilter,
  TrialBadge,
} from '@/components/trade-extras';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Segmented,
  Select,
} from '@/components/ui';
import { api, queryString } from '@/lib/api';
import { formatDateTime, signedPoints } from '@/lib/format';
import { useMediaQuery } from '@/lib/media';
import { useMe } from '@/lib/session';
import { useUrlFilters } from '@/lib/url-filters';

type Row = TradeSummary & {
  aggregate: TradeAggregate | null;
  archivedAt: string | null;
  removedAt: string | null;
  deletedAt: string | null;
};

interface Result {
  trades: Row[];
  total: number;
  page: number;
  pageSize: number;
}

type StateFilter = TradeStatus | 'LIVE' | 'ALL';
type Mode = PublishMode | 'ANY';
type ArchiveFilter = 'ANY' | 'ARCHIVED' | 'NOT_ARCHIVED';
type ScreensFilter = 'ANY' | 'REMOVED' | 'NOT_REMOVED';
/** Master Admin only: deleted trades are listed on their own, never mixed with the rest. */
type DeletedFilter = 'NOT_DELETED' | 'DELETED';

/** What the list shows on arrival: everything live now. Kept in the address when changed. */
const INITIAL = {
  q: '',
  symbol: '',
  status: 'LIVE' as StateFilter,
  tradeType: '' as TradeType | '',
  category: '' as TradeCategory | '',
  method: '' as TradingMethod | '',
  mode: 'ANY' as Mode,
  archived: 'ANY' as ArchiveFilter,
  removed: 'ANY' as ScreensFilter,
  deleted: 'NOT_DELETED' as DeletedFilter,
  page: '1',
};
const EVERYTHING = { ...INITIAL, status: 'ALL' as StateFilter };

const MODE_LABELS: Record<PublishMode, string> = { LIVE: 'Live only', TRIAL: 'Trials only' };
const ARCHIVE_LABELS: Record<Exclude<ArchiveFilter, 'ANY'>, string> = {
  ARCHIVED: 'Archived',
  NOT_ARCHIVED: 'Not archived',
};
const SCREENS_LABELS: Record<Exclude<ScreensFilter, 'ANY'>, string> = {
  REMOVED: 'Removed from screens',
  NOT_REMOVED: 'Shown on screens',
};

function entryText(t: Row): string {
  return t.entryType === 'RANGE'
    ? `${formatPrice(t, t.entryLow)} – ${formatPrice(t, t.entryHigh)}`
    : formatPrice(t, t.entryLow);
}

function Result({ trade }: { trade: Row }) {
  return (
    <span className="flex flex-col gap-0.5">
      {trade.aggregate?.weightedPoints ? (
        signedPoints(trade.aggregate.weightedPoints)
      ) : (
        <span className="text-muted">n/a</span>
      )}
      <NetRoi returns={trade.returns} className="text-xs" />
    </span>
  );
}

function Marks({ trade }: { trade: Row }) {
  return (
    <>
      {trade.archivedAt && <Badge>Archived</Badge>}
      {trade.deletedAt ? (
        <Badge tone="stop">Deleted</Badge>
      ) : (
        trade.removedAt && <Badge tone="stop">Removed from screens</Badge>
      )}
    </>
  );
}

interface RowProps {
  trade: Row;
  selected: boolean;
  onSelect: (on: boolean) => void;
}

/** On a phone or tablet, one card per trade: the whole card opens it; selecting and activating sit above. */
function TradeCard({ trade: t, selected, onSelect }: RowProps) {
  const awaiting = t.status === 'PUBLISHED' && !t.archivedAt && !t.removedAt;
  return (
    <li
      className={clsx(
        'relative rounded-xl border bg-surface p-3 transition-colors hover:border-line-strong',
        selected ? 'border-text/40' : 'border-line',
      )}
    >
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          className="relative z-10 mt-0.5 size-5 shrink-0"
          aria-label={`Select ${t.ref}`}
          checked={selected}
          onChange={(e) => onSelect(e.target.checked)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <DirectionBadge direction={t.direction} />
            <Link
              href={`/admin/trades/${t.id}`}
              className="min-w-0 font-semibold [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-xl after:content-['']"
            >
              {tradeName(t)}
            </Link>
            <span className="num shrink-0 text-xs text-subtle">{t.ref}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={t.status} />
            <TradeTypeBadge type={t.tradeType} />
            <PositionalBadge category={t.category} />
            <TrialBadge trial={t.publishMode === 'TRIAL'} />
            <Marks trade={t} />
          </div>
        </div>
      </div>
      <dl className="mt-2.5 grid grid-cols-3 gap-2 border-t border-line pt-2.5 text-[13px]">
        <div className="min-w-0">
          <dt className="text-[11px] text-muted">Entry</dt>
          <dd className="num break-words">{entryText(t)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11px] text-muted">Stop-loss</dt>
          <dd className="num text-stop">
            {t.stopLoss === null ? <span className="text-subtle">—</span> : formatPrice(t, t.stopLoss)}
          </dd>
        </div>
        <div className="min-w-0 text-right">
          <dt className="text-[11px] text-muted">Result</dt>
          <dd className="num [&>span]:items-end">
            <Result trade={t} />
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-subtle">
        Published <time dateTime={t.publishedAt}>{formatDateTime(t.publishedAt)}</time>
      </p>
      {awaiting && (
        <div className="relative z-10 mt-2.5">
          <AwaitingActions trade={t} />
        </div>
      )}
    </li>
  );
}

/** On a wide screen, one table row per trade. */
function TradeTableRow({ trade: t, selected, onSelect }: RowProps) {
  return (
    <tr className="border-t border-line transition-colors hover:bg-neutral-soft">
      <td className="px-4 py-2.5">
        <input
          type="checkbox"
          className="size-5"
          aria-label={`Select ${t.ref}`}
          checked={selected}
          onChange={(e) => onSelect(e.target.checked)}
        />
      </td>
      <td className="px-4 py-2.5">
        <Link href={`/admin/trades/${t.id}`} className="rounded font-semibold underline-offset-2 hover:underline">
          {tradeName(t)}
        </Link>
        <span className="num block text-xs text-subtle">{t.ref}</span>
      </td>
      <td className="px-4 py-2.5">
        <span className="flex flex-wrap items-center gap-1.5">
          <DirectionBadge direction={t.direction} />
          <TradeTypeBadge type={t.tradeType} />
          <PositionalBadge category={t.category} />
          <TrialBadge trial={t.publishMode === 'TRIAL'} />
        </span>
      </td>
      <td className="px-4 py-2.5">
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={t.status} />
          <Marks trade={t} />
        </span>
        {t.status === 'PUBLISHED' && !t.archivedAt && !t.removedAt && (
          <ActivateButton trade={t} className="mt-1.5 flex" />
        )}
      </td>
      <td className="num px-4 py-2.5">{entryText(t)}</td>
      <td className="num px-4 py-2.5 text-stop">
        {t.stopLoss === null ? <span className="text-subtle">—</span> : formatPrice(t, t.stopLoss)}
      </td>
      <td className="num px-4 py-2.5">
        <Result trade={t} />
      </td>
      <td className="px-4 py-2.5 text-[13px] text-muted">{formatDateTime(t.publishedAt)}</td>
    </tr>
  );
}

function AdminTradesPage() {
  const [filters, setFilters] = useUrlFilters(INITIAL);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const wide = useMediaQuery('(min-width: 1024px)');
  const master = useMe().data?.isMasterAdmin === true;
  const client = useQueryClient();
  const { q, symbol, status, tradeType, category, method, mode, archived, removed } = filters;
  /** Only the Master Admin can look at deleted trades; the server ignores the filter for anyone else. */
  const deleted: DeletedFilter = master && filters.deleted === 'DELETED' ? 'DELETED' : 'NOT_DELETED';
  const viewingDeleted = deleted === 'DELETED';
  const page = Number(filters.page) || 1;
  /** Any change of filter starts again from page 1, with nothing selected. */
  const update = (patch: Partial<typeof INITIAL>) => {
    setFilters({ ...patch, page: '1' });
    setSelected(new Set());
  };
  const instruments = useQuery({
    queryKey: ['admin', 'instruments'],
    queryFn: () => api.get<{ instruments: InstrumentRow[] }>('/admin/instruments'),
  });
  const trades = useQuery({
    queryKey: [
      'admin',
      'trades',
      q,
      status,
      symbol,
      tradeType,
      category,
      method,
      mode,
      page,
      archived,
      removed,
      deleted,
    ],
    queryFn: () =>
      api.get<Result>(
        `/admin/trades${queryString({
          q,
          symbol,
          tradeType,
          category,
          method,
          mode,
          page,
          pageSize: 25,
          archived,
          removed,
          deleted: viewingDeleted ? deleted : undefined,
          live: status === 'LIVE' ? 'true' : undefined,
          status: status === 'LIVE' || status === 'ALL' ? undefined : status,
        })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const done = (message: string) => {
    toast.success(message);
    setSelected(new Set());
    void client.invalidateQueries({ queryKey: ['admin', 'trades'] });
  };
  const archive = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ archived: number }>('/admin/trade-archive', { tradeIds: ids, expectedCount: ids.length }),
    onSuccess: (r) => done(`${r.archived} archived. They stay in History.`),
    onError: (error: Error) => toast.error(error.message),
  });
  const restore = useMutation({
    mutationFn: (ids: string[]) => api.post<{ restored: number }>('/admin/trade-archive/restore', { tradeIds: ids }),
    onSuccess: (r) => done(`${r.restored} back in the Signals list`),
    onError: (error: Error) => toast.error(error.message),
  });
  const archiveOlder = async (days: number) => {
    const d = new Date(Date.now() - days * 86_400_000);
    const before = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    try {
      const { count } = await api.get<{ count: number }>(`/admin/trade-archive/preview?before=${before}`);
      if (count === 0) return toast.info(`Nothing finished before ${before} to archive`);
      if (
        !window.confirm(
          `Archive ${count} finished trades that closed before ${before}? They leave the Signals list and stay in History. You can restore them.`,
        )
      )
        return;
      const r = await api.post<{ archived: number }>('/admin/trade-archive/before', { before, expectedCount: count });
      done(`${r.archived} archived`);
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  const rows = trades.data?.trades ?? [];
  const chosen = rows.filter((t) => selected.has(t.id));
  const some = chosen.length > 0 && !viewingDeleted;
  const allArchived = some && chosen.every((t) => t.archivedAt);
  const allArchivable = some && chosen.every((t) => !t.archivedAt && canArchiveTrade(t.status));
  const allRemovable = master && some && chosen.every(canRemove);
  const allRemoved = master && some && chosen.every((t) => t.removedAt);
  const allDeletable = master && some && chosen.every(canDelete);
  const allDeleted = master && viewingDeleted && chosen.length > 0 && chosen.every((t) => t.deletedAt);
  const putBack = useRestoreTrades(() => setSelected(new Set()));
  const undelete = useRestoreDeleted(() => setSelected(new Set()));
  const select = (id: string) => (on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // Everything except the search and the instrument lives in the sheet; what is on shows as a chip.
  const chips: { label: string; clear: Partial<typeof INITIAL> }[] = [];
  if (status === 'LIVE') chips.push({ label: 'Live now', clear: { status: 'ALL' } });
  else if (status !== 'ALL') chips.push({ label: STATUS_LABELS[status], clear: { status: 'ALL' } });
  if (mode !== 'ANY') chips.push({ label: MODE_LABELS[mode], clear: { mode: 'ANY' } });
  if (category) chips.push({ label: TRADE_CATEGORY_LABELS[category], clear: { category: '' } });
  if (tradeType) chips.push({ label: TRADE_TYPE_LABELS[tradeType], clear: { tradeType: '' } });
  if (method) chips.push({ label: TRADING_METHOD_LABELS[method], clear: { method: '' } });
  if (archived !== 'ANY') chips.push({ label: ARCHIVE_LABELS[archived], clear: { archived: 'ANY' } });
  if (removed !== 'ANY') chips.push({ label: SCREENS_LABELS[removed], clear: { removed: 'ANY' } });
  if (viewingDeleted) chips.push({ label: 'Deleted trades', clear: { deleted: 'NOT_DELETED' } });
  const atDefaults =
    status === INITIAL.status &&
    mode === INITIAL.mode &&
    !category &&
    !method &&
    !tradeType &&
    archived === INITIAL.archived &&
    removed === INITIAL.removed &&
    !viewingDeleted;
  const showingEverything = !q && !symbol && chips.length === 0;

  return (
    <>
      <PageHeader
        title="Trades"
        action={
          <Link href="/admin/compose" className={buttonClass('primary')}>
            <Plus className="size-4" aria-hidden /> New signal
          </Link>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_16rem]">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle"
            aria-hidden
          />
          <Input
            aria-label="Search"
            className="pl-9"
            type="search"
            placeholder="T-0042, instrument, commentary"
            value={q}
            onChange={(e) => update({ q: e.target.value })}
          />
        </div>
        <div className="flex flex-1 basis-auto gap-2 sm:flex-none">
          <div className="min-w-0 flex-1 [&>div>button]:w-full sm:[&>div>button]:w-auto">
            <InstrumentPicker
              value={symbol}
              onChange={(value) => update({ symbol: value })}
              instruments={(instruments.data?.instruments ?? []).map((i) => ({
                symbol: i.symbol,
                displayName: i.displayName,
                exchange: i.exchange,
                archived: Boolean(i.archivedAt),
              }))}
            />
          </div>
          <Button onClick={() => setSheetOpen(true)} aria-haspopup="dialog" className="shrink-0">
            <SlidersHorizontal className="size-4" aria-hidden />
            Filters
            {chips.length > 0 && (
              <span className="num grid size-5 place-items-center rounded-full bg-text text-[11px] font-bold text-bg">
                {chips.length}
              </span>
            )}
          </Button>
        </div>
      </div>
      {chips.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Filters on">
          {chips.map((chip) => (
            <FilterChip key={chip.label} onRemove={() => update(chip.clear)}>
              {chip.label}
            </FilterChip>
          ))}
        </div>
      )}

      <Dialog
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title="Filters"
        sheet
        footer={
          <>
            <Button
              variant="ghost"
              disabled={atDefaults}
              onClick={() =>
                update({
                  status: INITIAL.status,
                  mode: INITIAL.mode,
                  category: '',
                  method: '',
                  tradeType: '',
                  archived: INITIAL.archived,
                  removed: INITIAL.removed,
                  deleted: INITIAL.deleted,
                })
              }
            >
              Reset
            </Button>
            <Button variant="primary" className="flex-1" onClick={() => setSheetOpen(false)}>
              {trades.data ? `Show ${trades.data.total} trade${trades.data.total === 1 ? '' : 's'}` : 'Done'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="State">
            {(c) => (
              <Select {...c} value={status} onChange={(e) => update({ status: e.target.value as StateFilter })}>
                <option value="LIVE">Live now</option>
                <option value="ALL">All</option>
                {TRADE_STATUSES.filter((s) => s !== 'DRAFT').map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted" aria-hidden>
              Mode
            </p>
            <Segmented<Mode>
              label="Mode"
              value={mode}
              onChange={(value) => update({ mode: value })}
              options={[
                { value: 'ANY', label: 'All' },
                { value: 'LIVE', label: 'Live only' },
                { value: 'TRIAL', label: 'Trials only' },
              ]}
            />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted">Kind</p>
            <CategoryFilter value={category || null} onChange={(v) => update({ category: v ?? '' })} />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted">Type</p>
            <TradeTypeFilter value={tradeType || null} onChange={(v) => update({ tradeType: v ?? '' })} />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted">Method</p>
            <MethodFilter value={method || null} onChange={(v) => update({ method: v ?? '' })} />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted" aria-hidden>
              Archive
            </p>
            <Segmented<ArchiveFilter>
              label="Archive"
              value={archived}
              onChange={(value) => update({ archived: value })}
              options={[
                { value: 'ANY', label: 'Any' },
                { value: 'NOT_ARCHIVED', label: 'Not archived' },
                { value: 'ARCHIVED', label: 'Archived' },
              ]}
            />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted" aria-hidden>
              Subscriber screens
            </p>
            <Segmented<ScreensFilter>
              label="Subscriber screens"
              value={removed}
              onChange={(value) => update({ removed: value })}
              options={[
                { value: 'ANY', label: 'Any' },
                { value: 'NOT_REMOVED', label: 'Shown' },
                { value: 'REMOVED', label: 'Removed' },
              ]}
            />
          </div>
          {master && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-muted" aria-hidden>
                Deleted trades
              </p>
              <Segmented<DeletedFilter>
                label="Deleted trades"
                value={deleted}
                // Deleted trades are all finished, so the view starts from every state, not from "Live now".
                onChange={(value) =>
                  update(value === 'DELETED' ? { deleted: value, status: 'ALL' } : { deleted: value })
                }
                options={[
                  { value: 'NOT_DELETED', label: 'Hidden' },
                  { value: 'DELETED', label: 'Show only these' },
                ]}
              />
              <p className="mt-1.5 text-xs text-muted">Other administrators never see deleted trades.</p>
            </div>
          )}
        </div>
      </Dialog>

      {chosen.length > 0 && (
        <div
          className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2"
          role="region"
          aria-label="Selected trades"
        >
          <span className="text-sm font-semibold">{chosen.length} selected</span>
          {allArchivable && (
            <Button
              size="sm"
              variant="primary"
              loading={archive.isPending}
              onClick={() =>
                window.confirm(`Archive ${chosen.length} finished trade${chosen.length === 1 ? '' : 's'}?`) &&
                archive.mutate(chosen.map((t) => t.id))
              }
            >
              Archive
            </Button>
          )}
          {allArchived && (
            <Button size="sm" loading={restore.isPending} onClick={() => restore.mutate(chosen.map((t) => t.id))}>
              Restore
            </Button>
          )}
          {allRemovable && (
            <Button size="sm" variant="danger" onClick={() => setRemoving(true)}>
              Remove from subscriber screens
            </Button>
          )}
          {allRemoved && (
            <Button size="sm" loading={putBack.isPending} onClick={() => putBack.mutate(chosen.map((t) => t.id))}>
              Put back on screens
            </Button>
          )}
          {allDeletable && (
            <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
              Delete
            </Button>
          )}
          {allDeleted && (
            <Button size="sm" loading={undelete.isPending} onClick={() => undelete.mutate(chosen.map((t) => t.id))}>
              Restore
            </Button>
          )}
          {!allArchivable && !allArchived && !allRemovable && !allRemoved && !allDeleted && (
            <span className="text-sm text-muted">
              {master
                ? 'Only finished trades can be archived, removed or deleted.'
                : 'Only finished trades can be archived or removed.'}
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}
      {trades.isPending && <Loading rows={5} label="Loading trades" />}
      {trades.isError && <ErrorState error={trades.error} onRetry={() => void trades.refetch()} />}
      {trades.isSuccess && rows.length === 0 && (
        <EmptyState
          icon={<Activity className="size-5" aria-hidden />}
          title={
            viewingDeleted
              ? 'No deleted trades match'
              : status === 'LIVE' && !q && !symbol && chips.length === 1
                ? 'Nothing is live right now'
                : 'No trades match'
          }
          action={showingEverything ? undefined : <Button onClick={() => update(EVERYTHING)}>Show all trades</Button>}
        />
      )}
      {trades.isSuccess && rows.length > 0 && (
        <div className={clsx(trades.isPlaceholderData && 'opacity-60 transition-opacity')}>
          {wide ? (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <caption className="sr-only">Trades</caption>
                <thead className="text-xs text-muted">
                  <tr>
                    <th scope="col" className="w-10 px-4 py-2.5">
                      <span className="sr-only">Select</span>
                    </th>
                    {['Trade', 'Direction', 'State', 'Entry', 'Stop-loss', 'Result', 'Published'].map((h) => (
                      <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <TradeTableRow key={t.id} trade={t} selected={selected.has(t.id)} onSelect={select(t.id)} />
                  ))}
                </tbody>
              </table>
            </Card>
          ) : (
            <ul className="grid grid-cols-1 gap-2 md:grid-cols-2" aria-label="Trades">
              {rows.map((t) => (
                <TradeCard key={t.id} trade={t} selected={selected.has(t.id)} onSelect={select(t.id)} />
              ))}
            </ul>
          )}
          <Pagination
            page={trades.data.page}
            pageSize={trades.data.pageSize}
            total={trades.data.total}
            onChange={(p) => setFilters({ page: String(p) })}
          />
        </div>
      )}
      <section aria-labelledby="archive-old" className="mt-6 rounded-xl border border-line px-4 py-3 text-sm sm:px-5">
        <h2 id="archive-old" className="flex items-center gap-2 font-semibold">
          <Archive className="size-4 text-muted" aria-hidden /> Archive old trades
        </h2>
        <p className="mt-0.5 text-[13px] text-muted">
          Finished trades older than this leave the Signals list. Archived trades stay in History and can be restored.
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {[30, 90, 365].map((days) => (
            <Button key={days} size="sm" onClick={() => void archiveOlder(days)}>
              {days === 365 ? 'Older than 1 year' : `Older than ${days} days`}
            </Button>
          ))}
        </div>
      </section>
      {removing && (
        <RemoveTradesDialog trades={chosen} onClose={() => setRemoving(false)} onDone={() => setSelected(new Set())} />
      )}
      {deleting && (
        <DeleteTradesDialog trades={chosen} onClose={() => setDeleting(false)} onDone={() => setSelected(new Set())} />
      )}
    </>
  );
}

export default function AdminTradesRoute() {
  return (
    <Suspense fallback={<Loading rows={5} label="Loading trades" />}>
      <AdminTradesPage />
    </Suspense>
  );
}
