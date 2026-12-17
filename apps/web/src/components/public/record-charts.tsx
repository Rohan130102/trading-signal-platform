'use client';

import {
  formatDateTime,
  formatPoints,
  type InstrumentRunningTotal,
  percent,
  type ResultsTimeline,
  signedPoints,
  toDec,
} from '@signaldesk/domain';
import { clsx } from 'clsx';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { longDate, monthLabel, monthLong, shortDate } from './dates';
import { When } from './when';

/*
 * The charts on the public record. Colours: --chart-win and --chart-loss, a pair validated for colour-blind
 * separation (not the green and red of the app's status colours), and --chart-even, the neutral midpoint, for
 * breakevens. Text always uses the text colours; a colour swatch beside it says which is which. Every chart has a
 * table view or sits beside the full list of trades.
 */

export interface OutcomeCounts {
  wins: number;
  losses: number;
  breakevens: number;
}

/** In this order everywhere: favourable, neutral, unfavourable. */
const OUTCOMES = [
  { key: 'wins', label: 'Wins', fill: 'var(--chart-win)', ink: 'var(--chart-win-ink)' },
  { key: 'breakevens', label: 'Breakeven', fill: 'var(--chart-even)', ink: 'var(--chart-even-ink)' },
  { key: 'losses', label: 'Losses', fill: 'var(--chart-loss)', ink: 'var(--chart-loss-ink)' },
] as const;

/** A share as an exact decimal string, for `percent`. */
export function share(part: number, whole: number): string {
  return whole === 0 ? '0' : toDec(String(part)).div(whole).toFixed(6);
}

export function Swatch({ fill, className }: { fill: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={clsx('inline-block size-2.5 shrink-0 rounded-[3px]', className)}
      style={{ background: fill }}
    />
  );
}

/** Names the parts of an outcome bar, in block order. */
export function OutcomeLegend({ counts, className }: { counts?: OutcomeCounts; className?: string }) {
  return (
    <ul className={clsx('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted', className)}>
      {OUTCOMES.map((o) => (
        <li key={o.key} className="inline-flex items-center gap-1.5">
          <Swatch fill={o.fill} />
          {o.label}
          {counts && <span className="num font-semibold text-text">{counts[o.key]}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * One whole split into wins, breakevens and losses. Tall (28px, each part's share printed inside when it fits) for
 * the headline; thin (8px, no text) in lists. The accessible name gives every part's count and share.
 */
export function OutcomeBar({
  counts,
  label,
  tall = false,
  className,
}: {
  counts: OutcomeCounts;
  label: string;
  tall?: boolean;
  className?: string;
}) {
  const total = counts.wins + counts.losses + counts.breakevens;
  if (total === 0) {
    return (
      <div
        role="img"
        aria-label={`${label}: no results yet`}
        className={clsx('w-full rounded-full bg-neutral-soft', tall ? 'h-7' : 'h-2', className)}
      />
    );
  }
  const name = `${label}: ${OUTCOMES.map((o) => `${o.label.toLowerCase()} ${counts[o.key]} (${percent(share(counts[o.key], total), 0)})`).join(', ')}`;
  return (
    <div role="img" aria-label={name} className={clsx('flex w-full gap-0.5', tall ? 'h-7' : 'h-2', className)}>
      {OUTCOMES.filter((o) => counts[o.key] > 0).map((o) => {
        const n = counts[o.key];
        const pct = percent(share(n, total), 0);
        return (
          <div
            key={o.key}
            title={`${o.label}: ${n} (${pct})`}
            style={{ flexGrow: n, flexBasis: 0, background: o.fill, color: o.ink }}
            className={clsx(
              'flex min-w-[3px] items-center overflow-hidden',
              tall ? 'rounded px-2 text-xs font-semibold' : 'rounded-full',
            )}
          >
            {/* Layout only: a block narrower than about an eighth prints nothing; its share is in the legend's table. */}
            {tall && n / total >= 0.12 && <span className="num whitespace-nowrap">{pct}</span>}
          </div>
        );
      })}
    </div>
  );
}

/* ---------- Results by week or month ---------- */

export function niceStep(max: number): number {
  if (max <= 4) return 1;
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
}

/** A bar from the baseline y0 to y1, square at the baseline and rounded at its data end. */
export function barPath(cx: number, w: number, y0: number, y1: number): string {
  const r = Math.min(4, w / 2, Math.abs(y1 - y0));
  const l = cx - w / 2;
  const rt = cx + w / 2;
  const d = y1 < y0 ? r : -r;
  return `M${l},${y0} V${y1 + d} Q${l},${y1} ${l + r},${y1} H${rt - r} Q${rt},${y1} ${rt},${y1 + d} V${y0} Z`;
}

/**
 * The width a chart has on screen, so it draws at true size and its labels stay readable on a phone. A callback ref,
 * so it follows the element even when the chart appears later (for example after a filter change).
 */
export function useWidth(initial: number) {
  const [width, setWidth] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: Element | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.current.observe(el);
  }, []);
  return [ref, width] as const;
}

/**
 * Wins above the line and losses below it, per week or month, on one scale. Breakevens are neither, so they are
 * not drawn: they are in the tooltip and the table.
 */
export function TimelineChart({ timeline }: { timeline: ResultsTimeline }) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const [frame, width] = useWidth(720);
  const { buckets, granularity } = timeline;
  if (buckets.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted sm:px-5">No results in this view yet.</p>;
  }
  const weekly = granularity === 'WEEK';
  const W = Math.max(280, width);
  const H = W < 480 ? 190 : 210;
  const PAD = { top: 12, right: 12, bottom: 30, left: 36 };
  const most = Math.max(1, ...buckets.map((b) => Math.max(b.wins, b.losses)));
  const step = niceStep(most);
  const top = Math.ceil(most / step) * step;
  const half = (H - PAD.top - PAD.bottom) / 2;
  const zero = PAD.top + half;
  const y = (v: number) => zero - (v / top) * half;
  const band = (W - PAD.left - PAD.right) / buckets.length;
  const barW = Math.max(3, Math.min(24, band * 0.6));
  const cx = (i: number) => PAD.left + band * (i + 0.5);
  const ticks: number[] = [];
  for (let v = step; v <= top; v += step) ticks.push(v);
  // A date about every 90px along the bottom: every few columns, plus the last when it does not crowd the one before.
  const every = Math.ceil(buckets.length / Math.max(3, Math.min(7, Math.floor(W / 90))));
  const lastRegular = Math.floor((buckets.length - 1) / every) * every;
  const labelled = (i: number) =>
    i % every === 0 || (i === buckets.length - 1 && i - lastRegular >= Math.max(2, Math.ceil(every / 2)));
  const label = (start: string) => (weekly ? shortDate(start) : monthLabel(start));
  const longLabel = (start: string) => (weekly ? `Week of ${longDate(start)}` : monthLong(start));
  const hovered = active === null ? null : buckets[active];
  const totals = buckets.reduce(
    (a, b) => ({ wins: a.wins + b.wins, losses: a.losses + b.losses, breakevens: a.breakevens + b.breakevens }),
    { wins: 0, losses: 0, breakevens: 0 },
  );

  return (
    <figure className="m-0">
      <figcaption id={id} className="sr-only">
        Results {weekly ? 'by week' : 'by month'}, {buckets.length} {weekly ? 'weeks' : 'months'} starting{' '}
        {weekly ? `the week of ${longDate(buckets[0]?.start ?? '')}` : monthLong(buckets[0]?.start ?? '')}:{' '}
        {totals.wins} wins, {totals.losses} losses and {totals.breakevens} breakevens. The table below gives every{' '}
        {weekly ? 'week' : 'month'}.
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
            if (e.key === 'ArrowRight') setActive((a) => Math.min(buckets.length - 1, (a ?? -1) + 1));
            if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? buckets.length) - 1));
            if (e.key === 'Escape') setActive(null);
          }}
        >
          {ticks.map((t) => (
            <g key={t}>
              {[t, -t].map((v) => (
                <g key={v}>
                  <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth="1" />
                  <text
                    x={PAD.left - 8}
                    y={y(v) + 4}
                    textAnchor="end"
                    fontSize="11"
                    fill="var(--subtle)"
                    className="num"
                  >
                    {Math.abs(v)}
                  </text>
                </g>
              ))}
            </g>
          ))}
          {active !== null && (
            <rect
              x={cx(active) - band / 2}
              y={PAD.top}
              width={band}
              height={H - PAD.top - PAD.bottom}
              fill="var(--neutral-soft)"
              rx="4"
            />
          )}
          {buckets.map((b, i) => (
            <g key={b.start}>
              {b.wins > 0 && <path d={barPath(cx(i), barW, zero - 1, y(b.wins))} fill="var(--chart-win)" />}
              {b.losses > 0 && <path d={barPath(cx(i), barW, zero + 1, y(-b.losses))} fill="var(--chart-loss)" />}
            </g>
          ))}
          <line x1={PAD.left} x2={W - PAD.right} y1={zero} y2={zero} stroke="var(--line-strong)" strokeWidth="1" />
          {buckets.map((b, i) =>
            labelled(i) ? (
              <text key={b.start} x={cx(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="var(--subtle)">
                {label(b.start)}
              </text>
            ) : null,
          )}
          {/* Hit areas wider than the bars, a whole column each. */}
          {buckets.map((b, i) => (
            <rect
              key={b.start}
              x={cx(i) - band / 2}
              y={PAD.top}
              width={band}
              height={H - PAD.top - PAD.bottom}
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
              transform: active > buckets.length / 2 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
            }}
            role="status"
          >
            <p className="font-semibold">{longLabel(hovered.start)}</p>
            <ul className="mt-1 space-y-0.5">
              {OUTCOMES.map((o) => (
                <li key={o.key} className="flex items-center gap-1.5">
                  <Swatch fill={o.fill} />
                  <span className="text-muted">{o.label}</span>
                  <span className="num ml-auto pl-3 font-semibold">{hovered[o.key]}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <details className="group mt-2 px-1">
        <summary className="cursor-pointer text-xs font-medium text-muted hover:text-text">Show as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Results {weekly ? 'by week' : 'by month'}</caption>
            <thead className="sticky top-0 bg-surface text-xs text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  {weekly ? 'Week of' : 'Month'}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Wins
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Losses
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Breakeven
                </th>
              </tr>
            </thead>
            <tbody className="num">
              {buckets.map((b) => (
                <tr key={b.start} className="border-t border-line">
                  <td className="px-3 py-1.5 font-sans">{weekly ? longDate(b.start) : monthLong(b.start)}</td>
                  <td className="px-3 py-1.5 text-right">{b.wins}</td>
                  <td className="px-3 py-1.5 text-right">{b.losses}</td>
                  <td className="px-3 py-1.5 text-right">{b.breakevens}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/* ---------- Running total per instrument ---------- */

function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) return `${(value / 1000).toFixed(abs >= 10_000 ? 0 : 1)}K`;
  return String(Math.round(value * 100) / 100);
}

function ticksFor(min: number, max: number): number[] {
  if (min === max) return [min];
  const raw = (max - min) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step / 2; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/**
 * One instrument's running total of points. Totals come from the server, added exactly; the chart only places
 * them. Each instrument gets its own chart and scale, because points on different instruments are not comparable.
 */
function InstrumentRunning({ line }: { line: InstrumentRunningTotal }) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const [frame, width] = useWidth(360);
  const points = line.points;
  const last = points[points.length - 1];
  if (!last) return null;
  const W = Math.max(240, width);
  const H = 150;
  const PAD = { top: 10, right: 10, bottom: 22, left: 44 };
  const values = points.map((p) => Number(p.total));
  const ticks = ticksFor(Math.min(0, ...values), Math.max(0, ...values));
  const top = Math.max(...ticks, ...values, 0);
  const bottom = Math.min(...ticks, ...values, 0);
  const x = (i: number) =>
    points.length === 1
      ? (PAD.left + W - PAD.right) / 2
      : PAD.left + (i / (points.length - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - bottom) / (top - bottom || 1)) * (H - PAD.top - PAD.bottom);
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${path} L${x(points.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`;
  const hovered = active === null ? null : points[active];
  const pick = (clientX: number, rect: DOMRect) => {
    const svgX = ((clientX - rect.left) / rect.width) * W;
    const index = Math.round(((svgX - PAD.left) / (W - PAD.left - PAD.right)) * (points.length - 1));
    setActive(Math.max(0, Math.min(points.length - 1, index)));
  };
  const net = toDec(last.total);

  return (
    <li className="rounded-xl border border-line bg-surface p-3 sm:p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="font-semibold">{line.symbol}</h4>
        <p className="text-right">
          <span className="text-[17px] font-semibold">{signedPoints(last.total)}</span>
          <span className="ml-1.5 text-xs text-muted">
            over {points.length} {points.length === 1 ? 'result' : 'results'}
          </span>
        </p>
      </div>
      {points.length === 1 ? (
        <p className="mt-3 text-sm text-muted">
          One result so far, on <When iso={last.at} />. The line starts with the second.
        </p>
      ) : (
        <figure className="m-0 mt-2">
          <figcaption id={id} className="sr-only">
            Running total of points on {line.symbol}: {points.length} results, ending at {signedPoints(last.total)}.
            Every trade is in the list of completed signals.
          </figcaption>
          <div className="relative" ref={frame}>
            <svg
              viewBox={`0 0 ${W} ${H}`}
              role="img"
              aria-labelledby={id}
              tabIndex={0}
              className="block h-auto w-full touch-pan-y"
              onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
              onPointerLeave={() => setActive(null)}
              onBlur={() => setActive(null)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') setActive((a) => Math.min(points.length - 1, (a ?? -1) + 1));
                if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? points.length) - 1));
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
                  <text
                    x={PAD.left - 6}
                    y={y(t) + 4}
                    textAnchor="end"
                    fontSize="11"
                    fill="var(--subtle)"
                    className="num"
                  >
                    {compact(t)}
                  </text>
                </g>
              ))}
              {points.length > 1 && (
                <>
                  <path d={area} fill="var(--text)" opacity="0.06" />
                  <path
                    d={path}
                    fill="none"
                    stroke="var(--text)"
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </>
              )}
              <circle
                cx={x(points.length - 1)}
                cy={y(values[values.length - 1] ?? 0)}
                r="4"
                fill="var(--text)"
                stroke="var(--surface)"
                strokeWidth="2"
              />
              <text x={PAD.left} y={H - 6} fontSize="11" fill="var(--subtle)">
                {shortDate(points[0]?.at ?? last.at)}
              </text>
              {points.length > 1 && (
                <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize="11" fill="var(--subtle)">
                  {shortDate(last.at)}
                </text>
              )}
              {hovered && active !== null && (
                <g>
                  <line
                    x1={x(active)}
                    x2={x(active)}
                    y1={PAD.top}
                    y2={H - PAD.bottom}
                    stroke="var(--line-strong)"
                    strokeWidth="1"
                  />
                  <circle
                    cx={x(active)}
                    cy={y(values[active] ?? 0)}
                    r="4"
                    fill="var(--text)"
                    stroke="var(--surface)"
                    strokeWidth="2"
                  />
                </g>
              )}
            </svg>
            {hovered && active !== null && (
              <div
                className="pointer-events-none absolute top-0 z-10 rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 text-xs shadow-float"
                style={{
                  left: `${(x(active) / W) * 100}%`,
                  transform: active > points.length / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)',
                }}
                role="status"
              >
                <p className="font-semibold">{hovered.ref || 'Not listed'}</p>
                <p className="num">This trade: {signedPoints(hovered.points)}</p>
                <p className="num">Running total: {signedPoints(hovered.total)}</p>
                <p className="text-muted">{formatDateTime(hovered.at)}</p>
              </div>
            )}
          </div>
        </figure>
      )}
      <p className="sr-only">
        Net {net.greaterThanOrEqualTo(0) ? 'gain' : 'loss'} of {formatPoints(net.abs())} points.
      </p>
    </li>
  );
}

export function RunningTotals({ lines }: { lines: InstrumentRunningTotal[] }) {
  const shown = lines.filter((l) => l.points.length > 0);
  if (shown.length === 0) return <p className="text-sm text-muted">No results in this view yet.</p>;
  return (
    <ul className={clsx('grid items-start gap-3', shown.length > 1 && 'md:grid-cols-2')}>
      {shown.map((line) => (
        <InstrumentRunning key={line.symbol} line={line} />
      ))}
    </ul>
  );
}

/* ---------- Breakdowns ---------- */

export interface BreakdownRow extends OutcomeCounts {
  key: string;
  label: ReactNode;
  /** Plain words for the bar's accessible name. */
  name: string;
  winRate: string | null;
  measured: number;
  signals?: number;
}

/** A list of groups, each with its win rate, its split as a thin bar, and its counts. */
export function Breakdown({ title, rows }: { title: string; rows: BreakdownRow[] }) {
  return (
    <section aria-label={title} className="rounded-xl border border-line bg-surface">
      <h4 className="px-4 pb-2 pt-3.5 text-sm font-semibold">{title}</h4>
      <ul>
        {rows.map((r) => (
          <li key={r.key} className="border-t border-line px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-medium">{r.label}</span>
              <span className="shrink-0 text-sm">
                <span className="num font-semibold">{r.winRate ? percent(r.winRate, 0) : '–'}</span>
                <span className="ml-1 text-xs text-muted">win rate</span>
              </span>
            </div>
            <OutcomeBar counts={r} label={r.name} className="mt-2" />
            <p className="mt-1.5 text-xs text-muted">
              {r.wins} won · {r.losses} lost · {r.breakevens} breakeven
              {r.signals !== undefined && r.signals !== r.measured ? ` · ${r.signals} signals` : ''}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
