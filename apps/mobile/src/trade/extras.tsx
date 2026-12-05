import Ionicons from '@expo/vector-icons/Ionicons';
import {
  currencySymbol,
  type FeedEvent,
  formatDateTime,
  formatPrice,
  formatRelative,
  type LatestInstruction,
  STOP_CHANGE_LABELS,
  stopHistory,
  TRADE_TYPE_LABELS,
  type TradeType,
} from '@signaldesk/domain';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from '@/lib/haptics';
import { useColors } from '@/theme';
import type { Palette } from '@/theme/tokens';
import { radius, space } from '@/theme/tokens';
import { T } from '@/ui';

const typeColor = (c: Palette, type: TradeType) =>
  ({ SCALPING: c.scalping, INTRADAY: c.intraday, SWING: c.swing })[type];

/**
 * Scalping, Intraday or Swing, as an outlined chip so it never reads as a direction or a status. Trades from
 * before types existed have none and show nothing.
 */
export function TradeTypeBadge({ type }: { type: TradeType | null | undefined }) {
  const c = useColors();
  if (!type) return null;
  const color = typeColor(c, type);
  return (
    <View
      testID={`trade-type-badge-${type}`}
      accessibilityLabel={`${TRADE_TYPE_LABELS[type]} trade`}
      style={[styles.type, { borderColor: color }]}
    >
      <T v="caption" style={{ color, fontWeight: '700', letterSpacing: 0.5 }} numberOfLines={1}>
        {type}
      </T>
    </View>
  );
}

/** The latest instruction in words: gold for a trailing instruction, amber for an urgent one. */
export function InstructionNote({ instruction, compact }: { instruction: LatestInstruction; compact?: boolean }) {
  const c = useColors();
  const color = instruction.urgent ? c.update : c.gold;
  return (
    <View
      testID="latest-instruction"
      accessible
      accessibilityLabel={`${instruction.urgent ? 'Urgent instruction' : 'Trailing instruction'}: ${instruction.message}`}
      style={[
        styles.note,
        { backgroundColor: instruction.urgent ? c.updateSoft : c.goldSoft, borderLeftColor: color },
        compact && { paddingVertical: 6 },
      ]}
    >
      <Ionicons name={instruction.urgent ? 'warning' : 'navigate'} size={14} color={color} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 1 }}>
        <T v="small" style={{ fontWeight: '600' }} numberOfLines={compact ? 2 : undefined}>
          {instruction.message}
        </T>
        {!compact && (
          <T v="caption" c="subtle">
            {instruction.urgent ? 'Urgent instruction' : 'Trailing instruction'} · {formatRelative(instruction.at)}
          </T>
        )}
      </View>
    </View>
  );
}

/**
 * The stop-loss as it stands, large, with the original kept beside it, when it last changed, the latest
 * instruction, and every earlier change on request. Read from published updates only.
 */
export function StopPanel({
  stopLoss,
  originalStopLoss,
  stopUpdatedAt,
  latestInstruction,
  precision,
  quoteCurrency,
  events,
}: {
  stopLoss: string | null;
  originalStopLoss: string | null;
  stopUpdatedAt: string | null;
  latestInstruction: LatestInstruction | null;
  precision: number;
  quoteCurrency: string;
  events: FeedEvent[];
}) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  if (stopLoss === null) return null;
  const money = (v: string) => `${currencySymbol(quoteCurrency)}${formatPrice({ pricePrecision: precision }, v)}`;
  const history = stopHistory(events).filter((change) => change.kind !== 'ACTIVATION');
  const moved = originalStopLoss !== null && originalStopLoss !== stopLoss;
  return (
    <View testID="stop-panel" style={[styles.panel, { backgroundColor: c.raised, borderColor: c.line }]}>
      <View style={styles.panelTop}>
        <View accessible accessibilityLabel={`Current stop-loss ${money(stopLoss)}`} style={{ flexShrink: 1 }}>
          <T v="caption" c="muted">
            Current stop-loss
          </T>
          <T v="bigPrice" c="stop" testID="stop-current">
            {money(stopLoss)}
          </T>
        </View>
        <View style={styles.panelMeta}>
          {moved && (
            <View accessible accessibilityLabel={`Original stop-loss ${money(originalStopLoss)}`}>
              <T v="caption" c="muted" style={{ textAlign: 'right' }}>
                Original
              </T>
              <T v="small" c="muted" num strike style={{ textAlign: 'right' }} testID="stop-original">
                {money(originalStopLoss)}
              </T>
            </View>
          )}
          <View>
            <T v="caption" c="muted" style={{ textAlign: 'right' }}>
              Last updated
            </T>
            <T v="small" style={{ textAlign: 'right' }}>
              {stopUpdatedAt ? formatRelative(stopUpdatedAt) : 'Not changed'}
            </T>
          </View>
        </View>
      </View>
      {latestInstruction && <InstructionNote instruction={latestInstruction} />}
      {history.length > 0 && (
        <View style={[styles.history, { borderTopColor: c.line }]}>
          <Pressable
            testID="stop-history-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => {
              haptics.selection();
              setOpen((v) => !v);
            }}
            style={styles.historyToggle}
          >
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color={c.muted} />
            <T v="small" c="muted" style={{ fontWeight: '600' }}>
              Stop-loss history ({history.length})
            </T>
          </Pressable>
          {open &&
            history.map((change) => (
              <View key={`${change.at}-${change.to}`} style={styles.historyRow}>
                <T v="small" c="muted" num>
                  {change.from ? money(change.from) : '–'}
                </T>
                <Ionicons name="arrow-forward" size={12} color={c.subtle} accessibilityLabel="changed to" />
                <T v="small" num style={{ fontWeight: '700' }}>
                  {money(change.to)}
                </T>
                <T v="caption" c="subtle" style={{ flex: 1 }} numberOfLines={1}>
                  {STOP_CHANGE_LABELS[change.kind]}
                </T>
                <T v="caption" c="subtle" num>
                  {formatDateTime(change.at)}
                </T>
              </View>
            ))}
        </View>
      )}
      <T v="caption" c="subtle">
        Published levels for you to act on yourself. No order at any broker is placed or changed.
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  type: {
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  note: {
    flexDirection: 'row',
    gap: space.sm,
    borderLeftWidth: 3,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: space.sm,
  },
  panel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: space.md, gap: space.sm },
  panelTop: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.md },
  panelMeta: { flexDirection: 'row', gap: space.lg },
  history: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.xs, gap: 6 },
  historyToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 40 },
  historyRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
});
