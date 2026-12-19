import {
  currencySymbol,
  type Direction,
  formatExpiry,
  type OptionContract,
  optionStrategyLabel,
  explainReturns,
  formatRoi,
  RETURNS_DISCLAIMER,
  RETURNS_GAP_TEXT,
  toDec,
  type TradeReturns,
} from '@signaldesk/domain';
import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';

/** The tone of a net return: profit green, loss red, nothing for breakeven. */
export function roiTone(value: string | null | undefined): 'success' | 'stop' | undefined {
  if (!value) return undefined;
  const d = toDec(value);
  return d.greaterThan(0) ? 'success' : d.lessThan(0) ? 'stop' : undefined;
}

/** The net return as a row's headline: large, coloured by its sign, "net ROI" under it. Nothing when there is none. */
export function RoiHeadline({ value, className }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  const tone = roiTone(value);
  return (
    <p className={clsx('shrink-0 text-right', className)} data-testid="net-roi">
      <span
        className={clsx(
          'num block text-[17px] font-semibold leading-tight',
          tone === 'success' && 'text-success',
          tone === 'stop' && 'text-stop',
        )}
      >
        {formatRoi(value)}
      </span>
      <span className="block text-[11px] text-muted">net ROI</span>
    </p>
  );
}

/** "+56.10% net ROI", or nothing when the trade has no net return. */
export function NetRoi({ returns, className }: { returns: TradeReturns | null | undefined; className?: string }) {
  if (!returns?.netRoiPct) return null;
  const tone = roiTone(returns.netRoiPct);
  return (
    <span
      className={clsx(
        'num whitespace-nowrap font-semibold',
        tone === 'success' && 'text-success',
        tone === 'stop' && 'text-stop',
        className,
      )}
      data-testid="net-roi"
    >
      {formatRoi(returns.netRoiPct)}
      <span className="ml-1 text-xs font-medium text-muted">net ROI</span>
    </span>
  );
}

/** "How this return is calculated": closed until asked for, with every step and the assumptions. */
export function ReturnsDetails({
  returns,
  precision,
  currency,
  open,
}: {
  returns: TradeReturns;
  precision: number;
  currency: string;
  /** Start opened, where the reader has already asked for the details. */
  open?: boolean;
}) {
  const { lines, notes } = explainReturns(returns, {
    pricePrecision: precision,
    currencySymbol: currencySymbol(currency),
  });
  return (
    <details className="group mt-3 rounded-lg border border-line" data-testid="returns-details" open={open}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-muted hover:text-text">
        How this return is calculated
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-line px-3 py-3">
        {lines.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {lines.map((line) => (
              <div key={line.label} className="contents">
                <dt className="text-muted">{line.label}</dt>
                <dd className={clsx('num text-right', line.label === 'Formula' && 'break-words text-xs text-muted')}>
                  {line.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <ul className="mt-3 flex flex-col gap-1 text-xs text-subtle">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
          <li>{RETURNS_DISCLAIMER}</li>
        </ul>
      </div>
    </details>
  );
}

/** Why a closed trade shows no percentage, in one line. */
export function ReturnsGapNote({ returns }: { returns: TradeReturns | null | undefined }) {
  if (!returns || returns.netRoiPct || !returns.gap || returns.gap === 'NOT_FINISHED') return null;
  return <p className="mt-2 text-xs text-subtle">{RETURNS_GAP_TEXT[returns.gap]}</p>;
}

/** "Buy Call · Expiry 24 DEC": the side of an options trade, beside its contract name. */
export function OptionLine({
  direction,
  option,
  className,
}: {
  direction: Direction;
  option: OptionContract | null | undefined;
  className?: string;
}) {
  if (!option) return null;
  return (
    <p className={clsx('num text-[13px] text-muted', className)} data-testid="option-line">
      {optionStrategyLabel(direction, option.right)} · Expiry {formatExpiry(option.expiry)}
    </p>
  );
}
