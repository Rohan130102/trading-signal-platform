'use client';

import {
  type AdminTradeDetail,
  canon,
  currencySymbol,
  formatPrice,
  isDecimalLiteral,
  stopChangeRisk,
  TRAIL_INSTRUCTION_LABELS,
  TRAIL_INSTRUCTION_PRESETS,
  type TrailInstructionPreset,
  trailInstructionText,
  tradeName,
} from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { AlertTriangle, ArrowRight, Flag, Navigation, PencilLine, Plus, ShieldCheck } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { toast } from 'sonner';
import { DirectionBadge } from '@/components/trade';
import { PositionalBadge, TradeTypeBadge, TrialBadge } from '@/components/trade-extras';
import { Button, Dialog, Field, FormError, Input, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

export type StopSheetMode = 'BREAKEVEN' | 'CUSTOM' | 'INSTRUCTION';

const ACTION: Record<StopSheetMode, string> = {
  BREAKEVEN: 'MOVE_STOP_BREAKEVEN',
  CUSTOM: 'MOVE_STOP',
  INSTRUCTION: 'TRAIL_INSTRUCTION',
};

/**
 * "Update SL / Trail SL": every way the desk changes or talks about a stop-loss, in one place, with the trade's
 * levels in view. A new price is recorded with the original kept; an instruction in words changes no price.
 * Neither touches anyone's orders at a broker.
 */
export function StopLossSheet({
  trade,
  initialMode,
  onClose,
}: {
  trade: AdminTradeDetail;
  initialMode: StopSheetMode;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const allowed = trade.allowedActions as string[];
  const [mode, setMode] = useState<StopSheetMode>(
    allowed.includes(ACTION[initialMode]) ? initialMode : allowed.includes('MOVE_STOP') ? 'CUSTOM' : 'INSTRUCTION',
  );
  // One key per kind of change: a double press or a retry after a lost answer applies it once.
  const [keys] = useState(() => ({
    BREAKEVEN: crypto.randomUUID(),
    CUSTOM: crypto.randomUUID(),
    INSTRUCTION: crypto.randomUUID(),
  }));
  // The version on screen when this opened: if someone else changes the trade meanwhile, sending fails.
  const [expectedVersion] = useState(trade.version);
  const [price, setPrice] = useState('');
  const [comment, setComment] = useState('');
  const [preset, setPreset] = useState<TrailInstructionPreset | null>(null);
  const [message, setMessage] = useState('');
  const [confirmLoosen, setConfirmLoosen] = useState(false);
  const [writing, setWriting] = useState(false);
  const formId = useId();

  const stop = trade.stopLoss as string;
  const sym = currencySymbol(trade.quoteCurrency);
  const money = (v: string) => `${sym}${formatPrice(trade, v)}`;
  const knownEntry = trade.execution?.entryPrice ?? (trade.entryType === 'SINGLE' ? trade.entryLow : null);

  const proposed =
    mode === 'BREAKEVEN'
      ? (knownEntry ?? (isDecimalLiteral(price.trim()) ? canon(price.trim()) : null))
      : mode === 'CUSTOM' && isDecimalLiteral(price.trim())
        ? canon(price.trim())
        : null;
  const risk = proposed ? stopChangeRisk(trade.direction, stop, proposed) : null;
  const loosens = risk === 'LOOSER';

  const run = useMutation({
    mutationFn: () =>
      api.post<{ trade: AdminTradeDetail }>(`/admin/trades/${trade.id}/events`, {
        action: ACTION[mode],
        expectedVersion,
        idempotencyKey: keys[mode],
        ...(mode === 'INSTRUCTION'
          ? {
              message: message.trim(),
              preset: preset && message.trim() === trailInstructionText(preset, trade.direction) ? preset : undefined,
            }
          : {
              price: mode === 'BREAKEVEN' && knownEntry ? undefined : price.trim(),
              comment: comment.trim() || undefined,
              allowWiden: loosens && confirmLoosen ? true : undefined,
            }),
      }),
    onSuccess: (result) => {
      client.setQueryData(['admin', 'trade', trade.id], result.trade);
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast.success(mode === 'INSTRUCTION' ? 'Instruction sent to subscribers' : 'Stop-loss updated and sent');
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') {
        toast.warning('This trade just changed. Check the latest state and try again.');
        void client.invalidateQueries({ queryKey: ['admin', 'trade', trade.id] });
        onClose();
      }
      if (error instanceof ApiError && error.code === 'WIDENS_RISK') setConfirmLoosen(false);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run.mutate();
  };

  const ready =
    mode === 'INSTRUCTION'
      ? message.trim().length > 0
      : proposed !== null && risk !== 'SAME' && (!loosens || confirmLoosen);

  const options = (
    [
      { value: 'BREAKEVEN', label: 'Move SL to Entry', action: 'MOVE_STOP_BREAKEVEN', icon: Flag, kind: 'price' },
      { value: 'CUSTOM', label: 'Custom SL', action: 'MOVE_STOP', icon: PencilLine, kind: 'price' },
      {
        value: 'INSTRUCTION',
        label: 'Trailing Instruction',
        action: 'TRAIL_INSTRUCTION',
        icon: Navigation,
        kind: 'words',
      },
    ] as const
  ).filter((o) => allowed.includes(o.action));
  const priceOptions = options.filter((o) => o.kind === 'price').length;
  const choose = (v: StopSheetMode) => {
    setMode(v);
    setConfirmLoosen(false);
    run.reset();
  };
  const stale = run.error instanceof ApiError && run.error.code === 'STALE_VERSION';
  const moved = trade.originalStopLoss !== null && trade.originalStopLoss !== stop;
  const label =
    mode === 'INSTRUCTION'
      ? 'Send Trailing Instruction'
      : loosens
        ? 'Loosen SL and notify'
        : mode === 'BREAKEVEN'
          ? 'Move SL to entry and notify'
          : 'Update SL and notify';

  return (
    <Dialog
      open
      sheet
      onOpenChange={(open) => !open && onClose()}
      title="Update SL / Trail SL"
      description={
        trade.publishMode === 'TRIAL'
          ? 'Trial: only administrators are notified. No order at any broker is changed.'
          : 'Members are notified. No order at any broker is changed.'
      }
      footer={
        <div className="flex w-full flex-col gap-2">
          {!stale && <FormError error={run.error} />}
          <Button
            type="submit"
            form={formId}
            variant="primary"
            size="lg"
            className="w-full"
            loading={run.isPending}
            disabled={!ready}
          >
            {label}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
        <div className="rounded-xl border border-line bg-bg p-3">
          <div className="flex items-start gap-2">
            <DirectionBadge direction={trade.direction} />
            <p className="min-w-0 flex-1 font-semibold leading-snug [overflow-wrap:anywhere]">{tradeName(trade)}</p>
            <span className="num shrink-0 pt-0.5 text-xs text-subtle">{trade.ref}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">
            <TradeTypeBadge type={trade.tradeType} />
            <PositionalBadge category={trade.category} />
            <TrialBadge trial={trade.publishMode === 'TRIAL'} />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">Entry</dt>
              <dd className="num text-sm font-semibold">
                {trade.entryType === 'RANGE'
                  ? `${money(trade.entryLow)} – ${money(trade.entryHigh)}`
                  : money(trade.entryLow)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Current SL</dt>
              <dd className="num text-base font-semibold text-stop">{money(stop)}</dd>
              {moved && (
                <dd className="text-xs text-subtle">
                  Original{' '}
                  <span className="num line-through decoration-1">{money(trade.originalStopLoss as string)}</span>
                </dd>
              )}
            </div>
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-xs text-muted">Targets</dt>
              <dd className="num text-sm">
                {trade.targets.map((t) => (
                  <span key={t.index} className={clsx('mr-2', t.status === 'HIT' && 'text-success line-through')}>
                    {money(t.price)}
                    {t.status === 'HIT' && <span className="sr-only"> (reached)</span>}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
        </div>

        {options.length > 1 && (
          <fieldset>
            <legend className="sr-only">What to send</legend>
            <div
              className="grid gap-x-1.5 gap-y-1"
              style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
            >
              {priceOptions > 0 && (
                <p aria-hidden className="text-xs text-muted" style={{ gridColumn: `span ${priceOptions}` }}>
                  New SL price
                </p>
              )}
              {priceOptions < options.length && (
                <p
                  aria-hidden
                  className="text-xs text-muted"
                  style={{ gridColumn: `span ${options.length - priceOptions}` }}
                >
                  Words only
                </p>
              )}
              {options.map(({ value, label: text, icon: Icon, kind }) => {
                const active = mode === value;
                return (
                  <label
                    key={value}
                    className={clsx(
                      'flex min-h-16 cursor-pointer select-none flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-center text-[13px] font-medium leading-tight transition-colors has-focus-visible:outline-2 has-focus-visible:outline-text',
                      active
                        ? kind === 'words'
                          ? 'border-gold/60 bg-gold-soft text-text'
                          : 'border-line-strong bg-raised text-text'
                        : 'border-line text-muted hover:border-line-strong hover:text-text',
                    )}
                  >
                    <input
                      type="radio"
                      name={`${formId}-mode`}
                      className="sr-only"
                      checked={active}
                      onChange={() => choose(value)}
                    />
                    <Icon className={clsx('size-4', kind === 'words' ? 'text-gold' : 'text-stop')} aria-hidden />
                    {text}
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {mode === 'BREAKEVEN' && !knownEntry && (
          <Field label="Entry price to move the SL to" hint="This trade was a range with no recorded entry.">
            {(c) => (
              <Input
                {...c}
                autoFocus
                inputMode="decimal"
                autoComplete="off"
                className="num text-base font-semibold"
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  setConfirmLoosen(false);
                }}
              />
            )}
          </Field>
        )}

        {mode === 'CUSTOM' && (
          <Field label="New stop-loss" hint="The original stays in the history.">
            {(c) => (
              <Input
                {...c}
                autoFocus
                inputMode="decimal"
                autoComplete="off"
                className="num text-base font-semibold"
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  setConfirmLoosen(false);
                }}
              />
            )}
          </Field>
        )}

        {mode !== 'INSTRUCTION' && (
          <section aria-label="Preview" className="rounded-xl border border-line p-3">
            <p className="text-xs font-medium text-muted">
              {mode === 'BREAKEVEN' && knownEntry
                ? trade.execution
                  ? 'SL to your recorded entry'
                  : 'SL to the entry'
                : 'Stop-loss after this update'}
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={clsx('num text-[15px] text-muted', proposed && 'line-through decoration-1')}>
                {money(stop)}
              </span>
              <ArrowRight className="size-4 text-subtle" aria-label="to" />
              <span
                className={clsx('num text-[22px] font-semibold leading-tight', proposed ? 'text-stop' : 'text-subtle')}
              >
                {proposed ? money(proposed) : 'New SL'}
              </span>
            </p>
            {proposed && risk === 'TIGHTER' && (
              <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-success">
                <ShieldCheck className="size-4 shrink-0" aria-hidden /> Moves the stop towards profit: less risk on the
                position.
              </p>
            )}
            {proposed && risk === 'SAME' && (
              <p className="mt-1.5 text-[13px] text-muted">That is the current stop-loss already.</p>
            )}
            {proposed && risk !== 'SAME' && (
              <p className="mt-2 border-t border-line pt-2 text-[13px] text-muted">
                Members read (default wording):{' '}
                <span className="text-text">
                  {trade.tradeType ? `${trade.tradeType} · ` : ''}SL Updated · {trade.direction} {trade.symbol}
                </span>
                <br />
                <span className="num text-text">
                  SL: {money(stop)} → {money(proposed)}
                </span>
              </p>
            )}
          </section>
        )}

        {mode !== 'INSTRUCTION' && loosens && (
          <div role="alert" className="rounded-lg bg-update-soft p-3 text-sm text-update">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="size-4" aria-hidden /> This loosens the stop-loss
            </p>
            <p className="mt-0.5">
              {money(proposed as string)} is further from profit than {money(stop)}: more risk on the position.
            </p>
            <label className="mt-2 flex min-h-11 items-center gap-2 font-medium">
              <input
                type="checkbox"
                className="size-4 accent-current"
                checked={confirmLoosen}
                onChange={(e) => setConfirmLoosen(e.target.checked)}
              />
              I mean to loosen it
            </label>
          </div>
        )}

        {mode !== 'INSTRUCTION' &&
          (writing || comment ? (
            <Field label="Message (optional)" hint="Shown under the new stop-loss.">
              {(c) => (
                <Textarea
                  {...c}
                  rows={2}
                  maxLength={1000}
                  autoFocus={writing && !comment}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              )}
            </Field>
          ) : (
            <button
              type="button"
              onClick={() => setWriting(true)}
              className="-ml-1 flex min-h-11 items-center gap-1.5 self-start rounded px-1 text-[13px] font-medium text-muted hover:text-text"
            >
              <Plus className="size-4" aria-hidden /> Add a message
            </button>
          ))}

        {mode === 'INSTRUCTION' && (
          <>
            <div role="group" aria-label="Ready-made instructions" className="flex flex-wrap gap-1.5">
              {TRAIL_INSTRUCTION_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={preset === p}
                  onClick={() => {
                    setPreset(p);
                    setMessage(trailInstructionText(p, trade.direction));
                  }}
                  className={clsx(
                    'min-h-11 rounded-full border px-3 text-[13px] transition-colors sm:min-h-9',
                    preset === p
                      ? 'border-gold/60 bg-gold-soft text-text'
                      : 'border-line text-muted hover:border-line-strong hover:text-text',
                  )}
                >
                  {TRAIL_INSTRUCTION_LABELS[p]}
                </button>
              ))}
            </div>
            <Field label="Instruction" hint="Edit freely. Members get this as an update.">
              {(c) => (
                <Textarea
                  {...c}
                  rows={3}
                  maxLength={500}
                  autoFocus
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              )}
            </Field>
            <p className="flex items-start gap-1.5 text-[13px] text-muted">
              <Navigation className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden />
              <span>
                The stop-loss stays at <span className="num text-text">{money(stop)}</span>. Members see this on the
                trade as the latest instruction until a newer one replaces it.
              </span>
            </p>
          </>
        )}
      </form>
    </Dialog>
  );
}
