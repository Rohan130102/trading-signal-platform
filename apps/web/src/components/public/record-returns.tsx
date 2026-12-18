'use client';

import {
  type AverageReturn,
  formatRoi,
  type PeriodReturns,
  type PublicTradeRecord,
  RETURNS_DISCLAIMER,
  type ReturnsPeriod,
  type ReturnsSummary,
  signedPoints,
  toDec,
  tradeName,
} from '@signaldesk/domain';
import { clsx } from 'clsx';
import { type ReactNode, useId, useState } from 'react';
import { Segmented } from '@/components/ui';
import { longDate, monthLabel, monthLong, shortDate } from './dates';
import { barPath, niceStep, Swatch, useWidth } from './record-charts';

/*
 * Net returns on the public record: per-trade percentages, averages of them, and totals that add them up as if the
 * same margin went into every trade. Never compounded. Above zero uses --chart-win, below uses --chart-loss (the
 * colour-blind-safe pair the other charts use); text stays in the text colours.
 */

const num = (v: string) => Number(v);
const fillOf = (v: string) => {
  const d = toDec(v);
  return d.greaterThan(0) ? 'var(--chart-win)' : d.lessThan(0) ? 'var(--chart-loss)' : 'var(--chart-even)';
};

function Figure({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <dt className="text-xs font-medium text-muted">{label}</dt>
      <dd className="num mt-0.5 text-[20px] font-semibold leading-tight tracking-tight">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-subtle">{hint}</dd>}
    </div>
  );
}

/** The headline figures after charges, with how many trades they rest on. */
export function ReturnsFigures({ summary, closed }: { summary: ReturnsSummary; closed: number }) {
  const missing = summary.measured - summary.withNetReturn;
  const winRate =
    summary.withNetReturn === 0
      ? null
      : toDec(String(summary.profitable)).div(summary.withNetReturn).times(100).toFixed(1);
  return (
    <section aria-labelledby="returns-title" className="rounded-xl border border-line bg-surface" data-testid="returns">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-3.5">
        <h3 id="returns-title" className="text-sm font-semibold">
          Net return after charges
        </h3>
        <span className="text-xs text-subtle">Modelled from signal prices</span>
      </div>
      {summary.withNetReturn === 0 ? (
        <p className="px-4 pb-4 pt-2 text-sm text-muted">
          No trade in this view has a net return yet. Returns appear once an instrument&rsquo;s leverage and brokerage
          are set, and are never guessed.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 sm:grid-cols-4" aria-label="Net return figures">
            <Figure
              label="Total net ROI"
              value={summary.totalNetRoiPct ? formatRoi(summary.totalNetRoiPct) : '–'}
              hint={`${summary.withNetReturn} ${summary.withNetReturn === 1 ? 'trade' : 'trades'} added up, not compounded`}
            />
            <Figure
              label="Average net ROI"
              value={summary.averageNetRoiPct ? formatRoi(summary.averageNetRoiPct) : '–'}
              hint={`per trade, ${summary.withNetReturn} ${summary.withNetReturn === 1 ? 'trade' : 'trades'}`}
            />
            <Figure
              label="Profitable after charges"
              value={winRate ? `${winRate}%` : '–'}
              hint={`${summary.profitable} of ${summary.withNetReturn}`}
            />
            <Figure
              label="Average profit"
              value={summary.averageProfitPct ? formatRoi(summary.averageProfitPct) : '–'}
              hint={`${summary.profitable} profitable`}
            />
            <Figure
              label="Average loss"
              value={summary.averageLossPct ? formatRoi(summary.averageLossPct) : '–'}
              hint={`${summary.lossMaking} loss-making${summary.breakeven ? `, ${summary.breakeven} breakeven` : ''}`}
            />
            <Figure
              label="Best trade"
              value={summary.best ? formatRoi(summary.best.netRoiPct) : '–'}
              hint={summary.best ? [summary.best.ref, summary.best.symbol].filter(Boolean).join(' · ') : undefined}
            />
            <Figure
              label="Worst trade"
              value={summary.worst ? formatRoi(summary.worst.netRoiPct) : '–'}
              hint={summary.worst ? [summary.worst.ref, summary.worst.symbol].filter(Boolean).join(' · ') : undefined}
            />
            <Figure
              label="Coverage"
              value={`${summary.withNetReturn} of ${closed}`}
              hint={missing > 0 ? `${missing} without a net return` : 'closed trades with one'}
            />
          </dl>
          <p className="border-t border-line px-4 py-3 text-xs text-subtle">
            The total adds up every trade&rsquo;s net return, as if the same margin went into each trade. It is not
            compounded and is not any account&rsquo;s return. Averages are per trade. Profit and loss here are after
            charges, so they can differ from the wins and losses above, which compare exit and entry.{' '}
            {RETURNS_DISCLAIMER}
          </p>
        </>
      )}
    </section>
  );
}

interface Bar {
  key: string;
  value: string;
  label: string;
  tooltip: ReactNode;
  /** A cell for each column of the table view. */
  cells: ReactNode[];
}

/**
 * Bars above and below zero, one per trade or per month, on one percentage scale. Hover or arrow keys show each bar;
 * a table view lists every value.
 */
function SignedBars({
  bars,
  caption,
  columns,
  everyLabel = true,
}: {
  bars: Bar[];
  caption: string;
  columns: string[];
  /** Label positions along the bottom; off for one bar per trade, where the tooltip names each. */
  everyLabel?: boolean;
}) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const [frame, width] = useWidth(720);
  const W = Math.max(280, width);
  const H = W < 480 ? 190 : 220;
  const PAD = { top: 12, right: 12, bottom: everyLabel ? 30 : 14, left: 44 };
  const values = bars.map((b) => num(b.value));
  // Each side of zero only as deep as its own largest bar, on one step, so a small loss beside a large gain does
  // not leave half the chart empty.
  const highest = Math.max(0, ...values);
  const deepest = Math.max(0, ...values.map((v) => -v));
  const step = niceStep(Math.max(1, highest, deepest));
  const upper = highest > 0 || deepest === 0 ? Math.ceil(Math.max(highest, 1) / step) * step : 0;
  const lower = deepest > 0 ? -Math.ceil(deepest / step) * step : 0;
  const plot = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + ((upper - v) / (upper - lower)) * plot;
  const zero = y(0);
  const band = (W - PAD.left - PAD.right) / bars.length;
  const barW = Math.max(2, Math.min(24, band * 0.6));
  const cx = (i: number) => PAD.left + band * (i + 0.5);
  const ticks: number[] = [];
  for (let v = lower; v <= upper; v += step) ticks.push(v);
  const every = Math.ceil(bars.length / Math.max(3, Math.min(7, Math.floor(W / 90))));
  const hovered = active === null ? null : bars[active];
  return (
    <figure className="m-0">
      <figcaption id={id} className="sr-only">
        {caption} The table below lists every value.
      </figcaption>
      <div className="relative" ref={frame}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-labelledby={id}
          tabIndex={0}
          className="block h-auto w-full touch-pan-y rounded"
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') setActive((a) => Math.min(bars.length - 1, (a ?? -1) + 1));
            if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? bars.length) - 1));
            if (e.key === 'Escape') setActive(null);
          }}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y(t)}
                y2={y(t)}
                stroke={t === 0 ? 'var(--line-strong)' : 'var(--line)'}
                strokeWidth="1"
              />
              <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--subtle)" className="num">
                {t > 0 ? `+${t}%` : t < 0 ? `−${Math.abs(t)}%` : '0%'}
              </text>
            </g>
          ))}
          {active !== null && (
            <rect x={cx(active) - band / 2} y={PAD.top} width={band} height={plot} fill="var(--neutral-soft)" rx="4" />
          )}
          {bars.map((b, i) => {
            const v = num(b.value);
            if (v === 0) {
              return (
                <rect key={b.key} x={cx(i) - barW / 2} y={zero - 1} width={barW} height={2} fill={fillOf(b.value)} />
              );
            }
            return (
              <path key={b.key} d={barPath(cx(i), barW, v > 0 ? zero - 1 : zero + 1, y(v))} fill={fillOf(b.value)} />
            );
          })}
          {everyLabel &&
            bars.map((b, i) =>
              i % every === 0 ? (
                <text key={b.key} x={cx(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="var(--subtle)">
                  {b.label}
                </text>
              ) : null,
            )}
          {bars.map((b, i) => (
            <rect
              key={b.key}
              x={cx(i) - band / 2}
              y={PAD.top}
              width={band}
              height={plot}
              fill="transparent"
              onPointerEnter={() => setActive(i)}
            />
          ))}
        </svg>
        {hovered && active !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-40 rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-float"
            style={{
              left: `${(cx(active) / W) * 100}%`,
              transform: active > bars.length / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
            }}
            role="status"
          >
            {hovered.tooltip}
          </div>
        )}
      </div>
      <details className="group mt-2 px-1">
        <summary className="cursor-pointer text-xs font-medium text-muted hover:text-text">Show as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{caption}</caption>
            <thead className="sticky top-0 bg-surface text-xs text-muted">
              <tr>
                {columns.map((c, i) => (
                  <th key={c} scope="col" className={clsx('px-3 py-2 font-medium', i > 0 && 'text-right')}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="num">
              {bars.map((b) => (
                <tr key={b.key} className="border-t border-line">
                  {b.cells.map((cell, i) => (
                    <td key={i} className={clsx('whitespace-nowrap px-3 py-1.5', i === 0 ? 'font-sans' : 'text-right')}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function TooltipRow({ label, value, fill }: { label: string; value: ReactNode; fill?: string }) {
  return (
    <li className="flex items-center gap-1.5">
      {fill && <Swatch fill={fill} />}
      <span className="text-muted">{label}</span>
      <span className="num ml-auto pl-3 font-semibold">{value}</span>
    </li>
  );
}

/** One bar per closed trade with a net return, oldest first. */
export function TradeReturnsChart({ records }: { records: PublicTradeRecord[] }) {
  const trades = records
    .filter((r) => r.returns?.netRoiPct && r.finishedAt)
    .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''));
  if (trades.length < 2) return null;
  const bars: Bar[] = trades.map((r) => {
    const roi = r.returns?.netRoiPct as string;
    return {
      key: `${r.ref}-${r.finishedAt}`,
      value: roi,
      label: shortDate(r.finishedAt as string),
      tooltip: (
        <>
          <p className="font-semibold">
            {tradeName(r)} {r.ref && <span className="num font-normal text-muted">· {r.ref}</span>}
          </p>
          <ul className="mt-1 space-y-0.5">
            <TooltipRow label="Net ROI" value={formatRoi(roi)} fill={fillOf(roi)} />
            {r.weightedPoints && <TooltipRow label="Points" value={signedPoints(r.weightedPoints)} />}
            <TooltipRow label="Closed" value={longDate(r.finishedAt as string)} />
          </ul>
        </>
      ),
      cells: [
        `${r.ref ?? ''} ${tradeName(r)}`.trim(),
        r.weightedPoints ? signedPoints(r.weightedPoints) : '–',
        formatRoi(roi),
        longDate(r.finishedAt as string),
      ],
    };
  });
  return (
    <section aria-labelledby="trade-returns-title" className="rounded-xl border border-line bg-surface p-3 sm:p-4">
      <h3 id="trade-returns-title" className="px-1 pb-2 text-sm font-semibold">
        Net ROI of each trade
      </h3>
      <SignedBars
        bars={bars}
        everyLabel={false}
        caption={`Net return of each of ${bars.length} closed trades, oldest first.`}
        columns={['Trade', 'Points', 'Net ROI', 'Closed']}
      />
    </section>
  );
}

type MonthReturns = { month: string } & PeriodReturns;
type WeekReturns = { week: string } & PeriodReturns;

/**
 * Net ROI month by month or week by week: each bar adds up the trades that closed in it, and the tooltip and table
 * add the average per trade and the running total.
 */
export function PeriodReturnsChart({ months, weeks }: { months: MonthReturns[]; weeks: WeekReturns[] }) {
  const [unit, setUnit] = useState<ReturnsPeriod>(months.length > 1 ? 'month' : 'week');
  if (months.length < 2 && weeks.length < 2) return null;
  const rows =
    unit === 'month'
      ? months.map((m) => ({
          ...m,
          key: m.month,
          short: monthLabel(`${m.month}-01`),
          long: monthLong(`${m.month}-01`),
        }))
      : weeks.map((w) => ({ ...w, key: w.week, short: shortDate(w.week), long: longDate(w.week) }));
  const bars: Bar[] = rows.map((r) => ({
    key: r.key,
    value: r.totalNetRoiPct,
    label: r.short,
    tooltip: (
      <>
        <p className="font-semibold">{unit === 'week' ? `Week of ${r.long}` : r.long}</p>
        <ul className="mt-1 space-y-0.5">
          <TooltipRow label="Total net ROI" value={formatRoi(r.totalNetRoiPct)} fill={fillOf(r.totalNetRoiPct)} />
          <TooltipRow label="Average per trade" value={formatRoi(r.averageNetRoiPct)} />
          <TooltipRow label="Trades" value={r.trades} />
          <TooltipRow label="Running total" value={formatRoi(r.runningTotalNetRoiPct)} />
        </ul>
      </>
    ),
    cells: [
      r.long,
      r.trades,
      formatRoi(r.totalNetRoiPct),
      formatRoi(r.averageNetRoiPct),
      formatRoi(r.runningTotalNetRoiPct),
    ],
  }));
  return (
    <section
      aria-labelledby="period-returns-title"
      className="min-w-0 rounded-xl border border-line bg-surface p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <h3 id="period-returns-title" className="text-sm font-semibold">
          Net ROI {unit === 'month' ? 'month by month' : 'week by week'}
        </h3>
        <Segmented<ReturnsPeriod>
          label="Show net ROI by"
          value={unit}
          onChange={setUnit}
          className="w-52"
          options={[
            { value: 'month', label: 'Monthly' },
            { value: 'week', label: 'Weekly' },
          ]}
        />
      </div>
      <p className="px-1 pb-2 pt-1 text-xs text-subtle">
        Each bar adds up the net ROI of the trades that closed that {unit}
        {unit === 'week' ? ', Monday to Sunday' : ''}, not compounded. A {unit} without one is left out.
      </p>
      <SignedBars
        key={unit}
        bars={bars}
        caption={`Total net return of the trades closed in each of ${bars.length} ${unit}s, oldest first.`}
        columns={[unit === 'month' ? 'Month' : 'Week of', 'Trades', 'Total', 'Average', 'Running total']}
      />
    </section>
  );
}

/** Average net ROI per instrument, each bar from a shared zero line. */
export function InstrumentReturns({ rows }: { rows: AverageReturn[] }) {
  if (rows.length < 2) return null;
  const most = Math.max(...rows.map((r) => Math.abs(num(r.averageNetRoiPct))), 1);
  const anyNegative = rows.some((r) => num(r.averageNetRoiPct) < 0);
  return (
    <section
      aria-labelledby="instrument-returns-title"
      className="min-w-0 rounded-xl border border-line bg-surface p-4"
    >
      <h3 id="instrument-returns-title" className="text-sm font-semibold">
        Average net ROI by instrument
      </h3>
      <ul className="mt-3 flex flex-col gap-2.5">
        {rows.map((r) => {
          const v = num(r.averageNetRoiPct);
          const share = (Math.abs(v) / most) * (anyNegative ? 50 : 100);
          return (
            <li key={r.key} className="grid grid-cols-[minmax(0,6rem)_1fr_8.75rem] items-center gap-3 text-sm">
              <span className="truncate font-medium">{r.key}</span>
              <span
                className="relative h-2.5 rounded-full bg-neutral-soft"
                role="img"
                aria-label={`${r.key}: ${formatRoi(r.averageNetRoiPct)} average over ${r.trades} trades`}
              >
                {anyNegative && <span aria-hidden className="absolute inset-y-[-3px] left-1/2 w-px bg-line-strong" />}
                <span
                  aria-hidden
                  className="absolute inset-y-0 rounded-full"
                  style={{
                    background: fillOf(r.averageNetRoiPct),
                    width: `${Math.max(share, 1)}%`,
                    left: anyNegative ? (v < 0 ? `${50 - share}%` : '50%') : 0,
                  }}
                />
              </span>
              <span className="num text-right">
                <span className="font-semibold">{formatRoi(r.averageNetRoiPct)}</span>
                <span className="ml-1.5 text-xs text-subtle">
                  {r.trades} {r.trades === 1 ? 'trade' : 'trades'}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
