export const KIGALI_TIMEZONE = 'Africa/Kigali';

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

export function formatKigaliDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${kigaliDisplayFormatter.format(date)} CAT`;
}

/**
 * Returns YYYY-MM-DD and HH:MM in Africa/Kigali (UTC+2, no DST).
 */
export function getKigaliDateAndTimeParts(iso: string | Date): { date: string; time: string } {
  const dateObj = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(dateObj.getTime())) {
    return { date: '', time: '' };
  }
  const parts = kigaliPartsFormatter.formatToParts(dateObj);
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
 * Converts a local Africa/Kigali date (YYYY-MM-DD) and time (HH:MM) to an ISO UTC timestamp.
 * Africa/Kigali is permanently UTC+02:00 (Central Africa Time, no daylight saving transitions).
 */
export function kigaliLocalToUtcIso(dateStr: string, timeStr: string): string {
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
  const utcMs = Date.UTC(year, month - 1, day, hour - 2, minute, 0, 0);
  return new Date(utcMs).toISOString();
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
