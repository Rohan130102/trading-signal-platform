'use client';

import {
  type AdminTradeDetail,
  CLOSE_REASON_LABELS,
  CLOSE_REASONS,
  type CloseReason,
  defaultExitBasis,
  formatDateTime,
  formatPoints,
  formatPrice,
  isDecimalLiteral,
  type PlatformSettings,
  previewCorrectedExit,
  previewExit,
  remainingFraction,
  toDec,
  trailStopPrice,
  type InstrumentSpec,
  canon,
  singleEntry,
  type TrailingStopWording,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
  type TradeType,
  validateSignalLevels,
  followEntryCorrection,
  targetOffset,
  tradeName,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button, Dialog, Field, FormError, Input, Segmented, Select, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { Levels } from '@/components/trade';
import { money, signedPoints } from '@/lib/format';

export type ActionKind =
  | 'ACTIVATE'
  | 'RECORD_EXECUTION'
  | 'MOVE_STOP'
  | 'MOVE_STOP_BREAKEVEN'
  | 'TRAIL_STOP'
  | 'TARGET_HIT'
  | 'MODIFY_TARGETS'
  | 'BOOK_PARTIAL'
  | 'CLOSE'
  | 'URGENT'
  | 'CANCEL'
  | 'EXPIRE'
  | 'CORRECT';

const TITLES: Record<ActionKind, string> = {
  ACTIVATE: 'Activate Trade',
  RECORD_EXECUTION: 'Record my execution',
  MOVE_STOP: 'Update Stop-Loss',
  MOVE_STOP_BREAKEVEN: 'Move stop-loss to breakeven',
  TRAIL_STOP: 'Trail stop-loss',
  TARGET_HIT: 'Mark target reached',
  MODIFY_TARGETS: 'Change remaining targets',
  BOOK_PARTIAL: 'Book partial profit',
  CLOSE: 'Close Trade',
  URGENT: 'Send urgent instruction',
  CANCEL: 'Cancel signal',
  EXPIRE: 'Mark as expired without entry',
  CORRECT: 'Correct Trade',
};

const INTERNAL: ActionKind[] = ['RECORD_EXECUTION'];

function specOf(trade: AdminTradeDetail): Pick<InstrumentSpec, 'pricePrecision' | 'pointSize'> & InstrumentSpec {
  return {
    symbol: trade.symbol,
    displayName: trade.displayName,
    assetClass: '',
    quoteCurrency: trade.quoteCurrency,
    pricePrecision: trade.pricePrecision,
    tickSize: trade.tickSize,
    pointSize: trade.pointSize,
    defaultTargetPoints: '0',
    defaultStopPoints: '0',
    defaultTarget2Points: null,
    defaultTarget3Points: null,
    contractMultiplier: trade.contractMultiplier,
    unitLabel: trade.unitLabel,
  };
}

interface Props {
  trade: AdminTradeDetail;
  kind: ActionKind;
  targetIndex?: number;
  onClose: () => void;
  /** Opened from a list: optional details are folded away, so activating is one confirmation. */
  quick?: boolean;
}

/** A single dialog for every action, so each is two taps from the trade and always shows its effect. */
export function ActionDialog({ trade, kind, targetIndex, onClose, quick }: Props) {
  const client = useQueryClient();
  // One key for this dialog: pressing twice, or retrying after a timeout, applies the action once.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // The version on screen when this opened. If the trade moves on, sending must fail, not follow it.
  const [expectedVersion] = useState(trade.version);
  const [confirmWiden, setConfirmWiden] = useState(false);

  const run = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<{ trade: AdminTradeDetail }>(`/admin/trades/${trade.id}/events`, {
        action: kind,
        expectedVersion,
        idempotencyKey,
        ...body,
      }),
    onSuccess: (result) => {
      client.setQueryData(['admin', 'trade', trade.id], result.trade);
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(
        INTERNAL.includes(kind)
          ? 'Recorded. Subscribers are not notified of this.'
          : trade.publishMode === 'TRIAL'
            ? 'Done. Trial: only administrators are notified.'
            : 'Published to subscribers',
      );
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') {
        toast.warning('This trade just changed. Check the latest state and try again.');
        void client.invalidateQueries({ queryKey: ['admin', 'trade', trade.id] });
        onClose();
      }
      if (error instanceof ApiError && error.code === 'WIDENS_RISK') setConfirmWiden(true);
    },
  });

  const shared = {
    trade,
    run: (body: Record<string, unknown>) => run.mutate(body),
    pending: run.isPending,
    error: run.error,
    confirmWiden,
    quick,
  };
  let form: ReactNode;
  switch (kind) {
    case 'ACTIVATE':
      form = trade.stopLoss === null ? <UpcomingActivateForm {...shared} /> : <ActivateForm {...shared} />;
      break;
    case 'RECORD_EXECUTION':
      form = <ExecutionForm {...shared} />;
      break;
    case 'MOVE_STOP':
      form = <MoveStopForm {...shared} />;
      break;
    case 'MOVE_STOP_BREAKEVEN':
      form = <BreakevenForm {...shared} />;
      break;
    case 'TRAIL_STOP':
      form = <TrailForm {...shared} />;
      break;
    case 'TARGET_HIT':
      form = <TargetHitForm {...shared} initial={targetIndex} />;
      break;
    case 'MODIFY_TARGETS':
      form = <TargetsForm {...shared} />;
      break;
    case 'BOOK_PARTIAL':
      form = <ExitForm {...shared} final={false} />;
      break;
    case 'CLOSE':
      form = <ExitForm {...shared} final />;
      break;
    case 'URGENT':
      form = <UrgentForm {...shared} />;
      break;
    case 'CANCEL':
    case 'EXPIRE':
      form = <CommentOnlyForm {...shared} kind={kind} />;
      break;
    case 'CORRECT':
      form = <CorrectForm {...shared} />;
      break;
  }
  return (
    <Dialog
      open
      sheet
      onOpenChange={(open) => !open && onClose()}
      title={TITLES[kind]}
      wide={kind === 'CLOSE' || kind === 'BOOK_PARTIAL' || kind === 'CORRECT'}
      description={
        <>
          {trade.direction} {tradeName(trade)} · <span className="num">{trade.ref}</span>
          {trade.stopLoss !== null && (
            <>
              {' '}
              · Stop-loss <span className="num">{stopText(trade)}</span>
            </>
          )}
        </>
      }
    >
      {form}
    </Dialog>
  );
}

interface FormProps {
  trade: AdminTradeDetail;
  run: (body: Record<string, unknown>) => void;
  pending: boolean;
  error: unknown;
  confirmWiden: boolean;
  quick?: boolean;
}

function Actions({
  pending,
  error,
  label,
  disabled,
  danger,
  note,
}: {
  pending: boolean;
  error: unknown;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  note?: ReactNode;
}) {
  const hideError = error instanceof ApiError && (error.code === 'WIDENS_RISK' || error.code === 'STALE_VERSION');
  // Kept at the bottom of the dialog while the form scrolls, so sending never needs a scroll to find.
  return (
    <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex flex-col gap-2 border-t border-line bg-surface px-5 py-3">
      {!hideError && <FormError error={error} />}
      {note && <p className="text-xs text-subtle">{note}</p>}
      <Button
        type="submit"
        variant={danger ? 'danger' : 'primary'}
        size="lg"
        loading={pending}
        disabled={disabled}
        autoFocus={false}
      >
        {label}
      </Button>
    </div>
  );
}

function CommentField({ value, onChange, hint }: { value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <Field label="Comment" hint={hint ?? 'Optional. Shown to subscribers.'}>
      {(c) => <Textarea {...c} rows={2} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

function PriceInput({
  label,
  value,
  onChange,
  hint,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  autoFocus?: boolean;
}) {
  return (
    <Field label={label} hint={hint}>
      {(c) => (
        <Input
          {...c}
          className="num text-base font-semibold"
          inputMode="decimal"
          autoComplete="off"
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

const optional = (value: string) => value.trim() || undefined;

/** An upcoming trade has no stop-loss until it is activated. */
function stopText(trade: AdminTradeDetail): string {
  return trade.stopLoss === null ? 'not set yet' : formatPrice(trade, trade.stopLoss);
}

/**
 * Turns an upcoming trade into a trade: the final entry, at least one target and the stop-loss, checked by the same
 * rules the server applies, with a preview of what subscribers will see.
 */
function UpcomingActivateForm({ trade, run, pending, error }: FormProps) {
  const [entry, setEntry] = useState('');
  const [targets, setTargets] = useState(['', '', '']);
  const [stop, setStop] = useState('');
  const [comment, setComment] = useState('');
  const filled = targets.map((t) => t.trim()).filter(Boolean);
  const wellFormed = [entry.trim(), stop.trim(), ...filled].every(isDecimalLiteral) && filled.length > 0;
  const issues = wellFormed
    ? validateSignalLevels({
        spec: specOf(trade),
        direction: trade.direction,
        entry: singleEntry(canon(entry.trim())),
        targets: filled.map((t) => canon(t)),
        stopLoss: canon(stop.trim()),
      })
    : [];
  const ready = wellFormed && issues.length === 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ entryPrice: entry.trim(), targets: filled, stopLoss: stop.trim(), comment: optional(comment) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Published zone{' '}
        <span className="num font-medium text-text">
          {formatPrice(trade, trade.entryLow)} – {formatPrice(trade, trade.entryHigh)}
        </span>
        . The same trade becomes active with these levels.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <PriceInput label="Final entry" value={entry} onChange={setEntry} autoFocus />
        <PriceInput label="Stop-loss" value={stop} onChange={setStop} />
        {targets.map((value, i) => (
          <PriceInput
            key={i}
            label={i === 0 ? 'Target 1' : `Target ${i + 1} (optional)`}
            value={value}
            onChange={(v) => setTargets((prev) => prev.map((t, j) => (j === i ? v : t)))}
          />
        ))}
      </div>
      {issues.length > 0 && (
        <ul className="flex flex-col gap-1 text-[13px] text-stop" role="alert">
          {issues.map((issue) => (
            <li key={issue.field + issue.code}>{issue.message}</li>
          ))}
        </ul>
      )}
      {ready && (
        <div className="rounded-lg bg-bg p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Subscribers will see</p>
          <Levels
            precision={trade.pricePrecision}
            entryLow={canon(entry.trim())}
            entryType="SINGLE"
            targets={filled.map((price, i) => ({ index: i + 1, price: canon(price), status: 'OPEN' as const }))}
            stopLoss={canon(stop.trim())}
          />
        </div>
      )}
      <CommentField value={comment} onChange={setComment} />
      <Actions pending={pending} error={error} label="Activate Trade and notify" disabled={!ready} />
    </form>
  );
}

function ActivateForm({ trade, run, pending, error, quick }: FormProps) {
  const [entry, setEntry] = useState('');
  const [quantity, setQuantity] = useState('');
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ actualEntry: optional(entry), quantity: optional(quantity), comment: optional(comment) });
  };
  const details = (
    <>
      <div className="grid grid-cols-2 gap-3">
        <PriceInput label="Your entry" value={entry} onChange={setEntry} hint="Optional." />
        <PriceInput
          label={`Quantity (${trade.unitLabel})`}
          value={quantity}
          onChange={setQuantity}
          hint="Optional. Only administrators see it."
        />
      </div>
      <CommentField value={comment} onChange={setComment} />
    </>
  );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {quick ? (
        <>
          <p className="text-sm text-muted">
            The trade becomes active as published: entry{' '}
            <span className="num font-medium text-text">
              {trade.entryType === 'RANGE'
                ? `${formatPrice(trade, trade.entryLow)} – ${formatPrice(trade, trade.entryHigh)}`
                : formatPrice(trade, trade.entryLow)}
            </span>
            . {trade.publishMode === 'TRIAL' ? 'Administrators are notified.' : 'Subscribers are notified.'}
          </p>
          <details className="group rounded-lg border border-line px-3 py-2 text-sm">
            <summary className="cursor-pointer select-none text-muted">Add your entry, quantity or a comment</summary>
            <div className="mt-3 flex flex-col gap-4">{details}</div>
          </details>
        </>
      ) : (
        details
      )}
      <Actions pending={pending} error={error} label="Activate and notify" />
    </form>
  );
}

function ExecutionForm({ trade, run, pending, error }: FormProps) {
  const [entry, setEntry] = useState(trade.execution?.entryPrice ?? '');
  const [quantity, setQuantity] = useState(trade.execution?.quantity ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ actualEntry: entry.trim(), quantity: optional(quantity) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <PriceInput label="Your entry" value={entry} onChange={setEntry} autoFocus />
        <PriceInput
          label={`Quantity (${trade.unitLabel})`}
          value={quantity}
          onChange={setQuantity}
          hint="Optional. Only administrators see it."
        />
      </div>
      <Actions pending={pending} error={error} label="Save record" disabled={!isDecimalLiteral(entry.trim())} />
    </form>
  );
}

function MoveStopForm({ trade, run, pending, error, confirmWiden }: FormProps) {
  const [price, setPrice] = useState('');
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ price: price.trim(), comment: optional(comment), allowWiden: confirmWiden });
  };
  const widen = (
    <div role="alert" className="rounded-lg bg-update-soft p-3 text-sm text-update">
      <p className="font-semibold">This increases risk</p>
      <p>
        The new stop-loss is further from the trade than the current one ({stopText(trade)}). Press the button again to
        confirm.
      </p>
    </div>
  );
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <PriceInput
        label="New stop-loss"
        value={price}
        onChange={setPrice}
        autoFocus
        hint={
          <>
            Currently <span className="num">{stopText(trade)}</span>. The original stays in the history.
          </>
        }
      />
      <CommentField value={comment} onChange={setComment} />
      {confirmWiden && widen}
      <Actions
        pending={pending}
        error={error}
        label={confirmWiden ? 'Yes, widen and notify' : 'Move and notify'}
        danger={confirmWiden}
        disabled={!isDecimalLiteral(price.trim())}
      />
    </form>
  );
}

function BreakevenForm({ trade, run, pending, error }: FormProps) {
  const known = trade.execution?.entryPrice ?? (trade.entryType === 'SINGLE' ? trade.entryLow : null);
  const [price, setPrice] = useState('');
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ price: known ? undefined : price.trim(), comment: optional(comment) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {known ? (
        <p className="text-sm">
          The stop-loss moves from <span className="num font-semibold">{stopText(trade)}</span> to{' '}
          <span className="num font-semibold text-stop">{formatPrice(trade, known)}</span>
          {trade.execution ? ', your recorded entry.' : ', the recommended entry.'}
        </p>
      ) : (
        <PriceInput
          label="Breakeven price"
          value={price}
          onChange={setPrice}
          autoFocus
          hint="This signal recommended a range and has no recorded entry, so state the price."
        />
      )}
      <CommentField value={comment} onChange={setComment} />
      <Actions
        pending={pending}
        error={error}
        label="Move and notify"
        disabled={!known && !isDecimalLiteral(price.trim())}
      />
    </form>
  );
}

function TrailForm({ trade, run, pending, error }: FormProps) {
  const settings = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api.get<PlatformSettings>('/admin/settings'),
  });
  const [by, setBy] = useState<'DISTANCE' | 'PRICE'>('DISTANCE');
  const [reference, setReference] = useState('');
  const [points, setPoints] = useState('');
  const [price, setPrice] = useState('');
  const [chosen, setChosen] = useState<TrailingStopWording | null>(null);
  const [comment, setComment] = useState('');
  const spec = specOf(trade);
  const wording: TrailingStopWording =
    by === 'PRICE' ? 'GENERAL' : (chosen ?? settings.data?.trailingStopWording ?? 'GENERAL');
  const computed = useMemo(() => {
    if (by === 'PRICE') return isDecimalLiteral(price.trim()) ? toDec(price.trim()) : null;
    return trailStopPrice(spec, trade.direction, reference, points);
  }, [by, points, price, reference, spec, trade.direction]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(
      by === 'PRICE'
        ? { price: price.trim(), comment: optional(comment) }
        : { referencePrice: reference.trim(), trailPoints: points.trim(), wording, comment: optional(comment) },
    );
  };
  const next = computed ? formatPrice(trade, computed) : null;
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        This platform has no market data. It records the instruction at the price you give, and does not move the stop
        by itself afterwards.
      </p>
      <Segmented<'DISTANCE' | 'PRICE'>
        label="Trail by"
        value={by}
        onChange={setBy}
        options={[
          { value: 'DISTANCE', label: 'Distance from price' },
          { value: 'PRICE', label: 'New stop-loss' },
        ]}
      />
      {by === 'DISTANCE' ? (
        <div className="grid grid-cols-2 gap-3">
          <PriceInput label="Current market price" value={reference} onChange={setReference} autoFocus />
          <PriceInput
            label="Trail distance (points)"
            value={points}
            onChange={setPoints}
            hint={`1 pt = ${trade.pointSize} ${trade.quoteCurrency}`}
          />
        </div>
      ) : (
        <PriceInput label="New stop-loss" value={price} onChange={setPrice} autoFocus />
      )}
      {by === 'DISTANCE' && (
        <Field label="Alert wording">
          {(c) => (
            <Select {...c} value={wording} onChange={(e) => setChosen(e.target.value as TrailingStopWording)}>
              <option value="GENERAL">General: the new stop-loss only</option>
              <option value="DETAILED">Detailed: also the distance in points</option>
            </Select>
          )}
        </Field>
      )}
      {next && (
        <div className="rounded-lg bg-bg p-3 text-sm">
          <p>
            New stop-loss: <span className="num font-semibold text-stop">{next}</span>{' '}
            <span className="text-muted">(was {stopText(trade)})</span>
          </p>
          <p className="mt-1 text-[13px] text-muted">
            Subscribers read (default wording): “SL Trailed — SL: {stopText(trade)} → {next}
            {wording === 'GENERAL'
              ? ''
              : ` (${formatPoints(points.trim() || '0')} pts from ${formatPrice(trade, reference.trim() || '0')})`}
            ”
          </p>
        </div>
      )}
      <CommentField value={comment} onChange={setComment} />
      <Actions pending={pending} error={error} label="Trail and notify" disabled={!computed} />
    </form>
  );
}

function TargetHitForm({ trade, run, pending, error, initial }: FormProps & { initial?: number }) {
  const open = trade.targets.filter((t) => t.status === 'OPEN');
  const [index, setIndex] = useState(initial ?? open[0]?.index ?? 1);
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ targetIndex: index, comment: optional(comment) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Target reached" hint="Any earlier targets are marked as reached too.">
        {(c) => (
          <Select {...c} value={index} onChange={(e) => setIndex(Number(e.target.value))}>
            {open.map((t) => (
              <option key={t.index} value={t.index}>
                Target {t.index} at {formatPrice(trade, t.price)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <CommentField value={comment} onChange={setComment} />
      <Actions pending={pending} error={error} label="Mark reached and notify" disabled={open.length === 0} />
    </form>
  );
}

function TargetsForm({ trade, run, pending, error }: FormProps) {
  const hit = trade.targets.filter((t) => t.status === 'HIT');
  const open = trade.targets.filter((t) => t.status === 'OPEN').map((t) => t.price);
  const slots = 3 - hit.length;
  const [values, setValues] = useState<string[]>(Array.from({ length: slots }, (_, i) => open[i] ?? ''));
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ targets: values.map((v) => v.trim()).filter(Boolean), comment: optional(comment) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {hit.length > 0 && (
        <p className="text-sm text-muted">
          Reached targets stay as they are: {hit.map((t) => formatPrice(trade, t.price)).join(', ')}.
        </p>
      )}
      <div className="grid grid-cols-3 gap-3">
        {values.map((value, i) => (
          <PriceInput
            key={i}
            label={`Target ${hit.length + i + 1}`}
            value={value}
            autoFocus={i === 0}
            onChange={(v) => {
              const next = [...values];
              next[i] = v;
              setValues(next);
            }}
          />
        ))}
      </div>
      <CommentField value={comment} onChange={setComment} />
      <Actions pending={pending} error={error} label="Change and notify" />
    </form>
  );
}

function ExitForm({ trade, run, pending, error, final }: FormProps & { final: boolean }) {
  const [exitPrice, setExitPrice] = useState('');
  const [reason, setReason] = useState<CloseReason>('MANUAL');
  const [hypothetical, setHypothetical] = useState('');
  const [fees, setFees] = useState('');
  const [percent, setPercent] = useState('50');
  const [comment, setComment] = useState('');
  const [exitedAt, setExitedAt] = useState('');
  // Measured from your recorded entry, else the signal's own entry. A range needs the entry typed here.
  const locked = trade.closures.find((c) => !c.superseded)?.basis;
  const askEntry =
    trade.entryType === 'RANGE' && !trade.execution && locked !== 'NONE' && locked !== 'ADMIN_DECLARED_EXECUTION';
  const basis = defaultExitBasis(trade, askEntry ? hypothetical : '');
  // The entry the preview measures from: the one typed for a range, else the signal's own.
  const measuredFrom = askEntry ? hypothetical : trade.entryType === 'SINGLE' ? trade.entryLow : '';
  const openTargets = trade.targets.filter((t) => t.status === 'OPEN');

  const remaining = remainingFraction(trade);
  const exit = useMemo(
    () => previewExit({ trade, basis, exitPrice, hypotheticalEntry: measuredFrom, fees, final, percent }),
    [basis, exitPrice, fees, final, measuredFrom, percent, trade],
  );
  const preview = exit?.result ?? null;
  const quantity = exit?.quantity ?? null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({
      exitPrice: exitPrice.trim(),
      basis,
      fees: basis === 'ADMIN_DECLARED_EXECUTION' ? optional(fees) : undefined,
      hypotheticalEntry: askEntry ? optional(hypothetical) : undefined,
      exitedAt: exitedAt ? new Date(exitedAt).toISOString() : undefined,
      comment: optional(comment),
      ...(final ? { reason, confirm: true } : { percent: percent.trim() }),
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {final && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick fill">
          {openTargets.map((t) => (
            <Button
              key={t.index}
              size="sm"
              onClick={() => {
                setExitPrice(t.price);
                setReason('TARGET_ACHIEVED');
              }}
            >
              At target {t.index} ({formatPrice(trade, t.price)})
            </Button>
          ))}
          <Button
            size="sm"
            onClick={() => {
              setExitPrice(trade.stopLoss ?? '');
              setReason('STOP_LOSS_HIT');
            }}
          >
            At stop-loss ({stopText(trade)})
          </Button>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <PriceInput label="Exit price" value={exitPrice} onChange={setExitPrice} autoFocus />
        {final ? (
          <Field label="Reason">
            {(c) => (
              <Select {...c} value={reason} onChange={(e) => setReason(e.target.value as CloseReason)}>
                {CLOSE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {CLOSE_REASON_LABELS[r]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <Field
            label="Portion of the original position (%)"
            hint={`${remaining.times(100).toDecimalPlaces(2).toFixed()}% still open.`}
          >
            {(c) => (
              <Input
                {...c}
                className="num"
                inputMode="decimal"
                value={percent}
                onChange={(e) => setPercent(e.target.value)}
              />
            )}
          </Field>
        )}
      </div>
      {askEntry && (
        <PriceInput
          label="Entry"
          value={hypothetical}
          onChange={setHypothetical}
          hint={`Optional. Within ${formatPrice(trade, trade.entryLow)} to ${formatPrice(trade, trade.entryHigh)}.`}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {basis === 'ADMIN_DECLARED_EXECUTION' && quantity && (
          <Field label={`Fees (${trade.quoteCurrency})`} hint="Optional.">
            {(c) => (
              <Input
                {...c}
                className="num"
                inputMode="decimal"
                value={fees}
                onChange={(e) => setFees(e.target.value)}
              />
            )}
          </Field>
        )}
        <Field label="Exit time" hint="Optional. Leave empty for now.">
          {(c) => <Input {...c} type="datetime-local" value={exitedAt} onChange={(e) => setExitedAt(e.target.value)} />}
        </Field>
      </div>
      <CommentField value={comment} onChange={setComment} />
      <div className="rounded-lg bg-bg p-3 text-sm" aria-live="polite">
        <dl className="flex flex-col gap-0.5">
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Result</dt>
            <dd className="num">{preview?.points ? signedPoints(preview.points) : '–'}</dd>
          </div>
          {preview?.netPnl && (
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Net (only administrators see this)</dt>
              <dd className="num">{money(preview.netPnl, trade.quoteCurrency)}</dd>
            </div>
          )}
        </dl>
      </div>
      <Actions
        pending={pending}
        error={error}
        label={final ? 'Close trade and notify' : 'Book partial and notify'}
        disabled={!isDecimalLiteral(exitPrice.trim())}
        danger={final}
      />
    </form>
  );
}

function UrgentForm({ run, pending, error }: FormProps) {
  const [message, setMessage] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ message: message.trim() });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Instruction" hint="Sent right away and marked as priority.">
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            maxLength={1000}
            autoFocus
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        )}
      </Field>
      <Actions pending={pending} error={error} label="Send to subscribers" disabled={!message.trim()} />
    </form>
  );
}

function CommentOnlyForm({ run, pending, error, kind }: FormProps & { kind: 'CANCEL' | 'EXPIRE' }) {
  const [comment, setComment] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run({ comment: optional(comment) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm text-muted">Subscribers are told not to enter this signal. This cannot be undone.</p>
      <CommentField value={comment} onChange={setComment} />
      <Actions
        pending={pending}
        error={error}
        label={kind === 'CANCEL' ? 'Cancel signal and notify' : 'Mark expired and notify'}
        danger
      />
    </form>
  );
}

function CorrectForm({ trade, run, pending, error }: FormProps) {
  const currentClosures = trade.closures.filter((c) => !c.superseded);
  const everActive = trade.activatedAt !== null;
  const [reason, setReason] = useState('');
  const [stop, setStop] = useState('');
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const [targetPrices, setTargetPrices] = useState<Record<number, string>>({});
  const [actualEntry, setActualEntry] = useState('');
  const [activatedAt, setActivatedAt] = useState('');
  const [closureId, setClosureId] = useState(currentClosures.at(-1)?.id ?? '');
  const [exitPrice, setExitPrice] = useState('');
  const [exitedAt, setExitedAt] = useState('');
  const [fees, setFees] = useState('');
  const [closeReason, setCloseReason] = useState<CloseReason | ''>('');
  const [tradeType, setTradeType] = useState<TradeType | ''>('');
  // While a single-price trade waits for entry, its targets keep their distance from a corrected entry, as in the
  // composer: entry 100 → 110 moves 130, 160 and 200 to 140, 170 and 210. The stop-loss is never moved for you.
  const follows = trade.status === 'PUBLISHED' && trade.entryType === 'SINGLE' && trade.stopLoss !== null;
  const [offsets, setOffsets] = useState(() => trade.targets.map((t) => targetOffset(trade.entryLow, t.price)));
  const entryNow = (value: string) => (value.trim() === '' ? trade.entryLow : value);
  const changeEntry = (value: string) => {
    setLow(value);
    if (follows) setTargetPrices((typed) => followEntryCorrection(trade, value, typed, offsets));
  };
  const changeTarget = (index: number, value: string) => {
    setTargetPrices((prev) => ({ ...prev, [index]: value }));
    if (!follows) return;
    setOffsets((prev) =>
      trade.targets.map((t, i) =>
        t.index === index ? targetOffset(entryNow(low), value.trim() || t.price) : (prev[i] ?? null),
      ),
    );
  };
  const selected = currentClosures.find((c) => c.id === closureId);
  const exitTouched = Boolean(exitPrice.trim() || exitedAt || fees.trim() || closeReason);
  // What each exit's result would become. Only exits this correction changes are listed.
  const results = currentClosures
    .map((closure) => {
      const editing = closure.id === closureId;
      const next = previewCorrectedExit({
        trade,
        closure,
        actualEntry,
        exitPrice: editing ? exitPrice : '',
      });
      return { closure, next, changed: (editing && exitPrice.trim() !== '') || actualEntry.trim() !== '' };
    })
    .filter((r) => r.changed);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const edits = Object.entries(targetPrices)
      .filter(([index, value]) => {
        const v = value.trim();
        const now = trade.targets.find((t) => t.index === Number(index))?.price;
        return v !== '' && !(now && isDecimalLiteral(v) && canon(v) === canon(now));
      })
      .map(([index, value]) => ({ index: Number(index), price: value.trim() }));
    run({
      reason: reason.trim(),
      stopLoss: optional(stop),
      entryLow: optional(low),
      entryHigh: optional(high),
      targetPrices: edits.length > 0 ? edits : undefined,
      actualEntry: optional(actualEntry),
      activatedAt: activatedAt ? new Date(activatedAt).toISOString() : undefined,
      closureId: exitTouched ? closureId : undefined,
      exitPrice: optional(exitPrice),
      exitedAt: exitedAt ? new Date(exitedAt).toISOString() : undefined,
      fees: optional(fees),
      closeReason: closeReason || undefined,
      tradeType: tradeType && tradeType !== trade.tradeType ? tradeType : undefined,
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Fill in only what is wrong. Subscribers see what changed, from what, to what, and why. The original record stays
        visible.
      </p>
      <Field label="Why is this being corrected?" required>
        {(c) => <Input {...c} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>

      <CorrectSection title="Trade type">
        <Field
          label="Type"
          hint={`Now ${trade.tradeType ? TRADE_TYPE_LABELS[trade.tradeType] : 'not classified (published before types existed)'}`}
        >
          {(c) => (
            <Select {...c} value={tradeType} onChange={(e) => setTradeType(e.target.value as TradeType | '')}>
              <option value="">Keep as it is</option>
              {TRADE_TYPES.filter((t) => t !== trade.tradeType).map((t) => (
                <option key={t} value={t}>
                  {TRADE_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </CorrectSection>

      <CorrectSection title="Published levels">
        <PriceInput
          label={trade.entryType === 'RANGE' ? 'Lower entry' : 'Entry'}
          value={low}
          onChange={changeEntry}
          hint={
            follows
              ? `Now ${formatPrice(trade, trade.entryLow)}. Targets keep their distance from it.`
              : `Now ${formatPrice(trade, trade.entryLow)}`
          }
        />
        {trade.entryType === 'RANGE' && (
          <PriceInput
            label="Upper entry"
            value={high}
            onChange={setHigh}
            hint={`Now ${formatPrice(trade, trade.entryHigh)}`}
          />
        )}
        {trade.stopLoss !== null && (
          <PriceInput label="Stop-loss" value={stop} onChange={setStop} hint={`Now ${stopText(trade)}`} />
        )}
        {trade.targets.map((target) => (
          <PriceInput
            key={target.index}
            label={`Target ${target.index}${target.status === 'HIT' ? ' (reached)' : ''}`}
            value={targetPrices[target.index] ?? ''}
            onChange={(value) => changeTarget(target.index, value)}
            hint={`Now ${formatPrice(trade, target.price)}`}
          />
        ))}
      </CorrectSection>

      {everActive && (
        <CorrectSection title="Entry">
          <PriceInput
            label="Your entry"
            value={actualEntry}
            onChange={setActualEntry}
            hint={trade.execution ? `Now ${formatPrice(trade, trade.execution.entryPrice)}` : 'Not recorded.'}
          />
          <Field label="Activated at" hint={`Now ${formatDateTime(trade.activatedAt as string)}`}>
            {(c) => (
              <Input
                {...c}
                type="datetime-local"
                value={activatedAt}
                onChange={(e) => setActivatedAt(e.target.value)}
              />
            )}
          </Field>
        </CorrectSection>
      )}

      {currentClosures.length > 0 && selected && (
        <CorrectSection title="Exit">
          {currentClosures.length > 1 && (
            <Field label="Exit record">
              {(c) => (
                <Select {...c} value={closureId} onChange={(e) => setClosureId(e.target.value)}>
                  {currentClosures.map((closure) => (
                    <option key={closure.id} value={closure.id}>
                      {closure.kind === 'FINAL' ? 'Final exit' : 'Partial exit'} at{' '}
                      {formatPrice(trade, closure.exitPrice)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <PriceInput
            label="Exit price"
            value={exitPrice}
            onChange={setExitPrice}
            hint={`Now ${formatPrice(trade, selected.exitPrice)}`}
          />
          <Field label="Exit time" hint={`Now ${formatDateTime(selected.exitedAt)}`}>
            {(c) => (
              <Input {...c} type="datetime-local" value={exitedAt} onChange={(e) => setExitedAt(e.target.value)} />
            )}
          </Field>
          {selected.kind === 'FINAL' && (
            <Field
              label="Close reason"
              hint={`Now ${selected.reason ? CLOSE_REASON_LABELS[selected.reason] : 'not stated'}`}
            >
              {(c) => (
                <Select {...c} value={closeReason} onChange={(e) => setCloseReason(e.target.value as CloseReason | '')}>
                  <option value="">Keep as it is</option>
                  {CLOSE_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {CLOSE_REASON_LABELS[r]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {selected.quantity !== null && (
            <Field label={`Fees (${trade.quoteCurrency})`} hint={`Now ${selected.fees ?? 'none'}`}>
              {(c) => (
                <Input
                  {...c}
                  className="num"
                  inputMode="decimal"
                  value={fees}
                  onChange={(e) => setFees(e.target.value)}
                />
              )}
            </Field>
          )}
        </CorrectSection>
      )}

      {results.length > 0 && (
        <div className="rounded-lg bg-bg p-3 text-sm" aria-live="polite">
          <p className="text-xs font-medium text-muted">Result after this correction</p>
          {results.map(({ closure, next }) => (
            <p key={closure.id} className="mt-1">
              {currentClosures.length > 1 && (
                <span className="text-muted">
                  {closure.kind === 'FINAL' ? 'Final' : 'Partial'} exit at {formatPrice(trade, closure.exitPrice)}:{' '}
                </span>
              )}
              <span className="num font-semibold">{next ? signedPoints(next) : 'Not measured'}</span>{' '}
              <span className="text-muted">(was {closure.points ? signedPoints(closure.points) : 'not measured'})</span>
            </p>
          ))}
        </div>
      )}

      <Actions
        pending={pending}
        error={error}
        label="Publish correction"
        disabled={reason.trim().length < 3}
        note={`Point value on this trade: 1 pt = ${formatPoints(trade.pointSize)} ${trade.quoteCurrency}.`}
      />
    </form>
  );
}

function CorrectSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}
