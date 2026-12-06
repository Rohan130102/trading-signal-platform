/*
 * Calendar dates (YYYY-MM-DD) in one fixed style, the same on the server and in the browser, so the page never
 * changes as it loads. They are dates on the desk's calendar, so no time zone applies.
 */
const SHORT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const MONTH_LONG = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const asUtc = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00Z`);

/** 3 Nov */
export const shortDate = (date: string) => SHORT.format(asUtc(date));
/** 3 Nov 2026 */
export const longDate = (date: string) => LONG.format(asUtc(date));
/** Nov 2026 */
export const monthLabel = (date: string) => MONTH.format(asUtc(date));
/** November 2026 */
export const monthLong = (date: string) => MONTH_LONG.format(asUtc(date));
