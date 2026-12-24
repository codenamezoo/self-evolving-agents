// URL normalize (for merging hits). The address rules live in core (src/core/net.js) —
// ctx.fetch enforces them on every hop; urlAllowed here is only the early, lookup-free check.

export { urlAllowed } from '../../../core/net.js';

export function normalizeUrl(raw) {
  const u = new URL(raw);
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  let pathname = u.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  const q = u.search || '';
  return `${u.protocol}//${u.host}${pathname}${q}`;
}
