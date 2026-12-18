'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';

/**
 * Filters kept in the page's address as well as on screen, so opening a trade and coming back, reloading, or
 * sharing the link shows the same list. The address is updated in place (no navigation, no new history entry),
 * and typing stays local, so the cursor never jumps.
 */
export function useUrlFilters<T extends Record<string, string>>(defaults: T) {
  const params = useSearchParams();
  const pathname = usePathname();
  const [values, setValues] = useState<T>(() => {
    const read = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof T & string)[]) {
      const value = params.get(key);
      if (value !== null) read[key] = value as T[typeof key];
    }
    return read;
  });
  const update = useCallback(
    (patch: Partial<T>) => {
      setValues((current) => {
        const next = { ...current, ...patch };
        const query = new URLSearchParams(window.location.search);
        for (const [key, value] of Object.entries(next)) {
          if (value && value !== defaults[key]) query.set(key, value);
          else query.delete(key);
        }
        const search = query.toString();
        window.history.replaceState(window.history.state, '', search ? `${pathname}?${search}` : pathname);
        return next;
      });
    },
    [defaults, pathname],
  );
  return [values, update] as const;
}
