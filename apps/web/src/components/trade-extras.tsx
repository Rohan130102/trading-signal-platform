'use client';

import * as RadixDialog from '@radix-ui/react-dialog';
import {
  currencySymbol,
  type FeedEvent,
  formatPrice,
  type LatestInstruction,
  STOP_CHANGE_LABELS,
  stopHistory,
  TRADE_CATEGORY_LABELS,
  tradeDisclaimer,
  type TradeCategory,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
  type TradeAttachmentView,
  type TradeType,
  TRADING_METHOD_LABELS,
  type TradingMethod,
} from '@signaldesk/domain';
import { clsx } from 'clsx';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Images,
  Info,
  Navigation,
  Siren,
  X,
  ZoomIn,
} from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { formatDateTime, formatFull, formatRelative } from '@/lib/format';

const TYPE_STYLE: Record<TradeType, string> = {
  SCALPING: 'text-scalping border-scalping/45',
  INTRADAY: 'text-intraday border-intraday/45',
  SWING: 'text-swing border-swing/45',
};

/**
 * Scalping, intraday or swing. Outlined and in its own colours, so it never reads as BUY or SELL. Trades from
 * before types existed have none, and show nothing.
 */
export function TradeTypeBadge({ type, className }: { type: TradeType | null | undefined; className?: string }) {
  if (!type) return null;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-[1px] text-[11px] font-semibold uppercase tracking-[0.06em]',
        TYPE_STYLE[type],
        className,
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {TRADE_TYPE_LABELS[type]}
    </span>
  );
}

/**
 * A positional trade ("Big Moves"): a separate kind of opportunity with wider levels and longer holding, shown in
 * gold. It is not a grade and says nothing about how likely the trade is to work.
 */
export function PositionalBadge({
  category,
  className,
}: {
  category: TradeCategory | null | undefined;
  className?: string;
}) {
  if (category !== 'POSITIONAL') return null;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-gold/50 bg-gold-soft px-1.5 py-[1px] text-[11px] font-semibold uppercase tracking-[0.06em] text-gold',
        className,
      )}
    >
      {TRADE_CATEGORY_LABELS.POSITIONAL}
    </span>
  );
}

/** A trial trade, seen by administrators only. Deliberately plain: a dashed outline and one word. */
export function TrialBadge({ trial, className }: { trial: boolean | null | undefined; className?: string }) {
  if (!trial) return null;
  return (
    <span
      title="Trial: only administrators see this trade and get its alerts. It never counts in results."
      className={clsx(
        'inline-flex items-center whitespace-nowrap rounded-md border border-dashed border-line-strong px-1.5 py-[1px] text-[11px] font-semibold uppercase tracking-[0.08em] text-muted',
        className,
      )}
    >
      Trial
    </span>
  );
}

/**
 * The trade disclaimer, folded away: one line until someone taps it. Never opens by itself and never pops up. The
 * text and its version come from one place, so the web and the phone always show the same words.
 */
export function TradeDisclaimer({
  category,
  className,
}: {
  category: TradeCategory | null | undefined;
  className?: string;
}) {
  const d = tradeDisclaimer(category);
  return (
    <details className={clsx('group rounded-lg border border-line text-[13px]', className)}>
      <summary className="flex min-h-11 cursor-pointer list-none select-none items-center gap-2 px-3 text-muted hover:text-text [&::-webkit-details-marker]:hidden">
        <Info className="size-4 shrink-0" aria-hidden />
        {d.title}
        <ChevronDown className="ml-auto size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="flex flex-col gap-2 border-t border-line px-3 py-3 leading-relaxed text-muted">
        {d.paragraphs.map((paragraph) => (
          <p key={paragraph.slice(0, 32)}>{paragraph}</p>
        ))}
        <p className="text-xs text-subtle">Version {d.version}</p>
      </div>
    </details>
  );
}

/** Regular or options trades, or both: one instrument (BTC/USD) can have both. */
export function MethodFilter({
  value,
  onChange,
  className,
}: {
  value: TradingMethod | null;
  onChange: (value: TradingMethod | null) => void;
  className?: string;
}) {
  const options: (TradingMethod | null)[] = [null, 'REGULAR', 'OPTIONS'];
  return (
    <div role="group" aria-label="Trading method" className={clsx('flex flex-wrap gap-1.5', className)}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={option ?? 'ALL'}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option)}
            className={clsx(
              'min-h-9 rounded-full border px-3 text-[13px] font-medium transition-colors',
              selected
                ? 'border-text/70 bg-surface text-text'
                : 'border-line text-muted hover:border-line-strong hover:text-text',
            )}
          >
            {option ? TRADING_METHOD_LABELS[option] : 'Regular and options'}
          </button>
        );
      })}
    </div>
  );
}

/** Regular or positional trades, or both. */
export function CategoryFilter({
  value,
  onChange,
  className,
}: {
  value: TradeCategory | null;
  onChange: (value: TradeCategory | null) => void;
  className?: string;
}) {
  const options: (TradeCategory | null)[] = [null, 'REGULAR', 'POSITIONAL'];
  return (
    <div role="group" aria-label="Kind of trade" className={clsx('flex flex-wrap gap-1.5', className)}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={option ?? 'ALL'}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option)}
            className={clsx(
              'min-h-9 rounded-full border px-3 text-[13px] font-medium transition-colors',
              selected
                ? option === 'POSITIONAL'
                  ? 'border-gold/60 bg-gold-soft text-gold'
                  : 'border-text/70 bg-surface text-text'
                : 'border-line text-muted hover:border-line-strong hover:text-text',
            )}
          >
            {option ? TRADE_CATEGORY_LABELS[option] : 'Regular and positional'}
          </button>
        );
      })}
    </div>
  );
}

/** One row of choices for filtering by trade type. "All" clears it. */
export function TradeTypeFilter({
  value,
  onChange,
  className,
}: {
  value: TradeType | null;
  onChange: (value: TradeType | null) => void;
  className?: string;
}) {
  const options: (TradeType | null)[] = [null, ...TRADE_TYPES];
  return (
    <div role="group" aria-label="Trade type" className={clsx('flex flex-wrap gap-1.5', className)}>
      {options.map((option) => {
        const selected = option === value;
        return (
          <button
            key={option ?? 'ALL'}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option)}
            className={clsx(
              'min-h-9 rounded-full border px-3 text-[13px] font-medium transition-colors',
              selected
                ? option
                  ? clsx('bg-surface', TYPE_STYLE[option])
                  : 'border-text/70 bg-surface text-text'
                : 'border-line text-muted hover:border-line-strong hover:text-text',
            )}
          >
            {option ? TRADE_TYPE_LABELS[option] : 'All types'}
          </button>
        );
      })}
    </div>
  );
}

/** The current instruction in words, shown under the levels until a newer one replaces it. */
export function InstructionNote({ instruction, compact }: { instruction: LatestInstruction; compact?: boolean }) {
  const Icon = instruction.urgent ? Siren : Navigation;
  return (
    <div
      className={clsx(
        'flex gap-2 rounded-lg border',
        instruction.urgent ? 'border-update/35 bg-update-soft' : 'border-gold/30 bg-gold-soft',
        compact ? 'px-2.5 py-2' : 'px-3 py-2.5',
      )}
    >
      <Icon className={clsx('mt-0.5 size-4 shrink-0', instruction.urgent ? 'text-update' : 'text-gold')} aria-hidden />
      <div className="min-w-0">
        <p className={clsx('text-xs font-semibold', instruction.urgent ? 'text-update' : 'text-gold')}>
          {instruction.urgent ? 'Urgent instruction' : 'Trailing instruction'}
          <time dateTime={instruction.at} title={formatFull(instruction.at)} className="ml-2 font-normal text-subtle">
            {formatRelative(instruction.at)}
          </time>
        </p>
        <p className={clsx('whitespace-pre-line text-text', compact ? 'line-clamp-2 text-[13px]' : 'text-sm')}>
          {instruction.message}
        </p>
      </div>
    </div>
  );
}

/**
 * The stop-loss as a member needs it: the current level first and large, the original beside it, when it last
 * changed, the latest instruction, and every change in order on request. These are published levels, not
 * orders at any broker.
 */
export function StopPanel({
  stopLoss,
  originalStopLoss,
  stopUpdatedAt,
  latestInstruction,
  precision,
  quoteCurrency,
  events,
  footnote = 'Published levels for you to act on yourself. No order at any broker is placed or changed.',
}: {
  stopLoss: string | null;
  originalStopLoss: string | null;
  stopUpdatedAt: string | null;
  latestInstruction: LatestInstruction | null;
  precision: number;
  quoteCurrency: string;
  events: FeedEvent[];
  /** The line under the panel. Subscribers are told the levels are theirs to act on; administrators, who sees them. */
  footnote?: string;
}) {
  const [open, setOpen] = useState(false);
  if (stopLoss === null) return null;
  const money = (v: string) => `${currencySymbol(quoteCurrency)}${formatPrice({ pricePrecision: precision }, v)}`;
  const history = stopHistory(events).filter((c) => c.kind !== 'ACTIVATION');
  const moved = originalStopLoss !== null && originalStopLoss !== stopLoss;
  return (
    <section aria-labelledby="stop-heading" className="rounded-xl border border-line bg-bg/60 p-3.5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <h3 id="stop-heading" className="text-xs font-medium text-muted">
            Current stop-loss
          </h3>
          <p className="num text-[26px] font-semibold leading-tight tracking-tight text-stop">{money(stopLoss)}</p>
        </div>
        <dl className="flex gap-6 text-right">
          {moved && (
            <div>
              <dt className="text-xs text-muted">Original</dt>
              <dd className="num text-[15px] text-muted line-through decoration-1">{money(originalStopLoss)}</dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted">Last updated</dt>
            <dd className="text-[13px] text-text">
              {stopUpdatedAt ? (
                <time dateTime={stopUpdatedAt} title={formatFull(stopUpdatedAt)}>
                  {formatRelative(stopUpdatedAt)}
                </time>
              ) : (
                'Not changed'
              )}
            </dd>
          </div>
        </dl>
      </div>
      {latestInstruction && (
        <div className="mt-3">
          <InstructionNote instruction={latestInstruction} />
        </div>
      )}
      {history.length > 0 && (
        <div className="mt-3 border-t border-line pt-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="-mx-1 flex min-h-9 items-center gap-1 rounded px-1 text-[13px] font-medium text-muted hover:text-text"
          >
            <ChevronDown className={clsx('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
            Stop-loss history ({history.length})
          </button>
          {open && (
            <ol className="mt-1 flex flex-col gap-1.5">
              {history.map((change) => (
                <li key={`${change.at}-${change.to}`} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                  <span className="num text-muted">{change.from ? money(change.from) : '—'}</span>
                  <ArrowRight className="size-3 self-center text-subtle" aria-label="changed to" />
                  <span className="num font-semibold">{money(change.to)}</span>
                  <span className="text-subtle">{STOP_CHANGE_LABELS[change.kind]}</span>
                  <time dateTime={change.at} title={formatFull(change.at)} className="ml-auto text-xs text-subtle">
                    {formatDateTime(change.at)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      <p className="mt-2 text-[11px] text-subtle">{footnote}</p>
    </section>
  );
}

const apiPath = (path: string) => `/api/v1${path}`;

/** Thumbnails of a trade's screenshots; each opens the full-screen viewer. Loaded only when scrolled into view. */
export function ScreenshotStrip({ attachments }: { attachments: TradeAttachmentView[] }) {
  const [openAt, setOpenAt] = useState<number | null>(null);
  if (attachments.length === 0) return null;
  return (
    <section aria-labelledby="screens-heading">
      <h2 id="screens-heading" className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-muted">
        <Images className="size-4" aria-hidden /> Charts and screenshots ({attachments.length})
      </h2>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {attachments.map((a, i) => (
          <li key={a.id}>
            <button
              type="button"
              onClick={() => setOpenAt(i)}
              className="group relative block w-full overflow-hidden rounded-lg border border-line bg-bg text-left focus-visible:outline-2"
              style={{ aspectRatio: `${a.thumbWidth} / ${a.thumbHeight}` }}
              aria-label={`Open screenshot ${i + 1}${a.caption ? `: ${a.caption}` : ''}`}
            >
              <img
                src={apiPath(a.thumbUrl)}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                width={a.thumbWidth}
                height={a.thumbHeight}
                className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              />
              <span className="absolute right-1.5 top-1.5 grid size-7 place-items-center rounded-full bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100">
                <ZoomIn className="size-4" aria-hidden />
              </span>
              {a.caption && (
                <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/75 to-transparent px-2 pb-1.5 pt-5 text-xs text-white">
                  {a.caption}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <ScreenshotViewer attachments={attachments} index={openAt} onIndexChange={setOpenAt} />
    </section>
  );
}

interface View {
  scale: number;
  x: number;
  y: number;
}

const START: View = { scale: 1, x: 0, y: 0 };
const MAX_SCALE = 5;

/**
 * Full-screen viewer. Pinch, wheel or double-tap to zoom; drag to look around a zoomed chart; swipe or use the
 * arrow keys to move between screenshots. Captions sit underneath.
 */
export function ScreenshotViewer({
  attachments,
  index,
  onIndexChange,
}: {
  attachments: TradeAttachmentView[];
  index: number | null;
  onIndexChange: (index: number | null) => void;
}) {
  const [view, setView] = useState<View>(START);
  const [loaded, setLoaded] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ distance: number; scale: number; startX: number; startY: number; view: View } | null>(null);
  const lastTap = useRef(0);
  const current = index === null ? null : attachments[index];
  const count = attachments.length;

  useEffect(() => {
    setView(START);
    setLoaded(false);
  }, [index]);

  const go = useCallback(
    (step: number) => {
      if (index === null || count < 2) return;
      onIndexChange((index + step + count) % count);
    },
    [count, index, onIndexChange],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === '+' || e.key === '=') setView((v) => ({ ...v, scale: Math.min(MAX_SCALE, v.scale * 1.4) }));
    else if (e.key === '-') setView((v) => (v.scale / 1.4 <= 1 ? START : { ...v, scale: v.scale / 1.4 }));
    else if (e.key === '0') setView(START);
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const points = [...pointers.current.values()];
    if (points.length === 2) {
      const [a, b] = points as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: view.scale, startX: 0, startY: 0, view };
    } else if (points.length === 1) {
      gesture.current = { distance: 0, scale: view.scale, startX: e.clientX, startY: e.clientY, view };
    }
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const points = [...pointers.current.values()];
    const g = gesture.current;
    if (points.length === 2 && g.distance > 0) {
      const [a, b] = points as [{ x: number; y: number }, { x: number; y: number }];
      const scale = Math.min(MAX_SCALE, Math.max(1, (g.scale * Math.hypot(a.x - b.x, a.y - b.y)) / g.distance));
      setView((v) => (scale === 1 ? START : { ...v, scale }));
    } else if (points.length === 1 && g.view.scale > 1) {
      setView({ scale: g.view.scale, x: g.view.x + (e.clientX - g.startX), y: g.view.y + (e.clientY - g.startY) });
    }
  };

  const onPointerUp = (e: ReactPointerEvent) => {
    const g = gesture.current;
    const wasSingle = pointers.current.size === 1;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) return;
    gesture.current = null;
    if (!g || !wasSingle || g.view.scale > 1) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      go(dx < 0 ? 1 : -1);
      return;
    }
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      const now = Date.now();
      if (now - lastTap.current < 300) {
        setView((v) => (v.scale > 1 ? START : { scale: 2.5, x: 0, y: 0 }));
        lastTap.current = 0;
      } else {
        lastTap.current = now;
      }
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const factor = Math.exp(-e.deltaY / 300);
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(1, v.scale * factor));
      return scale === 1 ? START : { ...v, scale };
    });
  };

  return (
    <RadixDialog.Root open={current != null} onOpenChange={(open) => !open && onIndexChange(null)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black animate-overlay" />
        <RadixDialog.Content
          onKeyDown={onKeyDown}
          className="fixed inset-0 z-50 flex flex-col text-white focus:outline-none"
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between gap-3 px-3 py-2">
            <RadixDialog.Title className="text-sm font-medium text-white/80">
              Screenshot {index === null ? '' : `${index + 1} of ${count}`}
            </RadixDialog.Title>
            <RadixDialog.Close
              aria-label="Close"
              className="grid size-11 place-items-center rounded-full text-white/80 hover:bg-white/10 hover:text-white"
            >
              <X className="size-6" aria-hidden />
            </RadixDialog.Close>
          </div>
          <div
            className="relative min-h-0 flex-1 touch-none select-none overflow-hidden"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={onWheel}
          >
            {current && (
              <>
                {!loaded && (
                  // The thumbnail stands in until the full image arrives.
                  <img
                    src={apiPath(current.thumbUrl)}
                    alt=""
                    draggable={false}
                    className="absolute inset-0 m-auto max-h-full max-w-full object-contain opacity-60 blur-[2px]"
                  />
                )}
                <img
                  key={current.id}
                  src={apiPath(current.url)}
                  alt={current.caption ?? `Screenshot ${(index ?? 0) + 1}`}
                  draggable={false}
                  onLoad={() => setLoaded(true)}
                  className="absolute inset-0 m-auto max-h-full max-w-full object-contain transition-transform duration-75"
                  style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
                />
              </>
            )}
            {count > 1 && (
              <>
                <button
                  type="button"
                  aria-label="Previous screenshot"
                  onClick={() => go(-1)}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute left-2 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70 sm:grid"
                >
                  <ChevronLeft className="size-6" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Next screenshot"
                  onClick={() => go(1)}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute right-2 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white hover:bg-black/70 sm:grid"
                >
                  <ChevronRight className="size-6" aria-hidden />
                </button>
              </>
            )}
          </div>
          <div className="px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 text-center">
            {current?.caption && <p className="mx-auto max-w-2xl text-[15px] leading-relaxed">{current.caption}</p>}
            <p className="mt-1 text-xs text-white/55">
              {count > 1 ? 'Swipe or use the arrow keys for the others. ' : ''}Pinch, scroll or double-tap to zoom.
            </p>
            {count > 1 && (
              <div className="mt-2 flex justify-center gap-1.5" aria-hidden>
                {attachments.map((a, i) => (
                  <span
                    key={a.id}
                    className={clsx('size-1.5 rounded-full', i === index ? 'bg-white' : 'bg-white/30')}
                  />
                ))}
              </div>
            )}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
