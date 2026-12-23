const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_MS = 86_400_000;

export interface Cron {
  minutes: number[];
  hours: number[];
  matchesDay(date: Date): boolean;
}

function parseField(text: string, min: number, max: number, names: string[] = [], nameBase = 0): number[] | null {
  const value = (s: string): number => {
    const named = names.indexOf(s.toUpperCase());
    return named >= 0 ? named + nameBase : /^\d+$/.test(s) ? Number(s) : NaN;
  };
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const [range = '', stepText, extra] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (extra !== undefined || !Number.isInteger(step) || step < 1) return null;
    let from = min;
    let to = max;
    if (range !== '*') {
      const [a = '', b, more] = range.split('-');
      if (more !== undefined) return null;
      from = value(a);
      to = b !== undefined ? value(b) : stepText !== undefined ? max : from;
    }
    if (!(from >= min && to <= max && from <= to)) return null;
    for (let n = from; n <= to; n += step) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Parse a five-field cron expression. Returns null when it isn't valid. */
export function parseCron(expression: string): Cron | null {
  const [min, hour, dom, month, dow, extra] = expression.trim().split(/\s+/);
  if (!min || !hour || !dom || !month || !dow || extra) return null;
  const minutes = parseField(min, 0, 59);
  const hours = parseField(hour, 0, 23);
  const days = parseField(dom, 1, 31);
  const months = parseField(month, 1, 12, MONTHS, 1);
  const weekdays = parseField(dow, 0, 7, DAYS)?.map((d) => d % 7);
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  // Cron's odd rule: when both day fields are restricted, matching either one is enough.
  const either = !dom.startsWith('*') && !dow.startsWith('*');
  return {
    minutes,
    hours,
    matchesDay(date) {
      if (!months.includes(date.getUTCMonth() + 1)) return false;
      const byDay = days.includes(date.getUTCDate());
      const byWeekday = weekdays.includes(date.getUTCDay());
      return either ? byDay || byWeekday : byDay && byWeekday;
    },
  };
}

/** How many times the schedules should have fired after `from`, up to and including `to` (UTC). Stops counting at `limit`. */
export function countFires(crons: Cron[], from: Date, to: Date, limit = Infinity): number {
  let count = 0;
  for (let day = Math.floor(from.getTime() / DAY_MS) * DAY_MS; day <= to.getTime(); day += DAY_MS) {
    const date = new Date(day);
    const times = new Set<number>();
    for (const cron of crons) {
      if (!cron.matchesDay(date)) continue;
      for (const h of cron.hours) for (const m of cron.minutes) times.add(day + (h * 60 + m) * 60_000);
    }
    for (const t of times) if (t > from.getTime() && t <= to.getTime() && ++count >= limit) return count;
  }
  return count;
}
