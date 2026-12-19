import Ionicons from '@expo/vector-icons/Ionicons';
import { POSITIONAL_SUBLABEL, type Priority, type PublishMode, type TradeCategory } from '@signaldesk/domain';
import { Pressable, StyleSheet, View } from 'react-native';
import { haptics } from '@/lib/haptics';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import { T } from '@/ui';

/**
 * Independent choices a new trade carries, in one compact row: positional or regular, priority or standard, and,
 * where the screen does not ask "Publish to" on its own, trial or live. None implies another: a positional trade is
 * not automatically priority, and a trial can be either. The defaults are regular, standard and live.
 */
export function TradeFlags({
  category,
  priority,
  publishMode,
  onCategory,
  onPriority,
  onPublishMode,
  trialLocked,
}: {
  category: TradeCategory;
  priority: Priority;
  publishMode?: PublishMode;
  onCategory: (value: TradeCategory) => void;
  onPriority: (value: Priority) => void;
  /** Leave out when the screen asks where it is published separately: the Trial flag is then not shown. */
  onPublishMode?: (value: PublishMode) => void;
  /** Publishing a trial for real: this one is live by definition. */
  trialLocked?: boolean;
}) {
  const c = useColors();
  const positional = category === 'POSITIONAL';
  const urgent = priority === 'PRIORITY';
  const trial = publishMode === 'TRIAL' && Boolean(onPublishMode);
  const notes = [
    trial && 'Trial: only administrators see it and get its alerts. It never counts in results, and stays a trial.',
    positional && `Positional (${POSITIONAL_SUBLABEL}): listed apart for subscribers, with its own risk note.`,
    urgent && 'Priority: louder alerts. It says nothing about how likely the trade is to work.',
  ].filter(Boolean) as string[];
  return (
    <View style={{ gap: space.xs }}>
      <View style={styles.row} accessibilityLabel="Trade options">
        <Flag
          testID="flag-positional"
          label="Positional"
          on={positional}
          color={c.gold}
          soft={c.goldSoft}
          onChange={(v) => onCategory(v ? 'POSITIONAL' : 'REGULAR')}
        />
        <Flag
          testID="flag-priority"
          label="Priority"
          on={urgent}
          color={c.update}
          soft={c.updateSoft}
          onChange={(v) => onPriority(v ? 'PRIORITY' : 'NORMAL')}
        />
        {onPublishMode && (
          <Flag
            testID="flag-trial"
            label="Trial"
            on={trial}
            color={c.text}
            soft={c.neutralSoft}
            dashed
            disabled={trialLocked}
            onChange={(v) => onPublishMode(v ? 'TRIAL' : 'LIVE')}
          />
        )}
      </View>
      {notes.map((note) => (
        <T key={note} v="caption" c="muted">
          {note}
        </T>
      ))}
    </View>
  );
}

function Flag({
  testID,
  label,
  on,
  color,
  soft,
  dashed,
  disabled,
  onChange,
}: {
  testID: string;
  label: string;
  on: boolean;
  color: string;
  soft: string;
  dashed?: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const c = useColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled: Boolean(disabled) }}
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => {
        haptics.selection();
        onChange(!on);
      }}
      style={({ pressed }) => [
        styles.flag,
        {
          borderColor: on ? color : c.line,
          backgroundColor: on ? soft : c.raised,
          borderStyle: dashed && on ? 'dashed' : 'solid',
          opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        },
      ]}
    >
      <Ionicons name={on ? 'checkbox' : 'square-outline'} size={15} color={on ? color : c.muted} />
      <T v="small" style={{ fontWeight: '600', color: on ? color : c.muted }} numberOfLines={1}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  flag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
});
