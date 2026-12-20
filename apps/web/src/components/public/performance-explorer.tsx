'use client';

import {
  INSTRUMENT_TYPE_LABELS,
  type InstrumentType,
  isOptionType,
  POSITIONAL_RISK_NOTE,
  POSITIONAL_SUBLABEL,
  type PublicPerformanceResponse,
  type TradeCategory,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
} from '@signaldesk/domain';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Check, Link2, RotateCcw } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button, ErrorState, Field, Input, Loading, Segmented, Select } from '@/components/ui';
import { api, queryString } from '@/lib/api';
import { percent, signedPoints } from '@/lib/format';
import { Breakdown, type BreakdownRow, OutcomeBar, OutcomeLegend, RunningTotals, TimelineChart } from './record-charts';
import {
  apiQuery,
  DEFAULT_FILTERS,
  describeFilters,
  isFiltered,
  type Period,
  PERIODS,
  type RecordFilters,
  writeFilters,
} from './record-filters';
import { RecordList } from './record-list';
import { InstrumentReturns, PeriodReturnsChart, ReturnsFigures, TradeReturnsChart } from './record-returns';
import { longDate } from './dates';
import { When } from './when';

/** The current address with these filters, keeping everything else. */
function addressFor(f: RecordFilters): string {
  const s = writeFilters(new URLSearchParams(window.location.search), f).toString();
  return `${window.location.pathname}${s ? `?${s}` : ''}${window.location.hash}`;
}

const load = (f: RecordFilters) => api.get<PublicPerformanceResponse>(`/public/performance${queryString(apiQuery(f))}`);

/**
 * Regular and positional trades, each with its own record, figures, charts and filters. Positional trades are a
 * different kind of opportunity, so they are never added into the regular figures, and the other way round. The
 * filters live in the page address, so any view can be shared as a link.
 */
export function PerformanceTabs({
  initial,
  initialFilters = DEFAULT_FILTERS,
}: {
  initial: PublicPerformanceResponse;
  initialFilters?: RecordFilters;
}) {
  const [filters, setFilters] = useState<RecordFilters>(initialFilters);
  useEffect(() => {
    const next = addressFor(filters);
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(null, '', next);
    }
  }, [filters]);

  return (
    <div className="flex flex-col gap-4">
      <Segmented<TradeCategory>
        label="Record shown"
        value={filters.category}
        // A record of its own: switching never carries one record's filters into the other.
        onChange={(category) => setFilters({ ...DEFAULT_FILTERS, category })}
        className="sm:max-w-sm"
        options={[
          { value: 'REGULAR', label: 'Regular trades' },
          {
            value: 'POSITIONAL',
            label: 'Positional trades',
            activeClassName: 'bg-gold-soft text-gold font-semibold',
          },
        ]}
      />
      {filters.category === 'POSITIONAL' && (
        <p className="max-w-3xl text-sm text-muted">
          <span className="font-semibold text-gold">{POSITIONAL_SUBLABEL}.</span> Positional trades allow wider
          stop-losses and longer holds, and are measured on their own. {POSITIONAL_RISK_NOTE}
        </p>
      )}
      <PerformanceExplorer
        key={filters.category}
        filters={filters}
        onChange={setFilters}
        initial={filters.category === 'REGULAR' ? initial : undefined}
      />
    </div>
  );
}

function CopyLink() {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(window.location.href)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => undefined);
      }}
    >
      {copied ? <Check className="size-4" aria-hidden /> : <Link2 className="size-4" aria-hidden />}
      <span aria-live="polite">{copied ? 'Link copied' : 'Copy link to this view'}</span>
    </Button>
  );
}

function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="mt-0.5 text-[22px] font-semibold leading-tight tracking-tight">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-subtle">{hint}</dd>}
    </div>
  );
}

/**
 * The public record of completed signals: the same trades and the same calculation as the desk's own dashboard,
 * without prices or position sizes. Points appear per instrument, never added across instruments.
 */
export function PerformanceExplorer({
  filters,
  onChange,
  initial,
}: {
  filters: RecordFilters;
  onChange: (f: RecordFilters) => void;
  initial?: PublicPerformanceResponse;
}) {
  const unfiltered = { ...DEFAULT_FILTERS, category: filters.category };
  const filtered = isFiltered(filters);
  // The unfiltered record, for the list of instruments; the same cache entry as the main query with no filters.
  const base = useQuery({
    queryKey: ['public', 'performance', apiQuery(unfiltered)],
    queryFn: () => load(unfiltered),
    initialData: initial,
  });
  const query = useQuery({
    queryKey: ['public', 'performance', apiQuery(filters)],
    queryFn: () => load(filters),
    initialData: filtered ? undefined : initial,
    placeholderData: keepPreviousData,
  });
  const data = query.data ?? (filtered ? undefined : base.data);
  const set = (patch: Partial<RecordFilters>) => onChange({ ...filters, ...patch });

  if (!data) {
    return query.isError ? (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Loading rows={3} label="Loading the record" />
    );
  }
  if (!filtered && data.counts.total === 0) {
    return (
      <p className="text-sm text-muted">
        {filters.category === 'POSITIONAL'
          ? 'No positional trades have been published yet. They will appear here, on their own, as they finish.'
          : 'No signals have been published yet.'}
      </p>
    );
  }

  const symbols = (base.data ?? data).instruments.map((i) => i.symbol);
  // Types appear once an administrator has set up instruments of that type and published on them; never before.
  const types = [...(base.data ?? data).instrumentTypes] as InstrumentType[];
  if (filters.instrumentType && !types.includes(filters.instrumentType)) types.push(filters.instrumentType);
  const optionsView = isOptionType(filters.instrumentType) || filters.method === 'OPTIONS';
  // Shown once the record has both regular and options trades.
  const methods = (base.data ?? data).methods ?? [];
  if (filters.symbol && !symbols.includes(filters.symbol)) symbols.push(filters.symbol);
  const single = data.instruments.length === 1 ? data.instruments[0] : undefined;
  const notEntered = data.counts.cancelled;
  // Absent only for a moment while the server and the page are on different releases.
  const weeks = data.weeklyReturns ?? [];
  const periods = data.monthlyReturns.length > 1 || weeks.length > 1;
  const instrumentRows: BreakdownRow[] = data.instruments.map((i) => ({
    key: i.symbol,
    label: i.symbol,
    name: `${i.symbol} results`,
    ...i,
  }));
  const directionRows: BreakdownRow[] = data.byDirection.map((g) => ({
    ...g,
    key: g.key ?? 'none',
    label: g.key === 'SELL' ? 'Sell signals' : 'Buy signals',
    name: `${g.key === 'SELL' ? 'Sell' : 'Buy'} signal results`,
  }));
  const typeRows: BreakdownRow[] = data.byTradeType.map((g) => {
    const label = g.key ? TRADE_TYPE_LABELS[g.key as keyof typeof TRADE_TYPE_LABELS] : 'Before trade types';
    return { ...g, key: g.key ?? 'none', label, name: `${label} results` };
  });
  const breakdowns = [
    { title: 'By instrument', rows: instrumentRows },
    { title: 'Buy or sell', rows: directionRows },
    { title: 'By trade type', rows: typeRows },
  ].filter((b) => b.rows.length > 1);

  return (
    <div className="flex flex-col gap-5">
      {/* One row of filters above everything they scope, date range first. */}
      <div
        role="group"
        aria-label="Filters"
        className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:flex lg:flex-wrap lg:items-end"
      >
        <Field label="Published" className="lg:w-36">
          {(c) => (
            <Select
              {...c}
              value={filters.period}
              onChange={(e) => set({ period: e.target.value as Period, from: '', to: '' })}
            >
              {PERIODS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.value === 'CUSTOM' ? 'Choose dates' : p.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {filters.period === 'CUSTOM' && (
          <>
            <Field label="From" className="lg:w-40">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={filters.from}
                  max={filters.to || undefined}
                  onChange={(e) => set({ from: e.target.value })}
                />
              )}
            </Field>
            <Field label="To" className="lg:w-40">
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={filters.to}
                  min={filters.from || undefined}
                  onChange={(e) => set({ to: e.target.value })}
                />
              )}
            </Field>
          </>
        )}
        <Field label="Instrument" className="lg:w-40">
          {(c) => (
            <Select {...c} value={filters.symbol} onChange={(e) => set({ symbol: e.target.value })}>
              <option value="">All</option>
              {symbols.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          )}
        </Field>
        {types.length > 1 && (
          <Field label="Kind of instrument" className="lg:w-44">
            {(c) => (
              <Select
                {...c}
                value={filters.instrumentType}
                onChange={(e) => set({ instrumentType: e.target.value as RecordFilters['instrumentType'] })}
              >
                <option value="">All kinds</option>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {INSTRUMENT_TYPE_LABELS[t] ?? t}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {(methods.length > 1 || filters.method) && (
          <Field label="Method" className="lg:w-36">
            {(c) => (
              <Select
                {...c}
                value={filters.method}
                onChange={(e) => set({ method: e.target.value as RecordFilters['method'] })}
              >
                <option value="">Regular and options</option>
                <option value="REGULAR">Regular</option>
                <option value="OPTIONS">Options</option>
              </Select>
            )}
          </Field>
        )}
        <Field label="Trade type" className="lg:w-36">
          {(c) => (
            <Select
              {...c}
              value={filters.tradeType}
              onChange={(e) => set({ tradeType: e.target.value as RecordFilters['tradeType'] })}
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
        <Field label="Side" className="lg:w-40">
          {(c) => (
            <Select
              {...c}
              value={filters.direction}
              onChange={(e) => set({ direction: e.target.value as RecordFilters['direction'] })}
            >
              <option value="">Buy and sell</option>
              <option value="BUY">{optionsView ? 'Options buying' : 'Buy only'}</option>
              <option value="SELL">{optionsView ? 'Options selling' : 'Sell only'}</option>
            </Select>
          )}
        </Field>
        <div className="col-span-2 flex items-center gap-1 sm:col-span-4 lg:ml-auto">
          {filtered && (
            <Button size="sm" variant="ghost" onClick={() => onChange(unfiltered)}>
              <RotateCcw className="size-4" aria-hidden />
              Reset
            </Button>
          )}
          <CopyLink />
        </div>
      </div>

      {/* While new figures load, the previous ones stay, dimmed: nothing jumps. */}
      <div
        className={clsx('flex flex-col gap-5 transition-opacity', query.isFetching && 'opacity-60')}
        aria-busy={query.isFetching}
      >
        <p className="text-sm text-muted" data-testid="record-scope">
          <span className="font-medium text-text">{describeFilters(filters, longDate)}.</span> {data.counts.total}{' '}
          {data.counts.total === 1 ? 'signal' : 'signals'}, {data.results.measured} with a result.
        </p>

        {data.counts.total === 0 ? (
          <div className="rounded-xl border border-line bg-surface px-4 py-8 text-center">
            <p className="text-sm text-muted">No signals match these filters.</p>
            <Button size="sm" className="mt-3" onClick={() => onChange(unfiltered)}>
              Show the whole record
            </Button>
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-line bg-surface">
              <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Figures for this view">
                <Kpi
                  label="Win rate"
                  value={data.results.winRate ? percent(data.results.winRate) : '–'}
                  hint={`of ${data.results.measured} ${data.results.measured === 1 ? 'result' : 'results'}`}
                />
                <Kpi label="Wins" value={data.results.wins} />
                <Kpi label="Losses" value={data.results.losses} />
                <Kpi label="Breakeven" value={data.results.breakevens} />
                {single ? (
                  <>
                    <Kpi
                      label="Net points"
                      value={single.netPoints === null ? '–' : signedPoints(single.netPoints)}
                      hint={single.symbol}
                    />
                    <Kpi
                      label="Average result"
                      value={single.averagePoints === null ? '–' : signedPoints(single.averagePoints)}
                      hint="per trade with a result"
                    />
                  </>
                ) : (
                  <>
                    <Kpi label="Signals" value={data.counts.total} hint={`${data.counts.closed} closed`} />
                    <Kpi label="Not entered" value={notEntered} hint="cancelled before entry" />
                  </>
                )}
              </dl>
              <div className="border-t border-line px-4 py-3.5">
                <OutcomeBar counts={data.results} label="Results in this view" tall />
                <OutcomeLegend counts={data.results} className="mt-2" />
              </div>
            </div>

            <ReturnsFigures summary={data.returns} closed={data.counts.closed} />

            <section aria-labelledby="timeline-title" className="rounded-xl border border-line bg-surface p-3 sm:p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2 px-1 pb-2">
                <h3 id="timeline-title" className="text-sm font-semibold">
                  Results {data.timeline.granularity === 'WEEK' ? 'week by week' : 'month by month'}
                </h3>
                <ul className="flex items-center gap-4 text-xs text-muted">
                  <li className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: 'var(--chart-win)' }} />
                    Wins, above the line
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: 'var(--chart-loss)' }} />
                    Losses, below
                  </li>
                </ul>
              </div>
              <TimelineChart timeline={data.timeline} />
              {data.results.breakevens > 0 && (
                <p className="mt-1 px-1 text-xs text-subtle">
                  Breakevens are neither, so they are not drawn: they are in each column&rsquo;s details and the table.
                </p>
              )}
            </section>

            <TradeReturnsChart records={data.records} />
            {(periods || data.returnsByInstrument.length > 1) && (
              <div className={clsx('grid gap-3', periods && data.returnsByInstrument.length > 1 && 'lg:grid-cols-2')}>
                <PeriodReturnsChart months={data.monthlyReturns} weeks={weeks} />
                <InstrumentReturns rows={data.returnsByInstrument} />
              </div>
            )}

            {data.runningByInstrument.some((l) => l.points.length > 0) && (
              <section aria-labelledby="running-title">
                <h3 id="running-title" className="text-sm font-semibold">
                  Running total of points
                </h3>
                <p className="mb-3 mt-0.5 text-[13px] text-muted">
                  Each instrument on its own scale: a point on one instrument is not worth a point on another, so they
                  are never added together.
                </p>
                <RunningTotals lines={data.runningByInstrument} />
              </section>
            )}

            {breakdowns.length > 0 && (
              <section aria-labelledby="breakdown-title">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h3 id="breakdown-title" className="text-sm font-semibold">
                    Where the results come from
                  </h3>
                  <OutcomeLegend />
                </div>
                <div className={clsx('grid gap-3', breakdowns.length > 1 && 'md:grid-cols-2 xl:grid-cols-3')}>
                  {breakdowns.map((b) => (
                    <Breakdown key={b.title} title={b.title} rows={b.rows} />
                  ))}
                </div>
              </section>
            )}

            <RecordList key={JSON.stringify(apiQuery(filters))} records={data.records} />
          </>
        )}
      </div>

      <p className="text-[13px] text-muted">
        {data.dataResetAt ? (
          <>
            The record starts on <When iso={data.dataResetAt} />.{' '}
          </>
        ) : null}
        Reviewed for {data.disclosures.approval.jurisdiction}, reference {data.disclosures.approval.documentReference}.
      </p>
    </div>
  );
}
