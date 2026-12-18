import Ionicons from '@expo/vector-icons/Ionicons';
import {
  currencySymbol,
  type Direction,
  explainReturns,
  formatExpiry,
  formatRoi,
  type OptionContract,
  optionStrategyLabel,
  RETURNS_DISCLAIMER,
  RETURNS_GAP_TEXT,
  toDec,
  type TradeReturns,
} from '@signaldesk/domain';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from '@/lib/haptics';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import { T, type TextVariant } from '@/ui';

/** The colour of a net return: profit green, loss red, plain for breakeven. */
export function roiTone(value: string | null | undefined): 'success' | 'stop' | undefined {
  if (!value) return undefined;
  const d = toDec(value);
  return d.greaterThan(0) ? 'success' : d.lessThan(0) ? 'stop' : undefined;
}

/** "+56.10% net ROI", or nothing when the trade has no net return. */
export function NetRoi({ returns, v = 'small' }: { returns: TradeReturns | null | undefined; v?: TextVariant }) {
  if (!returns?.netRoiPct) return null;
  // A loss held at the instrument's maximum says so: "−100.00% net ROI · max loss".
  const limited = returns.lossLimited && returns.netRoiBeforeLimitPct !== null;
  return (
    <T v={v} num c={roiTone(returns.netRoiPct) ?? 'text'} style={{ fontWeight: '700' }} testID="net-roi">
      {formatRoi(returns.netRoiPct)}
      <T v="caption" c="muted">
        {limited ? ' net ROI · max loss' : ' net ROI'}
      </T>
    </T>
  );
}

/** "Buy Call · Expiry 24 DEC": the side of an options trade, beside its contract name. */
export function OptionLine({ direction, option }: { direction: Direction; option: OptionContract | null | undefined }) {
  if (!option) return null;
  return (
    <T v="small" c="muted" num testID="option-line">
      {`${optionStrategyLabel(direction, option.right)} · Expiry ${formatExpiry(option.expiry)}`}
    </T>
  );
}

/** "How this return is calculated": closed until tapped, with every step and the assumptions. */
export function ReturnsDetails({
  returns,
  precision,
  currency,
}: {
  returns: TradeReturns;
  precision: number;
  currency: string;
}) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const { lines, notes } = explainReturns(returns, {
    pricePrecision: precision,
    currencySymbol: currencySymbol(currency),
  });
  return (
    <View style={[styles.box, { borderColor: c.line }]} testID="returns-details">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel="How this return is calculated"
        testID="returns-details-toggle"
        onPress={() => {
          haptics.selection();
          setOpen((o) => !o);
        }}
        style={styles.header}
      >
        <T v="small" c="muted" style={{ fontWeight: '600', flex: 1 }}>
          How this return is calculated
        </T>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={c.muted} />
      </Pressable>
      {open && (
        <View style={[styles.body, { borderTopColor: c.line }]}>
          {lines.map((line) =>
            line.label === 'Formula' ? (
              <T key={line.label} v="caption" c="subtle" num>
                {line.value}
              </T>
            ) : (
              <View key={line.label} style={styles.line}>
                <T v="small" c="muted">
                  {line.label}
                </T>
                <T v="small" num style={styles.value}>
                  {line.value}
                </T>
              </View>
            ),
          )}
          <View style={{ gap: 4, marginTop: space.xs }}>
            {[...notes, RETURNS_DISCLAIMER].map((note) => (
              <T key={note} v="caption" c="subtle">
                {note}
              </T>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

/** Why a closed trade shows no percentage, in one line. */
export function ReturnsGapNote({ returns }: { returns: TradeReturns | null | undefined }) {
  if (!returns || returns.netRoiPct || !returns.gap || returns.gap === 'NOT_FINISHED') return null;
  return (
    <T v="caption" c="subtle">
      {RETURNS_GAP_TEXT[returns.gap]}
    </T>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: 10,
    minHeight: 44,
  },
  body: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    gap: 6,
  },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  value: { textAlign: 'right', flexShrink: 1 },
});
