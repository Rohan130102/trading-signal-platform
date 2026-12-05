import { toDec, type DecimalString } from './decimal.js';
import type { FeedEvent } from './dto.js';
import type { Direction } from './signal.js';

/**
 * Stop-loss updates as the desk sends them and subscribers read them. Two different things, kept apart:
 * a new stop-loss price (recorded, with the old one kept) and an instruction in words about trailing,
 * which changes no price. Neither modifies anyone's orders at a broker: the platform only communicates.
 */

export const TRAIL_INSTRUCTION_PRESETS = [
  'TRAIL_TO_COST',
  'TRAIL_BELOW_SWING',
  'BOOK_PARTIAL_AND_TRAIL',
  'TRAIL_CLOSELY',
  'HOLD_WITH_TRAIL',
] as const;
export type TrailInstructionPreset = (typeof TRAIL_INSTRUCTION_PRESETS)[number];

/** The ready-made wording, which the desk can still edit before sending. */
export function trailInstructionText(preset: TrailInstructionPreset, direction: Direction): string {
  switch (preset) {
    case 'TRAIL_TO_COST':
      return 'Trail your stop-loss to cost.';
    case 'TRAIL_BELOW_SWING':
      return direction === 'BUY'
        ? 'Trail your stop-loss below the latest swing low.'
        : 'Trail your stop-loss above the latest swing high.';
    case 'BOOK_PARTIAL_AND_TRAIL':
      return 'Book partial profit and trail the stop-loss for the rest.';
    case 'TRAIL_CLOSELY':
      return 'Keep a tight trailing stop-loss from here.';
    case 'HOLD_WITH_TRAIL':
      return 'Hold the position and keep trailing the stop-loss.';
  }
}

export const TRAIL_INSTRUCTION_LABELS: Record<TrailInstructionPreset, string> = {
  TRAIL_TO_COST: 'Trail to cost',
  TRAIL_BELOW_SWING: 'Trail past swing',
  BOOK_PARTIAL_AND_TRAIL: 'Book partial, trail rest',
  TRAIL_CLOSELY: 'Trail closely',
  HOLD_WITH_TRAIL: 'Hold and trail',
};

export type StopChangeRisk = 'TIGHTER' | 'LOOSER' | 'SAME';

/**
 * Whether a new stop-loss lowers the risk on the position (moves towards profit) or raises it. A BUY
 * protects more as its stop rises; a SELL as its stop falls.
 */
export function stopChangeRisk(direction: Direction, current: DecimalString, proposed: DecimalString): StopChangeRisk {
  const from = toDec(current);
  const to = toDec(proposed);
  if (to.equals(from)) return 'SAME';
  const tighter = direction === 'BUY' ? to.greaterThan(from) : to.lessThan(from);
  return tighter ? 'TIGHTER' : 'LOOSER';
}

export interface StopChange {
  /** When the change was published. */
  at: string;
  from: DecimalString | null;
  to: DecimalString;
  /** What caused it: an update, a move to the entry, a trail, a correction, or the activation of the trade. */
  kind: 'UPDATE' | 'BREAKEVEN' | 'TRAIL' | 'CORRECTION' | 'ACTIVATION';
}

/**
 * Every change of the stop-loss, newest first, read from the trade's own published updates: each carries
 * the stop-loss as it stood afterwards. Nothing is inferred beyond what was published.
 */
export function stopHistory(events: readonly FeedEvent[]): StopChange[] {
  const ordered = [...events].filter((e) => e.payload.after !== undefined).sort((a, b) => a.seq - b.seq);
  const changes: StopChange[] = [];
  let current: DecimalString | null | undefined;
  for (const event of ordered) {
    const after = event.payload.after?.stopLoss ?? null;
    if (current === undefined) {
      current = after;
      continue;
    }
    if (after !== null && after !== current) {
      changes.push({ at: event.createdAt, from: current, to: after, kind: changeKind(event) });
    }
    current = after;
  }
  return changes.reverse();
}

function changeKind(event: FeedEvent): StopChange['kind'] {
  if (event.type === 'CORRECTION') return 'CORRECTION';
  if (event.type === 'ENTRY_ACTIVATED') return 'ACTIVATION';
  if (event.payload.stopKind === 'BREAKEVEN') return 'BREAKEVEN';
  if (event.payload.stopKind === 'TRAIL') return 'TRAIL';
  return 'UPDATE';
}

export const STOP_CHANGE_LABELS: Record<StopChange['kind'], string> = {
  UPDATE: 'Updated',
  BREAKEVEN: 'Moved to entry',
  TRAIL: 'Trailed',
  CORRECTION: 'Corrected',
  ACTIVATION: 'Set at activation',
};

export interface LatestInstruction {
  message: string;
  at: string;
  /** Sent as an urgent instruction rather than a trailing one. */
  urgent: boolean;
}

/** The newest instruction in words among these updates, if any. */
export function latestInstruction(events: readonly FeedEvent[]): LatestInstruction | null {
  let found: FeedEvent | null = null;
  for (const event of events) {
    if (event.type !== 'TRAIL_INSTRUCTION' && event.type !== 'URGENT_INSTRUCTION') continue;
    if (!found || event.seq > found.seq) found = event;
  }
  if (!found?.payload.message) return null;
  return { message: found.payload.message, at: found.createdAt, urgent: found.type === 'URGENT_INSTRUCTION' };
}
