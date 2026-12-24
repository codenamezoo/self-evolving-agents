import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDay, systemOffsetMinutes } from '../src/core/clock.js';

test('localDay shifts by offsetMinutes (east positive)', () => {
  // 2025-12-06T20:00Z is still Dec 6 in UTC, but Dec 7 05:00 in UTC+9.
  const d = new Date('2025-12-06T20:00:00.000Z');
  assert.equal(localDay(d, 0), '2025-12-06');
  assert.equal(localDay(d, 540), '2025-12-07');
  // UTC-5: 2025-12-06T03:00Z -> Dec 5 22:00 local
  assert.equal(localDay(new Date('2025-12-06T03:00:00.000Z'), -300), '2025-12-05');
});

test('systemOffsetMinutes is the negation of getTimezoneOffset', () => {
  const d = new Date('2025-06-15T12:00:00.000Z');
  assert.equal(systemOffsetMinutes(d), -d.getTimezoneOffset());
});
