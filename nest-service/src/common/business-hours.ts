import { inbox_business_hours, inboxes } from '@prisma/client';

// Business hours of an inbox (Settings → Inboxes → Business hours), in the inbox's time zone.
// Used by the widget ("we're away") and by SLA policies that count working hours only.

export type InboxWithHours = Pick<inboxes, 'business_hours_enabled' | 'timezone'> & { inbox_business_hours: inbox_business_hours[] };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const formatters = new Map<string, Intl.DateTimeFormat>(); // one per time zone (making one is slow)

/** Is the team working at this moment? (always yes when business hours are off) */
export function isOpenAt(inbox: InboxWithHours, moment = new Date()) {
  if (!inbox.business_hours_enabled) return true;

  if (!formatters.has(inbox.timezone)) {
    formatters.set(inbox.timezone, new Intl.DateTimeFormat('en-US', { timeZone: inbox.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  const parts = formatters.get(inbox.timezone)!.formatToParts(moment);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const today = inbox.inbox_business_hours.find((h) => h.day_of_week === DAYS.indexOf(part('weekday')));
  if (!today?.is_open) return false;

  const now = `${part('hour')}:${part('minute')}`;
  const time = (d: Date) => d.toISOString().slice(11, 16); // a Postgres "time" comes back as 1970-01-01THH:MM
  return now >= time(today.opens_at) && now < time(today.closes_at);
}

/**
 * `minutes` after `start`, counting only working minutes.
 * E.g. 60 minutes at Friday 17:30 (open 9–18, closed on the weekend) → Monday 09:30.
 */
export function addWorkingMinutes(inbox: InboxWithHours, start: Date, minutes: number) {
  const openDays = inbox.inbox_business_hours.filter((h) => h.is_open);
  if (!inbox.business_hours_enabled || openDays.length === 0) return new Date(start.getTime() + minutes * 60_000);

  // Walk forward one minute at a time; only open minutes count
  let time = start.getTime();
  let left = minutes;
  while (left > 0) {
    if (isOpenAt(inbox, new Date(time))) left--;
    time += 60_000;
  }
  return new Date(time);
}
