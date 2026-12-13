export const KIGALI_TIMEZONE = 'Africa/Kigali';

export const DEFAULT_HOURLY_SCHEDULE_TIMES = [
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  '20:00',
] as const;

export function generateIntervalScheduleTimes(intervalMinutes = 20): string[] {
  const safeInterval = Math.min(Math.max(Math.floor(intervalMinutes || 20), 10), 1440);
  const times: string[] = [];
  for (let mins = 0; mins < 24 * 60; mins += safeInterval) {
    const hh = String(Math.floor(mins / 60)).padStart(2, '0');
    const mm = String(mins % 60).padStart(2, '0');
    times.push(`${hh}:${mm}`);
  }
  return times;
}

export const DEFAULT_AUTO_SCHEDULE_TIMES: readonly string[] = generateIntervalScheduleTimes(20);

const kigaliPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: KIGALI_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const kigaliDisplayFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: KIGALI_TIMEZONE,
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  if (timeZone === KIGALI_TIMEZONE) return kigaliPartsFormatter;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatKigaliDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${kigaliDisplayFormatter.format(date)} CAT`;
}

export function formatZonedDateTime(
  iso: string | null | undefined,
  timeZone: string = KIGALI_TIMEZONE,
): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  if (timeZone === KIGALI_TIMEZONE) {
    return `${kigaliDisplayFormatter.format(date)} CAT`;
  }
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  });
  return formatter.format(date);
}

/**
 * Returns YYYY-MM-DD and HH:MM in any valid IANA timezone (DST-aware).
 */
export function getZonedDateAndTimeParts(
  iso: string | Date,
  timeZone: string = KIGALI_TIMEZONE,
): { date: string; time: string } {
  const dateObj = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(dateObj.getTime())) {
    return { date: '', time: '' };
  }
  const tz = isValidTimeZone(timeZone) ? timeZone : KIGALI_TIMEZONE;
  const parts = getZonedFormatter(tz).formatToParts(dateObj);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map['hour'] === '24' ? '00' : map['hour'] || '00';
  return {
    date: `${map['year']}-${map['month']}-${map['day']}`,
    time: `${hour}:${map['minute']}`,
  };
}

/**
 * Returns YYYY-MM-DD and HH:MM in Africa/Kigali (UTC+2, no DST).
 */
export function getKigaliDateAndTimeParts(iso: string | Date): { date: string; time: string } {
  return getZonedDateAndTimeParts(iso, KIGALI_TIMEZONE);
}

/**
 * Converts a local wall-clock date (YYYY-MM-DD) and time (HH:MM) in any valid IANA timezone
 * to an ISO UTC timestamp, handling daylight-saving time transitions accurately.
 */
export function zonedLocalToUtcIso(
  dateStr: string,
  timeStr: string,
  timeZone: string = KIGALI_TIMEZONE,
): string {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    throw new Error('Invalid date (YYYY-MM-DD) or time (HH:MM) format');
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error('Date or time values out of range');
  }

  // Validate calendar rollover (e.g., reject Feb 30)
  const checkCal = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    checkCal.getUTCFullYear() !== year ||
    checkCal.getUTCMonth() !== month - 1 ||
    checkCal.getUTCDate() !== day
  ) {
    throw new Error('Calendar date does not exist');
  }

  const tz = timeZone.trim();
  if (!isValidTimeZone(tz)) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }

  if (tz === KIGALI_TIMEZONE) {
    const utcMs = Date.UTC(year, month - 1, day, hour - 2, minute, 0, 0);
    return new Date(utcMs).toISOString();
  }

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const formatter = getZonedFormatter(tz);
  let guessMs = targetWallMs;

  for (let i = 0; i < 4; i++) {
    const parts = formatter.formatToParts(new Date(guessMs));
    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    const rHour = map['hour'] === '24' ? 0 : Number(map['hour']);
    const renderedMs = Date.UTC(
      Number(map['year']),
      Number(map['month']) - 1,
      Number(map['day']),
      rHour,
      Number(map['minute']),
      0,
      0,
    );
    const diff = targetWallMs - renderedMs;
    if (diff === 0) break;
    guessMs += diff;
  }

  return new Date(guessMs).toISOString();
}

/**
 * Converts a local Africa/Kigali date (YYYY-MM-DD) and time (HH:MM) to an ISO UTC timestamp.
 * Africa/Kigali is permanently UTC+02:00 (Central Africa Time, no daylight saving transitions).
 */
export function kigaliLocalToUtcIso(dateStr: string, timeStr: string): string {
  return zonedLocalToUtcIso(dateStr, timeStr, KIGALI_TIMEZONE);
}

export function addDaysToDateStr(dateStr: string, deltaDays: number): string {
  const base = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(base.getTime())) {
    throw new Error('Invalid date string');
  }
  const shifted = new Date(base.getTime() + deltaDays * 86_400_000);
  return shifted.toISOString().slice(0, 10);
}

export function getMonthGridDays(year: number, monthIndexZeroBased: number): string[] {
  const firstDay = new Date(Date.UTC(year, monthIndexZeroBased, 1));
  const startWeekday = firstDay.getUTCDay(); // 0=Sun..6=Sat
  const days: string[] = [];
  const startOffset = -startWeekday;
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(year, monthIndexZeroBased, 1 + startOffset + i, 12, 0, 0));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

export function getWeekDaysFromDate(dateStr: string): string[] {
  const base = new Date(`${dateStr}T12:00:00Z`);
  const dayOfWeek = base.getUTCDay();
  const days: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base.getTime() + (i - dayOfWeek) * 86_400_000);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}
