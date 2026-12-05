import Ionicons from '@expo/vector-icons/Ionicons';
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
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, api } from '@/lib/api';
import { newKey } from '@/lib/ids';
import { DirectionBadge, PositionalBadge, TradeTypeBadge, TrialBadge } from '@/trade';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import { Button, Chip, Field, FormError, Notice, PriceField, Segmented, Sheet, T, ToggleRow, useToast } from '@/ui';

export type StopSheetMode = 'BREAKEVEN' | 'CUSTOM' | 'INSTRUCTION';

const ACTION: Record<StopSheetMode, string> = {
  BREAKEVEN: 'MOVE_STOP_BREAKEVEN',
  CUSTOM: 'MOVE_STOP',
  INSTRUCTION: 'TRAIL_INSTRUCTION',
};

/**
 * "Update SL / Trail SL": every way the desk changes or talks about a stop-loss, with the trade's levels in view.
 * A new price is recorded with the original kept; an instruction in words changes no price. Neither touches
 * anyone's orders at a broker. The same rules as the website, checked again by the server.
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
  const c = useColors();
  const client = useQueryClient();
  const toast = useToast();
  const allowed = trade.allowedActions as string[];
  const [mode, setMode] = useState<StopSheetMode>(
    allowed.includes(ACTION[initialMode]) ? initialMode : allowed.includes('MOVE_STOP') ? 'CUSTOM' : 'INSTRUCTION',
  );
  // One key per kind of change: a double tap or a retry after a lost answer applies it once.
  const [keys] = useState(() => ({ BREAKEVEN: newKey(), CUSTOM: newKey(), INSTRUCTION: newKey() }));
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
      toast({
        title: mode === 'INSTRUCTION' ? 'Instruction sent to subscribers' : 'Stop-loss updated and sent',
        tone: 'success',
      });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'STALE_VERSION') {
        toast({ title: 'This trade just changed', body: 'Check the latest state and try again.', tone: 'warning' });
        void client.invalidateQueries({ queryKey: ['admin', 'trade', trade.id] });
        onClose();
      }
      if (error instanceof ApiError && error.code === 'WIDENS_RISK') setConfirmLoosen(false);
    },
  });

  const ready =
    mode === 'INSTRUCTION'
      ? message.trim().length > 0
      : proposed !== null && risk !== 'SAME' && (!loosens || confirmLoosen);

  const options = (
    [
      { value: 'BREAKEVEN', label: 'SL to entry', action: 'MOVE_STOP_BREAKEVEN', testID: 'sl-mode-breakeven' },
      { value: 'CUSTOM', label: 'Custom SL', action: 'MOVE_STOP', testID: 'sl-mode-custom' },
      { value: 'INSTRUCTION', label: 'Instruction', action: 'TRAIL_INSTRUCTION', testID: 'sl-mode-instruction' },
    ] as const
  ).filter((o) => allowed.includes(o.action));

  const label =
    mode === 'INSTRUCTION'
      ? 'Send instruction'
      : loosens
        ? 'Loosen SL and notify'
        : mode === 'BREAKEVEN'
          ? 'Move SL to entry and notify'
          : 'Update SL and notify';

  return (
    <Sheet
      title="Update SL / Trail SL"
      subtitle="Members are notified. No order at any broker is changed."
      onClose={onClose}
      testID="stop-loss-sheet"
      footer={
        <>
          {!(run.error instanceof ApiError && run.error.code === 'STALE_VERSION') && <FormError error={run.error} />}
          <Button
            testID="action-submit"
            heavy
            large
            variant={loosens ? 'danger' : 'primary'}
            label={label}
            loading={run.isPending}
            disabled={!ready}
            onPress={() => run.mutate()}
          />
        </>
      }
    >
      <View style={[styles.summary, { backgroundColor: c.raised, borderColor: c.line }]}>
        <View style={styles.row}>
          <DirectionBadge direction={trade.direction} />
          <T v="strong">{trade.symbol}</T>
          <TradeTypeBadge type={trade.tradeType} />
          <PositionalBadge category={trade.category} />
          <TrialBadge trial={trade.publishMode === 'TRIAL'} />
          <View style={{ flex: 1 }} />
          <T v="caption" c="subtle" num>
            {trade.ref}
          </T>
        </View>
        <View style={styles.levels}>
          <View style={styles.level}>
            <T v="caption" c="muted">
              Entry
            </T>
            <T v="small" num style={styles.bold}>
              {trade.entryType === 'RANGE'
                ? `${money(trade.entryLow)} – ${money(trade.entryHigh)}`
                : money(trade.entryLow)}
            </T>
          </View>
          <View style={styles.level}>
            <T v="caption" c="muted">
              Current SL
            </T>
            <T v="price" c="stop" testID="sheet-current-sl">
              {money(stop)}
            </T>
          </View>
          {trade.originalStopLoss && trade.originalStopLoss !== stop ? (
            <View style={styles.level}>
              <T v="caption" c="muted">
                Original SL
              </T>
              <T v="small" c="muted" num strike>
                {money(trade.originalStopLoss)}
              </T>
            </View>
          ) : null}
          <View style={styles.level}>
            <T v="caption" c="muted">
              Targets
            </T>
            <T v="small" num>
              {trade.targets.map((t) => money(t.price)).join('  ')}
            </T>
          </View>
        </View>
      </View>

      {options.length > 1 && (
        <Segmented<StopSheetMode>
          label="What to send"
          value={mode}
          onChange={(v) => {
            setMode(v);
            setConfirmLoosen(false);
            run.reset();
          }}
          options={options.map((o) => ({ value: o.value, label: o.label, testID: o.testID }))}
        />
      )}

      {mode === 'BREAKEVEN' &&
        (knownEntry ? (
          <View style={styles.row}>
            <T c="muted">SL</T>
            <T v="price">{money(stop)}</T>
            <Ionicons name="arrow-forward" size={14} color={c.subtle} accessibilityLabel="to" />
            <T v="price" c="stop">
              {money(knownEntry)}
            </T>
            <T v="small" c="muted">
              {trade.execution ? '(your recorded entry)' : '(the entry)'}
            </T>
          </View>
        ) : (
          <PriceField
            testID="breakeven-price"
            big
            label="Entry price to move the SL to"
            value={price}
            onChange={setPrice}
            autoFocus
            hint="This trade was a range with no recorded entry."
          />
        ))}

      {mode === 'CUSTOM' && (
        <PriceField
          testID="stop-price"
          big
          label="New stop-loss"
          value={price}
          onChange={(v) => {
            setPrice(v);
            setConfirmLoosen(false);
          }}
          autoFocus
          hint={`Currently ${money(stop)}. The original stays in the history.`}
        />
      )}

      {mode !== 'INSTRUCTION' && proposed && risk === 'TIGHTER' && (
        <View style={styles.row}>
          <Ionicons name="shield-checkmark" size={16} color={c.success} />
          <T v="small" c="success" style={{ flex: 1 }}>
            Moves the stop towards profit: less risk on the position.
          </T>
        </View>
      )}
      {mode !== 'INSTRUCTION' && proposed && risk === 'SAME' && (
        <T v="small" c="muted">
          That is the current stop-loss already.
        </T>
      )}
      {mode !== 'INSTRUCTION' && loosens && proposed && (
        <Notice tone="update" icon="warning" title="This loosens the stop-loss">
          {`${money(proposed)} is further from profit than ${money(stop)}: more risk on the position.`}
        </Notice>
      )}
      {mode !== 'INSTRUCTION' && loosens && (
        <ToggleRow
          testID="confirm-loosen"
          label="I mean to loosen it"
          value={confirmLoosen}
          onChange={setConfirmLoosen}
        />
      )}

      {mode !== 'INSTRUCTION' && proposed && risk !== 'SAME' && (
        <View style={[styles.preview, { backgroundColor: c.raised }]} testID="sl-preview">
          <T v="caption" c="muted">
            Members read (default wording)
          </T>
          <T v="strong">{`${trade.tradeType ? `${trade.tradeType} · ` : ''}SL Updated`}</T>
          <T v="small" c="muted" num>
            {`${trade.direction} ${trade.symbol}\nSL: ${money(stop)} → ${money(proposed)}`}
          </T>
        </View>
      )}

      {mode !== 'INSTRUCTION' && (
        <Field
          testID="action-comment"
          label="Message (optional)"
          hint="Shown under the new stop-loss."
          value={comment}
          onChangeText={setComment}
          multiline
          maxLength={1000}
        />
      )}

      {mode === 'INSTRUCTION' && (
        <>
          <View style={styles.wrap} accessibilityLabel="Ready-made instructions">
            {TRAIL_INSTRUCTION_PRESETS.map((p) => (
              <Chip
                key={p}
                testID={`preset-${p}`}
                label={TRAIL_INSTRUCTION_LABELS[p]}
                on={preset === p}
                onPress={() => {
                  setPreset(p);
                  setMessage(trailInstructionText(p, trade.direction));
                }}
              />
            ))}
          </View>
          <Field
            testID="instruction-text"
            label="Instruction"
            hint="Edit freely. No stop-loss level changes; members get this as an update."
            value={message}
            onChangeText={setMessage}
            multiline
            maxLength={500}
          />
          <View style={styles.row}>
            <Ionicons name="navigate" size={16} color={c.gold} />
            <T v="small" c="muted" style={{ flex: 1 }}>
              Members see it on the trade as the latest instruction until a newer one replaces it.
            </T>
          </View>
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  summary: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: space.md, gap: space.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  levels: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.sm, columnGap: space.lg },
  level: { minWidth: '40%', flexGrow: 1 },
  bold: { fontWeight: '600' },
  preview: { borderRadius: radius.sm, padding: space.md, gap: 2 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
