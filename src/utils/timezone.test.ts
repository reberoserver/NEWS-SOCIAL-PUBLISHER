import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatKigaliDateTime,
  getKigaliDateAndTimeParts,
  getMonthGridDays,
  getWeekDaysFromDate,
  kigaliLocalToUtcIso,
} from './timezone';

test('kigaliLocalToUtcIso converts Africa/Kigali (UTC+2) to UTC accurately', () => {
  const iso = kigaliLocalToUtcIso('2026-12-11', '09:30');
  assert.equal(iso, '2026-12-11T07:30:00.000Z');

  const roundTrip = getKigaliDateAndTimeParts(iso);
  assert.deepEqual(roundTrip, { date: '2026-12-11', time: '09:30' });
});

test('kigaliLocalToUtcIso handles midnight rollover cleanly', () => {
  const iso = kigaliLocalToUtcIso('2026-12-11', '01:15');
  assert.equal(iso, '2026-12-10T23:15:00.000Z');
  assert.equal(formatKigaliDateTime(iso).includes('01:15 CAT'), true);
});

test('calendar grid helpers return 42 month cells and 7 week cells', () => {
  const monthDays = getMonthGridDays(2026, 11); // December 2026
  assert.equal(monthDays.length, 42);
  assert.equal(monthDays.includes('2026-12-25'), true);

  const weekDays = getWeekDaysFromDate('2026-12-11');
  assert.equal(weekDays.length, 7);
  assert.equal(weekDays[0], '2026-12-06');
  assert.equal(weekDays[6], '2026-12-12');
});
