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
} from '@signaldesk/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { AlertTriangle, ArrowRight, Flag, Navigation, ShieldCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';
import { DirectionBadge } from '@/components/trade';
import { PositionalBadge, TradeTypeBadge, TrialBadge } from '@/components/trade-extras';
import { Button, Dialog, Field, FormError, Input, Segmented, Textarea } from '@/components/ui';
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
      { value: 'BREAKEVEN', label: 'Move SL to entry', action: 'MOVE_STOP_BREAKEVEN' },
      { value: 'CUSTOM', label: 'Custom SL', action: 'MOVE_STOP' },
      { value: 'INSTRUCTION', label: 'Trailing instruction', action: 'TRAIL_INSTRUCTION' },
    ] as const
  ).filter((o) => allowed.includes(o.action));

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Update SL / Trail SL"
      wide
      description="Members are notified. No order at any broker is changed."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="rounded-xl border border-line bg-bg p-3">
          <div className="flex flex-wrap items-center gap-2">
            <DirectionBadge direction={trade.direction} />
            <span className="font-semibold">{trade.symbol}</span>
            <TradeTypeBadge type={trade.tradeType} />
            <PositionalBadge category={trade.category} />
            <TrialBadge trial={trade.publishMode === 'TRIAL'} />
            <span className="num ml-auto text-xs text-subtle">{trade.ref}</span>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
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
            </div>
            {trade.originalStopLoss && trade.originalStopLoss !== stop && (
              <div>
                <dt className="text-xs text-muted">Original SL</dt>
                <dd className="num text-sm text-muted line-through decoration-1">{money(trade.originalStopLoss)}</dd>
              </div>
            )}
            <div className="col-span-2 sm:col-span-1">
              <dt className="text-xs text-muted">Targets</dt>
              <dd className="num text-sm">
                {trade.targets.map((t) => (
                  <span key={t.index} className={clsx('mr-2', t.status === 'HIT' && 'text-success line-through')}>
                    {money(t.price)}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
        </div>

        {options.length > 1 && (
          <Segmented<StopSheetMode>
            label="What to send"
            value={mode}
            onChange={(v) => {
              setMode(v);
              setConfirmLoosen(false);
              run.reset();
            }}
            options={options.map((o) => ({ value: o.value, label: o.label }))}
          />
        )}

        {mode === 'BREAKEVEN' &&
          (knownEntry ? (
            <p className="flex flex-wrap items-center gap-1.5 text-sm">
              <Flag className="size-4 text-muted" aria-hidden />
              SL <span className="num font-semibold">{money(stop)}</span>
              <ArrowRight className="size-3.5 text-subtle" aria-label="to" />
              <span className="num font-semibold text-stop">{money(knownEntry)}</span>
              <span className="text-muted">{trade.execution ? '(your recorded entry)' : '(the entry)'}</span>
            </p>
          ) : (
            <Field label="Entry price to move the SL to" hint="This trade was a range with no recorded entry.">
              {(c) => (
                <Input
                  {...c}
                  autoFocus
                  inputMode="decimal"
                  autoComplete="off"
                  className="num text-base font-semibold"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              )}
            </Field>
          ))}

        {mode === 'CUSTOM' && (
          <Field label="New stop-loss" hint={<>Currently {money(stop)}. The original stays in the history.</>}>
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

        {mode !== 'INSTRUCTION' && proposed && risk === 'TIGHTER' && (
          <p className="flex items-center gap-1.5 text-[13px] text-success">
            <ShieldCheck className="size-4" aria-hidden /> Moves the stop towards profit: less risk on the position.
          </p>
        )}
        {mode !== 'INSTRUCTION' && proposed && risk === 'SAME' && (
          <p className="text-[13px] text-muted">That is the current stop-loss already.</p>
        )}
        {mode !== 'INSTRUCTION' && loosens && (
          <div role="alert" className="rounded-lg bg-update-soft p-3 text-sm text-update">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="size-4" aria-hidden /> This loosens the stop-loss
            </p>
            <p className="mt-0.5">
              {money(proposed as string)} is further from profit than {money(stop)}: more risk on the position.
            </p>
            <label className="mt-2 flex min-h-9 items-center gap-2 font-medium">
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

        {mode !== 'INSTRUCTION' && proposed && risk !== 'SAME' && (
          <div className="rounded-lg bg-bg p-3 text-[13px]">
            <p className="text-xs font-medium text-muted">Members read (default wording)</p>
            <p className="mt-1 font-semibold">{trade.tradeType ? `${trade.tradeType} · ` : ''}SL Updated</p>
            <p className="num text-muted">
              {trade.direction} {trade.symbol}
              <br />
              SL: {money(stop)} → {money(proposed)}
            </p>
          </div>
        )}

        {mode !== 'INSTRUCTION' && (
          <Field label="Message (optional)" hint="Shown under the new stop-loss.">
            {(c) => (
              <Textarea {...c} rows={2} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
            )}
          </Field>
        )}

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
                    'min-h-9 rounded-full border px-3 text-[13px] transition-colors',
                    preset === p
                      ? 'border-gold/60 bg-gold-soft text-text'
                      : 'border-line text-muted hover:border-line-strong hover:text-text',
                  )}
                >
                  {TRAIL_INSTRUCTION_LABELS[p]}
                </button>
              ))}
            </div>
            <Field label="Instruction" hint="Edit freely. No stop-loss level changes; members get this as an update.">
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
            <p className="flex items-center gap-1.5 text-[13px] text-muted">
              <Navigation className="size-4 text-gold" aria-hidden />
              Members see it on the trade as the latest instruction until a newer one replaces it.
            </p>
          </>
        )}

        {!(run.error instanceof ApiError && run.error.code === 'STALE_VERSION') && <FormError error={run.error} />}
        <Button type="submit" variant="primary" size="lg" loading={run.isPending} disabled={!ready}>
          {mode === 'INSTRUCTION'
            ? 'Send instruction'
            : loosens
              ? 'Loosen SL and notify'
              : mode === 'BREAKEVEN'
                ? 'Move SL to entry and notify'
                : 'Update SL and notify'}
        </Button>
      </form>
    </Dialog>
  );
}
