'use client';

import {
  formatPrice,
  formatRoi,
  type PublicOutcome,
  type TradeStatus,
  TRADE_CATEGORY_LABELS,
  TRADE_STATUSES,
  TRADE_TYPE_LABELS,
  STATUS_LABELS,
  type TradeSummary,
  type TradeType,
  type TradeCategory,
  tradeName,
} from '@signaldesk/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { ArrowRight, Eraser, History as HistoryIcon, Search, SlidersHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { InstrumentPicker } from '@/components/instrument-picker';
import { roiTone } from '@/components/returns';
import { DirectionBadge, StatusBadge } from '@/components/trade';
import { CategoryFilter, PositionalBadge, TradeTypeBadge, TradeTypeFilter } from '@/components/trade-extras';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Select,
  Switch,
} from '@/components/ui';
import { api, queryString } from '@/lib/api';
import { formatDateTime, signedPoints } from '@/lib/format';
import { useUrlFilters } from '@/lib/url-filters';

type HistoryTrade = TradeSummary & { outcome: PublicOutcome | null; hidden?: boolean };

interface HistoryResult {
  trades: HistoryTrade[];
  total: number;
  page: number;
  pageSize: number;
}

const INITIAL = {
  q: '',
  symbol: '',
  status: '' as TradeStatus | '',
  tradeType: '' as TradeType | '',
  category: '' as TradeCategory | '',
  from: '',
  to: '',
  view: '' as '' | 'cleared',
  page: '1',
};

/** "1 Dec" for a filter chip. The date is a calendar day, so it is read and written in UTC. */
const dateLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Entry → exit and the points: how a finished trade went, in one line. Open trades show their entry. */
function PriceLine({ trade }: { trade: HistoryTrade }) {
  const entry =
    trade.entryType === 'RANGE'
      ? `${formatPrice(trade, trade.entryLow)} – ${formatPrice(trade, trade.entryHigh)}`
      : formatPrice(trade, trade.outcome?.returns?.entryPrice ?? trade.entryLow);
  const exit = trade.outcome?.averageExit;
  return (
    <p className="num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]">
      <span className="inline-flex items-center gap-1.5 text-muted">
        <span>{entry}</span>
        {exit && (
          <>
            <ArrowRight className="size-3 text-subtle" aria-label="exited at" />
            <span className="text-text">{formatPrice(trade, exit)}</span>
          </>
        )}
      </span>
      {trade.outcome?.weightedPoints && (
        <span className="font-semibold">{signedPoints(trade.outcome.weightedPoints)}</span>
      )}
    </p>
  );
}

function HistoryRow({ trade }: { trade: HistoryTrade }) {
  const roi = trade.outcome?.returns?.netRoiPct ?? null;
  const tone = roiTone(roi);
  return (
    <Link
      href={`/app/trades/${trade.id}`}
      className={clsx(
        'relative block overflow-hidden rounded-xl border border-line bg-surface py-3 pl-[15px] pr-4 transition-colors hover:border-line-strong before:absolute before:inset-y-0 before:left-0 before:w-[3px]',
        trade.direction === 'BUY' ? 'before:bg-buy/70' : 'before:bg-sell/70',
      )}
    >
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <DirectionBadge direction={trade.direction} />
          <span className="font-semibold">{tradeName(trade)}</span>
          <TradeTypeBadge type={trade.tradeType} />
          <PositionalBadge category={trade.category} />
          {trade.hidden && <Badge>Cleared</Badge>}
        </div>
        <span className="shrink-0">
          <StatusBadge status={trade.status} />
        </span>
      </div>
      <div className="mt-1.5 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <PriceLine trade={trade} />
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-subtle">
            <span className="num">{trade.ref}</span>
            <time dateTime={trade.publishedAt}>{formatDateTime(trade.publishedAt)}</time>
          </p>
        </div>
        {roi && (
          <p className="shrink-0 text-right" data-testid="net-roi">
            <span
              className={clsx(
                'num block text-[17px] font-semibold leading-tight',
                tone === 'success' && 'text-success',
                tone === 'stop' && 'text-stop',
              )}
            >
              {formatRoi(roi)}
            </span>
            <span className="block text-[11px] text-muted">net ROI</span>
          </p>
        )}
      </div>
    </Link>
  );
}

/** A filter that is on, with a way to take it off. */
function Chip({ children, onRemove }: { children: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove filter: ${children}`}
      className="inline-flex min-h-8 items-center gap-1 rounded-full border border-line-strong bg-raised pl-3 pr-2 text-[13px] font-medium hover:border-text/50"
    >
      {children}
      <X className="size-3.5 text-muted" aria-hidden />
    </button>
  );
}

function HistoryPage() {
  const [filters, setFilters] = useUrlFilters(INITIAL);
  const [sheetOpen, setSheetOpen] = useState(false);
  const page = Math.max(1, Number(filters.page) || 1);
  const cleared = filters.view === 'cleared';
  const client = useQueryClient();
  const reload = () => {
    void client.invalidateQueries({ queryKey: ['history'] });
    void client.invalidateQueries({ queryKey: ['feed'] });
    void client.invalidateQueries({ queryKey: ['active'] });
  };
  const clear = useMutation({
    mutationFn: () => api.post<{ cleared: number }>('/me/history/clear', { confirm: true }),
    onSuccess: (r) => {
      reload();
      toast.success(
        r.cleared === 0 ? 'Nothing to clear' : `${r.cleared} finished signal${r.cleared === 1 ? '' : 's'} cleared`,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const restore = useMutation({
    mutationFn: () => api.post<{ restored: number }>('/me/history/restore', {}),
    onSuccess: (r) => {
      reload();
      setFilters({ view: '', page: '1' });
      toast.success(`${r.restored} brought back`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const symbols = useQuery({
    queryKey: ['symbols'],
    queryFn: () => api.get<{ symbols: { symbol: string; displayName: string }[] }>('/instruments/symbols'),
    staleTime: 300_000,
  });
  const { view: _view, page: _page, ...search } = filters;
  const history = useQuery({
    queryKey: ['history', search, page, cleared],
    queryFn: () =>
      api.get<HistoryResult>(
        `/trades/history${queryString({ ...search, visibility: cleared ? 'HIDDEN' : 'SHOWN', page, pageSize: 20 })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const update = (patch: Partial<typeof INITIAL>) => setFilters({ ...patch, page: '1' });
  const filtered = Object.values(search).some(Boolean);

  // Everything except the search and the instrument lives in the sheet; what is on shows as a chip.
  const chips: { label: string; clear: Partial<typeof INITIAL> }[] = [];
  if (filters.status) chips.push({ label: STATUS_LABELS[filters.status], clear: { status: '' } });
  if (filters.from) chips.push({ label: `From ${dateLabel(filters.from)}`, clear: { from: '' } });
  if (filters.to) chips.push({ label: `To ${dateLabel(filters.to)}`, clear: { to: '' } });
  if (filters.category) chips.push({ label: TRADE_CATEGORY_LABELS[filters.category], clear: { category: '' } });
  if (filters.tradeType) chips.push({ label: TRADE_TYPE_LABELS[filters.tradeType], clear: { tradeType: '' } });
  const sheetCount = chips.length + (cleared ? 1 : 0);

  return (
    <>
      <PageHeader
        title="History"
        description="Signals from your membership, whatever happened to them. Only you see what you clear."
        action={
          <Button
            loading={clear.isPending}
            onClick={() =>
              window.confirm(
                'Clear finished signals from your history and Signals? Live signals stay. Nothing is deleted, and only your own view changes.',
              ) && clear.mutate()
            }
          >
            <Eraser className="size-4" aria-hidden /> Clear history
          </Button>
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
            placeholder="Search T-0042, XAU…"
            value={filters.q}
            onChange={(e) => update({ q: e.target.value })}
          />
        </div>
        <div className="flex flex-1 basis-auto gap-2 sm:flex-none">
          <div className="min-w-0 flex-1 [&>div>button]:w-full sm:[&>div>button]:w-auto">
            <InstrumentPicker
              value={filters.symbol}
              onChange={(symbol) => update({ symbol })}
              instruments={symbols.data?.symbols ?? []}
            />
          </div>
          <Button onClick={() => setSheetOpen(true)} aria-haspopup="dialog" className="shrink-0">
            <SlidersHorizontal className="size-4" aria-hidden />
            Filters
            {sheetCount > 0 && (
              <span className="num grid size-5 place-items-center rounded-full bg-text text-[11px] font-bold text-bg">
                {sheetCount}
              </span>
            )}
          </Button>
        </div>
      </div>
      {(chips.length > 0 || cleared) && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Filters on">
          {cleared && <Chip onRemove={() => update({ view: '' })}>Cleared or hidden</Chip>}
          {chips.map((chip) => (
            <Chip key={chip.label} onRemove={() => update(chip.clear)}>
              {chip.label}
            </Chip>
          ))}
        </div>
      )}
      {cleared && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-muted">
          <span>Showing only the signals you cleared or hid.</span>
          <Button size="sm" loading={restore.isPending} onClick={() => restore.mutate()}>
            Bring them all back
          </Button>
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
              disabled={sheetCount === 0}
              onClick={() => update({ status: '', from: '', to: '', category: '', tradeType: '', view: '' })}
            >
              Reset
            </Button>
            <Button variant="primary" className="flex-1" onClick={() => setSheetOpen(false)}>
              {history.data ? `Show ${history.data.total} signal${history.data.total === 1 ? '' : 's'}` : 'Done'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="State">
            {(c) => (
              <Select
                {...c}
                value={filters.status}
                onChange={(e) => update({ status: e.target.value as TradeStatus | '' })}
              >
                <option value="">All</option>
                {TRADE_STATUSES.filter((s) => s !== 'DRAFT').map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              {(c) => (
                <Input {...c} type="date" value={filters.from} onChange={(e) => update({ from: e.target.value })} />
              )}
            </Field>
            <Field label="To">
              {(c) => <Input {...c} type="date" value={filters.to} onChange={(e) => update({ to: e.target.value })} />}
            </Field>
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted">Kind</p>
            <CategoryFilter value={filters.category || null} onChange={(v) => update({ category: v ?? '' })} />
          </div>
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted">Type</p>
            <TradeTypeFilter value={filters.tradeType || null} onChange={(v) => update({ tradeType: v ?? '' })} />
          </div>
          <div className="rounded-lg border border-line px-3">
            <Switch
              label="Show only what I cleared or hid"
              checked={cleared}
              onChange={(v) => update({ view: v ? 'cleared' : '' })}
            />
          </div>
        </div>
      </Dialog>

      {history.isPending && <Loading rows={5} label="Loading history" />}
      {history.isError && <ErrorState error={history.error} onRetry={() => void history.refetch()} />}
      {history.isSuccess && history.data.trades.length === 0 && (
        <EmptyState
          icon={<HistoryIcon className="size-5" aria-hidden />}
          title={filtered ? 'Nothing matches those filters' : cleared ? 'Nothing cleared or hidden' : 'No history yet'}
          action={
            filtered ? (
              <Button onClick={() => update({ ...INITIAL, view: filters.view })}>Clear filters</Button>
            ) : undefined
          }
        >
          {filtered
            ? 'Try fewer filters or a wider date range.'
            : cleared
              ? 'Signals you clear or hide are listed here.'
              : 'Finished signals will appear here.'}
        </EmptyState>
      )}
      {history.isSuccess && history.data.trades.length > 0 && (
        <>
          <ul className={clsx('flex flex-col gap-2', history.isPlaceholderData && 'opacity-60 transition-opacity')}>
            {history.data.trades.map((t) => (
              <li key={t.id}>
                <HistoryRow trade={t} />
              </li>
            ))}
          </ul>
          <Pagination
            page={history.data.page}
            pageSize={history.data.pageSize}
            total={history.data.total}
            onChange={(p) => setFilters({ page: String(p) })}
          />
        </>
      )}
    </>
  );
}

export default function HistoryRoute() {
  return (
    <Suspense fallback={<Loading rows={5} label="Loading history" />}>
      <HistoryPage />
    </Suspense>
  );
}
