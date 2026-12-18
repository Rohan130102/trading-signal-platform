'use client';

import {
  canArchiveTrade,
  STATUS_LABELS,
  TRADE_STATUSES,
  type TradeAggregate,
  type TradeStatus,
  type TradeSummary,
  formatPrice,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
  type TradeType,
  type PublishMode,
  TRADE_CATEGORIES,
  TRADE_CATEGORY_LABELS,
  type TradeCategory,
  tradeName,
} from '@signaldesk/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Archive, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import Link from 'next/link';
import { useState } from 'react';
import { ActivateButton } from '@/components/admin/quick-activate';
import { canRemove, RemoveTradesDialog, useRestoreTrades } from '@/components/admin/remove-trades';
import { NetRoi } from '@/components/returns';
import { DirectionBadge, StatusBadge } from '@/components/trade';
import { PositionalBadge, TradeTypeBadge, TrialBadge } from '@/components/trade-extras';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Select,
} from '@/components/ui';
import { api, queryString } from '@/lib/api';
import { formatDateTime, signedPoints } from '@/lib/format';
import { useMe } from '@/lib/session';

interface Result {
  trades: (TradeSummary & { aggregate: TradeAggregate | null; archivedAt: string | null; removedAt: string | null })[];
  total: number;
  page: number;
  pageSize: number;
}

export default function AdminTradesPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<TradeStatus | 'LIVE' | ''>('LIVE');
  const [symbol, setSymbol] = useState('');
  const [tradeType, setTradeType] = useState<TradeType | ''>('');
  const [category, setCategory] = useState<TradeCategory | ''>('');
  const [mode, setMode] = useState<PublishMode | 'ANY'>('ANY');
  const [page, setPage] = useState(1);
  const [archived, setArchived] = useState<'ANY' | 'ARCHIVED' | 'NOT_ARCHIVED'>('ANY');
  const [removed, setRemoved] = useState<'ANY' | 'REMOVED' | 'NOT_REMOVED'>('ANY');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState(false);
  const master = useMe().data?.isMasterAdmin === true;
  const client = useQueryClient();
  const instruments = useQuery({
    queryKey: ['admin', 'instruments'],
    queryFn: () => api.get<{ instruments: { id: string; symbol: string }[] }>('/admin/instruments'),
  });
  const trades = useQuery({
    queryKey: ['admin', 'trades', q, status, symbol, tradeType, category, mode, page, archived, removed],
    queryFn: () =>
      api.get<Result>(
        `/admin/trades${queryString({ q, symbol, tradeType, category, mode, page, pageSize: 25, archived, removed, live: status === 'LIVE' ? 'true' : undefined, status: status === 'LIVE' ? undefined : status })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const filtered = Boolean(q || symbol || tradeType || category || mode !== 'ANY' || status !== '');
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
  const allArchived = chosen.length > 0 && chosen.every((t) => t.archivedAt);
  const allArchivable = chosen.length > 0 && chosen.every((t) => !t.archivedAt && canArchiveTrade(t.status));
  const allRemovable = master && chosen.length > 0 && chosen.every(canRemove);
  const allRemoved = master && chosen.length > 0 && chosen.every((t) => t.removedAt);
  const putBack = useRestoreTrades(() => setSelected(new Set()));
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
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-[2fr_repeat(7,minmax(0,1fr))]">
        <Field label="Search" className="col-span-2 sm:col-span-4 xl:col-span-1">
          {(c) => (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle"
                aria-hidden
              />
              <Input
                {...c}
                type="search"
                className="pl-9"
                placeholder="T-0042, instrument, commentary"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
              />
            </div>
          )}
        </Field>
        <Field label="Type">
          {(c) => (
            <Select
              {...c}
              value={tradeType}
              onChange={(e) => {
                setTradeType(e.target.value as TradeType | '');
                setPage(1);
              }}
            >
              <option value="">All types</option>
              {TRADE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TRADE_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Kind">
          {(c) => (
            <Select
              {...c}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as TradeCategory | '');
                setPage(1);
              }}
            >
              <option value="">Regular and positional</option>
              {TRADE_CATEGORIES.map((k) => (
                <option key={k} value={k}>
                  {TRADE_CATEGORY_LABELS[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Mode">
          {(c) => (
            <Select
              {...c}
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as PublishMode | 'ANY');
                setPage(1);
                setSelected(new Set());
              }}
            >
              <option value="ANY">Live and trial</option>
              <option value="LIVE">Live only</option>
              <option value="TRIAL">Trials only</option>
            </Select>
          )}
        </Field>
        <Field label="State">
          {(c) => (
            <Select
              {...c}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as TradeStatus | 'LIVE' | '');
                setPage(1);
              }}
            >
              <option value="LIVE">Live now</option>
              <option value="">All</option>
              {TRADE_STATUSES.filter((s) => s !== 'DRAFT').map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Instrument">
          {(c) => (
            <Select
              {...c}
              value={symbol}
              onChange={(e) => {
                setSymbol(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All</option>
              {instruments.data?.instruments.map((i) => (
                <option key={i.id}>{i.symbol}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Archive">
          {(c) => (
            <Select
              {...c}
              value={archived}
              onChange={(e) => {
                setArchived(e.target.value as typeof archived);
                setPage(1);
                setSelected(new Set());
              }}
            >
              <option value="ANY">Archived or not</option>
              <option value="NOT_ARCHIVED">Not archived</option>
              <option value="ARCHIVED">Archived</option>
            </Select>
          )}
        </Field>
        <Field label="Subscriber screens">
          {(c) => (
            <Select
              {...c}
              value={removed}
              onChange={(e) => {
                setRemoved(e.target.value as typeof removed);
                setPage(1);
                setSelected(new Set());
              }}
            >
              <option value="ANY">Shown or removed</option>
              <option value="NOT_REMOVED">Shown</option>
              <option value="REMOVED">Removed</option>
            </Select>
          )}
        </Field>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Archive className="size-4 text-muted" aria-hidden />
        <span className="text-muted">Archive finished trades older than</span>
        {[30, 90, 365].map((days) => (
          <Button key={days} size="sm" onClick={() => void archiveOlder(days)}>
            {days === 365 ? '1 year' : `${days} days`}
          </Button>
        ))}
        <span className="text-xs text-subtle">Published trades are never deleted; archived ones stay in History.</span>
      </div>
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
          {!allArchivable && !allArchived && !allRemovable && !allRemoved && (
            <span className="text-sm text-muted">Only finished trades can be archived or removed.</span>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}
      {trades.isPending && <Loading rows={5} label="Loading trades" />}
      {trades.isError && <ErrorState error={trades.error} onRetry={() => void trades.refetch()} />}
      {trades.isSuccess && trades.data.trades.length === 0 && (
        <EmptyState
          icon={<Activity className="size-5" aria-hidden />}
          title={status === 'LIVE' && !q && !symbol ? 'Nothing is live right now' : 'No trades match'}
          action={
            filtered ? (
              <Button
                onClick={() => {
                  setQ('');
                  setSymbol('');
                  setStatus('');
                }}
              >
                Show all trades
              </Button>
            ) : undefined
          }
        />
      )}
      {trades.isSuccess && trades.data.trades.length > 0 && (
        <>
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
                {trades.data.trades.map((t) => (
                  <tr key={t.id} className="border-t border-line transition-colors hover:bg-neutral-soft">
                    <td className="px-4 py-2.5">
                      <input
                        type="checkbox"
                        className="size-5"
                        aria-label={`Select ${t.ref}`}
                        checked={selected.has(t.id)}
                        onChange={(e) =>
                          setSelected((s) => {
                            const next = new Set(s);
                            if (e.target.checked) next.add(t.id);
                            else next.delete(t.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="px-4 py-2.5">
                      <Link
                        href={`/admin/trades/${t.id}`}
                        className="rounded font-semibold underline-offset-2 hover:underline"
                      >
                        {tradeName(t)}
                      </Link>
                      <span className="num ml-2 text-xs text-subtle">{t.ref}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="flex items-center gap-1.5">
                        <DirectionBadge direction={t.direction} />
                        <TradeTypeBadge type={t.tradeType} />
                        <PositionalBadge category={t.category} />
                        <TrialBadge trial={t.publishMode === 'TRIAL'} />
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={t.status} /> {t.archivedAt && <Badge>Archived</Badge>}{' '}
                      {t.removedAt && <Badge tone="stop">Removed from screens</Badge>}
                      {t.status === 'PUBLISHED' && !t.archivedAt && !t.removedAt && (
                        <ActivateButton trade={t} className="mt-1.5 flex" />
                      )}
                    </td>
                    <td className="num px-4 py-2.5">
                      {t.entryType === 'RANGE'
                        ? `${formatPrice(t, t.entryLow)} – ${formatPrice(t, t.entryHigh)}`
                        : formatPrice(t, t.entryLow)}
                    </td>
                    <td className="num px-4 py-2.5 text-stop">
                      {t.stopLoss === null ? <span className="text-subtle">—</span> : formatPrice(t, t.stopLoss)}
                    </td>
                    <td className="num px-4 py-2.5">
                      <span className="flex flex-col gap-0.5">
                        {t.aggregate?.weightedPoints ? (
                          signedPoints(t.aggregate.weightedPoints)
                        ) : (
                          <span className="text-muted">n/a</span>
                        )}
                        <NetRoi returns={t.returns} className="text-xs" />
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-[13px] text-muted">{formatDateTime(t.publishedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <Pagination
            page={trades.data.page}
            pageSize={trades.data.pageSize}
            total={trades.data.total}
            onChange={setPage}
          />
        </>
      )}
      {removing && (
        <RemoveTradesDialog trades={chosen} onClose={() => setRemoving(false)} onDone={() => setSelected(new Set())} />
      )}
    </>
  );
}
