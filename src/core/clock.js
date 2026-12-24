// Local calendar day helpers for budgets and other "today" checks.
// Ledger timestamps stay UTC ISO; these shift a Date by a zone offset to get YYYY-MM-DD.

/** East of UTC is positive (e.g. +540 for UTC+9). */
export function localDay(date, offsetMinutes) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/** Same sign as localDay offsets: east positive. */
export function systemOffsetMinutes(date = new Date()) {
  return -date.getTimezoneOffset();
}
