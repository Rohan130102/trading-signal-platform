'use client';

import { POSITIONAL_SUBLABEL, type Priority, type PublishMode, type TradeCategory } from '@signaldesk/domain';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';

/**
 * The three independent choices every new trade carries, in one compact row: positional or regular, priority or
 * standard, trial or live. Each is its own switch; none implies another (a positional trade is not automatically
 * priority, and a trial can be either). The defaults are regular, standard and live.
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
  publishMode: PublishMode;
  onCategory: (value: TradeCategory) => void;
  onPriority: (value: Priority) => void;
  onPublishMode: (value: PublishMode) => void;
  /** Publishing a trial for real: this one is live by definition. */
  trialLocked?: boolean;
}) {
  const positional = category === 'POSITIONAL';
  const urgent = priority === 'PRIORITY';
  const trial = publishMode === 'TRIAL';
  const notes = [
    trial && 'Trial: only administrators see it and get its alerts. It never counts in results, and stays a trial.',
    positional && `Positional (${POSITIONAL_SUBLABEL}): listed apart for subscribers, with its own risk note.`,
    urgent && 'Priority: louder alerts. It says nothing about how likely the trade is to work.',
  ].filter(Boolean) as string[];
  return (
    <div>
      <div role="group" aria-label="Trade options" className="flex flex-wrap gap-1.5">
        <Flag
          label="Positional"
          on={positional}
          onChange={(v) => onCategory(v ? 'POSITIONAL' : 'REGULAR')}
          onClassName="border-gold/60 bg-gold-soft text-gold"
        />
        <Flag
          label="Priority"
          on={urgent}
          onChange={(v) => onPriority(v ? 'PRIORITY' : 'NORMAL')}
          onClassName="border-update/50 bg-update-soft text-update"
        />
        <Flag
          label="Trial"
          on={trial}
          disabled={trialLocked}
          onChange={(v) => onPublishMode(v ? 'TRIAL' : 'LIVE')}
          onClassName="border-dashed border-text/60 bg-neutral-soft text-text"
        />
      </div>
      {notes.length > 0 && (
        <ul className="mt-2 flex flex-col gap-0.5 text-xs text-muted">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Flag({
  label,
  on,
  onChange,
  onClassName,
  disabled,
}: {
  label: string;
  on: boolean;
  onChange: (value: boolean) => void;
  onClassName: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx(
        'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors max-md:min-h-11 disabled:cursor-not-allowed disabled:opacity-45',
        on ? onClassName : 'border-line text-muted hover:border-line-strong hover:text-text',
      )}
    >
      <span
        aria-hidden
        className={clsx(
          'grid size-3.5 place-items-center rounded-[4px] border',
          on ? 'border-current bg-current' : 'border-line-strong',
        )}
      >
        {on && <Check className="size-2.5 text-surface" strokeWidth={3.5} />}
      </span>
      {label}
    </button>
  );
}
