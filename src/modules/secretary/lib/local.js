// Local wall-clock helpers. Offset is east-positive minutes (same as src/core/clock.js).

import { localDay, systemOffsetMinutes } from '../../../core/clock.js';

export { localDay, systemOffsetMinutes };

/** Resolve the module's local offset: ctx.offsetMinutes() when present, else system. */
export function resolveOffset(ctx) {
  if (typeof ctx.offsetMinutes === 'function') return ctx.offsetMinutes();
  return systemOffsetMinutes(ctx.now());
}

/** Local Y/M/D/H/M parts for a Date under the given offset. */
export function localParts(date, offsetMinutes) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    H: shifted.getUTCHours(),
    M: shifted.getUTCMinutes(),
    S: shifted.getUTCSeconds(),
    // Mon=0 … Sun=6
    weekday: (shifted.getUTCDay() + 6) % 7,
  };
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatDate(y, m, d) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function formatDateTime(y, m, d, H, M) {
  return `${formatDate(y, m, d)}T${pad2(H)}:${pad2(M)}`;
}

/** Instant (UTC Date) for a local wall-clock moment. */
export function localToUtc(y, m, d, H, M, offsetMinutes) {
  return new Date(Date.UTC(y, m - 1, d, H, M, 0) - offsetMinutes * 60 * 1000);
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function isRealDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= daysInMonth(y, m);
}

/** Add calendar days to a Y-M-D triple. */
export function addDays(y, m, d, n) {
  const utc = Date.UTC(y, m - 1, d) + n * 86400000;
  const x = new Date(utc);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
}

/** Monday (weekday 0) of the week containing y-m-d. Weeks start Monday. */
export function mondayOf(y, m, d) {
  const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(y, m, d, -wd);
}

/** Nth occurrence of weekday (Mon=0…Sun=6) in month; n=-1 means last. */
export function nthWeekdayOfMonth(y, m, weekday, n) {
  if (n === -1) {
    const last = daysInMonth(y, m);
    const wd = (new Date(Date.UTC(y, m - 1, last)).getUTCDay() + 6) % 7;
    const back = (wd - weekday + 7) % 7;
    return { y, m, d: last - back };
  }
  const firstWd = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const day1 = 1 + ((weekday - firstWd + 7) % 7);
  const d = day1 + (n - 1) * 7;
  if (d > daysInMonth(y, m)) return null;
  return { y, m, d };
}
