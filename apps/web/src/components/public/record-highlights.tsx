import {
  type PublicPerformanceResponse,
  type PublicTradeRecord,
  percent,
  signedPoints,
  tradeName,
} from '@signaldesk/domain';
import { NetRoi } from '@/components/returns';
import { ArrowRight } from 'lucide-react';
import { DirectionBadge } from '@/components/trade';
import { TradeTypeBadge } from '@/components/trade-extras';
import { OutcomeBar, OutcomeLegend, Swatch } from './record-charts';
import { longDate } from './dates';
import { When } from './when';

/**
 * The record at a glance, beside the introduction: the win rate over every signal with a result, the split into
 * wins, breakevens and losses, and what it rests on. The same figures as the full record below.
 */
export function RecordSnapshot({ data }: { data: PublicPerformanceResponse }) {
  const { results, counts } = data;
  const since = data.measurementPeriod.from;
  return (
    <div className="rounded-2xl border border-line bg-surface p-5 shadow-float sm:p-6" data-testid="record-snapshot">
      <p className="text-sm font-medium text-muted">The record so far · regular trades</p>
      {results.winRate ? (
        <>
          <p className="mt-2 text-[56px] font-semibold leading-none tracking-tight">{percent(results.winRate, 0)}</p>
          <p className="mt-2 text-sm text-muted">
            win rate over all {results.measured} {results.measured === 1 ? 'signal' : 'signals'} with a result
          </p>
          <OutcomeBar counts={results} label="All results" tall className="mt-5" />
          <OutcomeLegend counts={results} className="mt-2" />
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">No signal has a result yet. The first ones appear here as they close.</p>
      )}
      <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-line pt-4">
        <div>
          <dt className="text-xs text-muted">Signals published</dt>
          <dd className="mt-0.5 text-lg font-semibold">{counts.total}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Instruments</dt>
          <dd className="mt-0.5 text-lg font-semibold">{data.instruments.length}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Tracking since</dt>
          <dd className="mt-0.5 text-lg font-semibold">{since ? longDate(since) : '–'}</dd>
        </div>
      </dl>
      <p className="mt-4 text-xs leading-relaxed text-subtle">
        Every signal counts, losses included. Points before costs, not anyone&rsquo;s returns. Past results do not
        indicate future results.
      </p>
    </div>
  );
}

const FILL: Record<string, string> = {
  WIN: 'var(--chart-win)',
  LOSS: 'var(--chart-loss)',
  BREAKEVEN: 'var(--chart-even)',
};
const WORD: Record<string, string> = { WIN: 'Win', LOSS: 'Loss', BREAKEVEN: 'Breakeven' };

/** The newest signals with a result, as they closed: not chosen, just the latest. */
export function LatestResults({ records }: { records: PublicTradeRecord[] }) {
  const latest = records.filter((r) => r.status === 'CLOSED' && r.outcome && r.weightedPoints !== null).slice(0, 4);
  if (latest.length === 0) return null;
  return (
    <section aria-labelledby="latest" className="border-t border-line py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="latest" className="text-xl font-semibold tracking-tight">
            The latest results
          </h2>
          <p className="mt-1 text-sm text-muted">The most recent signals to close, whatever the outcome.</p>
        </div>
        <a href="#performance" className="inline-flex items-center gap-1.5 text-sm font-semibold hover:underline">
          Explore the full record <ArrowRight className="size-4" aria-hidden />
        </a>
      </div>
      {/* Phones: one row that scrolls sideways, so four cards do not fill four screens. */}
      <div
        role="region"
        aria-label="Latest result cards"
        tabIndex={0}
        className="-mx-4 mt-5 overflow-x-auto px-4 pb-2 [scrollbar-width:thin] sm:mx-0 sm:overflow-visible sm:px-0 sm:pb-0"
      >
        <ul className="flex snap-x snap-mandatory gap-3 sm:grid sm:snap-none sm:grid-cols-2 lg:grid-cols-4">
          {latest.map((r) => (
            <li
              key={`${r.ref}-${r.publishedAt}`}
              className="flex w-[80%] max-w-72 shrink-0 snap-start flex-col gap-3 rounded-xl border border-line bg-surface p-4 sm:w-auto sm:max-w-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold">{tradeName(r)}</span>
                {r.direction && <DirectionBadge direction={r.direction} />}
              </div>
              <p className="flex items-center gap-2">
                <Swatch fill={FILL[r.outcome as string] ?? 'var(--chart-even)'} className="size-3" />
                <span className="text-sm text-muted">{WORD[r.outcome as string]}</span>
                <span className="ml-auto flex flex-col items-end">
                  <span className="text-xl font-semibold tracking-tight">
                    {signedPoints(r.weightedPoints as string)}
                  </span>
                  <NetRoi returns={r.returns} className="text-[13px]" />
                </span>
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-muted">
                <span className="num">{r.ref}</span>
                {r.tradeType && <TradeTypeBadge type={r.tradeType} />}
                <span className="num ml-auto">
                  <When iso={r.finishedAt} />
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
