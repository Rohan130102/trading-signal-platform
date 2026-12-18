'use client';

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';

/** The page shown before this one in the app, when the member got here by moving around the app. */
let previous: string | null = null;
let current: string | null = null;
const listeners = new Set<() => void>();

/** Called once by the app's shell: remembers where the member came from. */
export function useTrackAppPath() {
  const pathname = usePathname();
  useEffect(() => {
    if (current === pathname) return;
    previous = current;
    current = pathname;
    for (const notify of listeners) notify();
  }, [pathname]);
}

function usePrevious() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => previous,
    () => null,
  );
}

const PLACES: [string, string][] = [
  ['/app/history', 'History'],
  ['/app/alerts', 'Alerts'],
  ['/app/news', 'News'],
  ['/app/account', 'Account'],
];

/**
 * "← History", "← Alerts" or "← Signals": back to where the member came from, with its filters and scroll as
 * they left them. Opened from a notification or a link, it goes to Signals.
 */
export function BackToList() {
  const router = useRouter();
  const from = usePrevious();
  const place = from ? PLACES.find(([path]) => from.startsWith(path)) : undefined;
  const [href, label] = place ?? ['/app', 'Signals'];
  const inApp = from !== null && from.startsWith('/app') && !from.startsWith('/app/trades/');
  return (
    <Link
      href={href}
      onClick={(event) => {
        if (!inApp || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        router.back();
      }}
      className="-ml-1 inline-flex min-h-9 items-center gap-1 rounded px-1 text-[13px] text-muted hover:text-text"
    >
      <ArrowLeft className="size-3.5" aria-hidden /> {label}
    </Link>
  );
}
