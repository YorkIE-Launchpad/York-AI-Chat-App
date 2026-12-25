/**
 * Local-timezone cron slot math shared by schedules and workflow cron arms.
 */

export type CronWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

function normalizeScheduleTimes(times: string[]): string[] {
  if (!Array.isArray(times)) return [];
  const valid = Array.from(
    new Set(times.filter((time) => /^([01]\d|2[0-3]):([0-5]\d)$/.test(time)))
  );
  return valid.sort((a, b) => toTimeMinutes(a) - toTimeMinutes(b));
}

function normalizeWeekdays(days: number[]): CronWeekday[] {
  if (!Array.isArray(days)) return [];
  return Array.from(
    new Set(days.filter((day): day is CronWeekday => Number.isInteger(day) && day >= 0 && day <= 6))
  ).sort((a, b) => a - b);
}

function toTimeMinutes(value: string): number {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

/**
 * Next run timestamp in the system local timezone (matches ScheduledTaskManager).
 */
export function computeNextCronRunAt(
  times: string[],
  weekdays: number[],
  now = Date.now()
): number | null {
  const normalizedTimes = normalizeScheduleTimes(times);
  if (normalizedTimes.length === 0) return null;

  const uniqueDays = normalizeWeekdays(weekdays);
  const daySet = uniqueDays.length === 0 || uniqueDays.length === 7 ? null : new Set(uniqueDays);
  const base = new Date(now);

  for (let dayOffset = 0; dayOffset < 14; dayOffset += 1) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset);
    if (daySet && !daySet.has(day.getDay() as CronWeekday)) continue;
    for (const time of normalizedTimes) {
      const [hour, minute] = time.split(':').map(Number);
      const candidate = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        hour,
        minute,
        0,
        0
      ).getTime();
      if (candidate > now) return candidate;
    }
  }
  return now + 60 * 60 * 1000;
}

export function formatCronNextRunLabel(nextRunAt: number | null, now = Date.now()): string | null {
  if (nextRunAt == null || !Number.isFinite(nextRunAt)) return null;
  const deltaMs = nextRunAt - now;
  if (deltaMs < 0) return 'Due now';
  const mins = Math.round(deltaMs / 60_000);
  if (mins < 60) return `Next in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `Next in ${hours} h`;
  return new Date(nextRunAt).toLocaleString();
}
