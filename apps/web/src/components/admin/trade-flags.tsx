'use client';

import { POSITIONAL_SUBLABEL, type Priority, type TradeCategory } from '@signaldesk/domain';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';

/**
 * Two independent choices every new trade carries, in one compact row: positional or regular, and priority or
 * standard. Each is its own switch; neither implies the other (a positional trade is not automatically priority).
 * The defaults are regular and standard. Trial or live is chosen apart, as where the trade is published to.
 */
export function TradeFlags({
  category,
  priority,
  onCategory,
  onPriority,
}: {
  category: TradeCategory;
  priority: Priority;
  onCategory: (value: TradeCategory) => void;
  onPriority: (value: Priority) => void;
}) {
  const positional = category === 'POSITIONAL';
  const urgent = priority === 'PRIORITY';
  const notes = [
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
