'use client';

import { X } from 'lucide-react';

/** A filter that is on, with a way to take it off. */
export function FilterChip({ children, onRemove }: { children: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove filter: ${children}`}
      className="inline-flex min-h-8 items-center gap-1 rounded-full border border-line-strong bg-raised pl-3 pr-2 text-[13px] font-medium hover:border-text/50"
    >
      {children}
      <X className="size-3.5 text-muted" aria-hidden />
    </button>
  );
}
