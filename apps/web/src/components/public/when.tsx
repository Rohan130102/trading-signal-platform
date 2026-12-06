'use client';

import { formatDateTime } from '@signaldesk/domain';
import { useSyncExternalStore } from 'react';

const noSubscription = () => () => undefined;

/** False while the server renders and during hydration, true in the browser afterwards. */
export const useInBrowser = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

/** In the reader's own time zone. The server renders UTC, and the browser replaces it when it takes over. */
export function When({ iso }: { iso: string | null }) {
  const inBrowser = useInBrowser();
  if (!iso) return <span className="text-subtle">–</span>;
  return <time dateTime={iso}>{inBrowser ? formatDateTime(iso) : `${iso.slice(0, 16).replace('T', ' ')} UTC`}</time>;
}
