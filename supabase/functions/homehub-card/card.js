// HomeHub's Card for Daily Reading (contract: thewahlstedts/homehub docs/CARD.md, ADR 0003).
// Pure, and plain JavaScript so tools/test_homehub_card.mjs can run it under Node.
//
// From one person's synced progress row (the same shape as the app's state) and plan.txt:
//   "Week 13 · caught up" / "Week 13 · 2 behind"
//   Today: Isaiah 40      (or "Next: ..." when behind, "Ahead · next: ..." when ahead)
//   Meeting today         (on the group's meeting day, until its card is closed)
// "Behind" is what the app counts: unread readings before the current group week (with a
// meeting day), otherwise before today. Before the start or after the last reading is read,
// it's an empty list and HomeHub hides the Card.

export const APP_URL = 'https://thewahlstedts.github.io/daily-reading/';

const dayNumber = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};
// 0 = Sunday ... 6 = Saturday, for an ISO date.
const weekday = (iso) => new Date(dayNumber(iso) * 86400000).getUTCDay();
const planWeek = (i) => Math.floor(i / 7) + 1;

export function parsePlan(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** today: ISO date in the person's time zone. Returns the card.json list. */
export function cardFor(data, plan, today) {
  if (!data || typeof data !== 'object' || !plan.length) return [];
  const { start, read, meetDay, metOn } = data;
  if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start) || isNaN(Date.parse(start))) return [];
  const done = read && typeof read === 'object' ? read : {};
  const isRead = (i) => Boolean(done[i]);
  const group = Number.isInteger(meetDay) && meetDay >= 0 && meetDay <= 6;

  const t = dayNumber(today) - dayNumber(start);
  if (t < 0) return [];
  let next = -1;
  for (let i = 0; i < plan.length; i++) if (!isRead(i)) { next = i; break; }
  if (next === -1) return []; // the whole plan is read

  // The app's dueBefore(): the first reading of the current group week, or today.
  const dueBefore = group ? t + ((meetDay - weekday(today) + 7) % 7) - 6 : t;
  let behind = 0;
  for (let i = 0; i < Math.min(dueBefore, plan.length); i++) if (!isRead(i)) behind++;

  const week = planWeek(Math.min(t, plan.length - 1));
  const lines = [
    next === t ? `Today: ${plan[next]}` : next < t ? `Next: ${plan[next]}` : `Ahead · next: ${plan[next]}`,
  ];
  if (group && weekday(today) === meetDay && metOn !== today) lines.push('Meeting today');
  return [{
    title: `Week ${week} · ${behind ? `${behind} behind` : 'caught up'}`,
    lines,
    status: 'normal',
    link: APP_URL,
    fresh_for: 15 * 60,
  }];
}
