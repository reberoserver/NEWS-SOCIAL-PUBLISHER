import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_SCHEDULE_TIMES,
  DEFAULT_HOURLY_SCHEDULE_TIMES,
  addDaysToDateStr,
  formatKigaliDateTime,
  generateIntervalScheduleTimes,
  getKigaliDateAndTimeParts,
  getMonthGridDays,
  getWeekDaysFromDate,
  getZonedDateAndTimeParts,
  isValidTimeZone,
  kigaliLocalToUtcIso,
  zonedLocalToUtcIso,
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

test('zonedLocalToUtcIso handles DST transitions accurately for America/New_York and Europe/London', () => {
  assert.equal(DEFAULT_AUTO_SCHEDULE_TIMES.length, 72);
  assert.equal(DEFAULT_AUTO_SCHEDULE_TIMES[0], '00:00');
  assert.equal(DEFAULT_AUTO_SCHEDULE_TIMES[71], '23:40');
  assert.equal(DEFAULT_HOURLY_SCHEDULE_TIMES.length, 13);
  assert.equal(generateIntervalScheduleTimes(20).length, 72);
  assert.equal(isValidTimeZone('Africa/Kigali'), true);
  assert.equal(isValidTimeZone('America/New_York'), true);
  assert.equal(isValidTimeZone('Invalid/Zone_XYZ'), false);

  // Winter (EST = UTC-5) vs Summer (EDT = UTC-4) in America/New_York
  const nyWinter = zonedLocalToUtcIso('2026-01-15', '09:00', 'America/New_York');
  assert.equal(nyWinter, '2026-01-15T14:00:00.000Z');
  assert.deepEqual(getZonedDateAndTimeParts(nyWinter, 'America/New_York'), {
    date: '2026-01-15',
    time: '09:00',
  });

  const nySummer = zonedLocalToUtcIso('2026-07-15', '09:00', 'America/New_York');
  assert.equal(nySummer, '2026-07-15T13:00:00.000Z');
  assert.deepEqual(getZonedDateAndTimeParts(nySummer, 'America/New_York'), {
    date: '2026-07-15',
    time: '09:00',
  });

  // Europe/London BST (UTC+1) vs GMT (UTC+0)
  const londonSummer = zonedLocalToUtcIso('2026-06-20', '14:40', 'Europe/London');
  assert.equal(londonSummer, '2026-06-20T13:40:00.000Z');
  const londonWinter = zonedLocalToUtcIso('2026-12-20', '14:40', 'Europe/London');
  assert.equal(londonWinter, '2026-12-20T14:40:00.000Z');

  assert.equal(addDaysToDateStr('2026-12-31', 1), '2027-01-01');
  assert.throws(() => zonedLocalToUtcIso('2026-02-30', '10:00', 'Africa/Kigali'));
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
