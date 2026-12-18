'use client';

import {
  POSITIONAL_RISK_NOTE,
  POSITIONAL_SUBLABEL,
  TITLES,
  type TradeCategory,
  TRADE_TYPE_LABELS,
  type TradeSummary,
  type TradeType,
} from '@signaldesk/domain';
import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import Link from 'next/link';
import { Suspense } from 'react';
import { TradeCard } from '@/components/trade';
import { TradeTypeFilter } from '@/components/trade-extras';
import { PushPrompt } from '@/components/subscriber/push-prompt';
import { buttonClass, EmptyState, ErrorState, Loading, PageHeader, Segmented } from '@/components/ui';
import { api } from '@/lib/api';
import { useUrlFilters } from '@/lib/url-filters';

function Group({ id, title, trades }: { id: string; title: string; trades: TradeSummary[] }) {
  if (trades.length === 0) return null;
  return (
    <section aria-labelledby={id} className="mb-7">
      <h2
        id={id}
        className="mb-2.5 flex items-baseline gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted"
      >
        {title}
        <span className="num font-medium text-subtle">{trades.length}</span>
      </h2>
      <div className="flex flex-col gap-3">
        {trades.map((t) => (
          <TradeCard key={t.id} trade={t} href={`/app/trades/${t.id}`} />
        ))}
      </div>
    </section>
  );
}

function Count({ n }: { n: number }) {
  return n > 0 ? <span className="num text-xs font-medium opacity-70">{n}</span> : null;
}

/**
 * Live trades only: those in progress first, then those still to start. A trade leaves this page the moment it
 * closes and is in History straight away; nothing is listed twice.
 */
const VIEW = { kind: 'REGULAR' as TradeCategory, type: '' as TradeType | '' };

export default function SignalsRoute() {
  return (
    <Suspense fallback={<Loading rows={3} label="Loading signals" />}>
      <SignalsPage />
    </Suspense>
  );
}

function SignalsPage() {
  const active = useQuery({
    queryKey: ['active'],
    queryFn: () => api.get<{ trades: TradeSummary[] }>('/trades/active'),
  });
  // Kept in the address, so opening a trade and coming back shows the same tab and type.
  const [view, setView] = useUrlFilters(VIEW);
  const kind: TradeCategory = view.kind === 'POSITIONAL' ? 'POSITIONAL' : 'REGULAR';
  const type = view.type || null;
  const setKind = (value: TradeCategory) => setView({ kind: value });
  const setType = (value: TradeType | null) => setView({ type: value ?? '' });
  const all = active.data?.trades ?? [];
  // Live trades are few, so the filters work on what is already here and live updates keep flowing in.
  // Positional trades ("Big Moves") have their own tab: a different kind of opportunity, never mixed in.
  const positionalCount = all.filter((t) => t.category === 'POSITIONAL').length;
  const ofKind = all.filter((t) => t.category === kind);
  const trades = type ? ofKind.filter((t) => t.tradeType === type) : ofKind;
  const running = trades.filter((t) => t.status !== 'PUBLISHED');
  const upcoming = trades.filter((t) => t.status === 'PUBLISHED');
  return (
    <>
      <PageHeader title="Signals" />
      <PushPrompt />
      {active.isPending && <Loading rows={3} label="Loading signals" />}
      {active.isError && <ErrorState error={active.error} onRetry={() => void active.refetch()} />}
      {active.isSuccess && (
        <Segmented<TradeCategory>
          label="Kind of trade"
          value={kind}
          onChange={setKind}
          className="mb-3 sm:max-w-sm"
          options={[
            {
              value: 'REGULAR',
              label: (
                <>
                  Signals <Count n={all.length - positionalCount} />
                </>
              ),
            },
            {
              value: 'POSITIONAL',
              label: (
                <>
                  Positional <Count n={positionalCount} />
                </>
              ),
              activeClassName: 'bg-gold-soft text-gold font-semibold',
            },
          ]}
        />
      )}
      {active.isSuccess && kind === 'POSITIONAL' && (
        <p className="mb-4 rounded-lg border border-gold/30 bg-gold-soft px-3 py-2 text-[13px]">
          <span className="font-semibold text-gold">{POSITIONAL_SUBLABEL}.</span> {POSITIONAL_RISK_NOTE}
        </p>
      )}
      {active.isSuccess && ofKind.length > 0 && <TradeTypeFilter value={type} onChange={setType} className="mb-4" />}
      {active.isSuccess && all.length > 0 && ofKind.length === 0 && (
        <EmptyState
          icon={<Activity className="size-5" aria-hidden />}
          title={kind === 'POSITIONAL' ? 'No positional trades right now' : 'No regular trades right now'}
        >
          {kind === 'POSITIONAL'
            ? 'Positional trades appear here when they are published.'
            : 'The live trades now are positional. See the Positional tab.'}
        </EmptyState>
      )}
      {active.isSuccess && ofKind.length > 0 && trades.length === 0 && type && (
        <EmptyState
          icon={<Activity className="size-5" aria-hidden />}
          title={`No live ${TRADE_TYPE_LABELS[type]} trades`}
        >
          Choose All types to see every live trade.
        </EmptyState>
      )}
      {active.isSuccess && all.length === 0 && (
        <EmptyState
          icon={<Activity className="size-5" aria-hidden />}
          title="No Signals Yet"
          action={
            <Link href="/app/history" className={buttonClass('secondary')}>
              See {TITLES.history}
            </Link>
          }
        >
          New signals will appear here.
        </EmptyState>
      )}
      <Group id="running" title={TITLES.active} trades={running} />
      <Group id="upcoming" title={TITLES.upcoming} trades={upcoming} />
    </>
  );
}
