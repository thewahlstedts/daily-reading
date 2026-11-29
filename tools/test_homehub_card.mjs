// Tests for HomeHub's Card (supabase/functions/homehub-card/card.js): node --test tools/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardFor, parsePlan, APP_URL } from '../supabase/functions/homehub-card/card.js';

const plan = parsePlan(readFileSync(new URL('../plan.txt', import.meta.url), 'utf8'));
const START = '2026-09-01';
const TODAY = '2026-11-29'; // a Sunday; reading 89 is due, plan week 13
const readThrough = (n, skip = []) => Object.fromEntries([...Array(n).keys()].filter((i) => !skip.includes(i)).map((i) => [i, '2026-11-01']));
const card = (data, today = TODAY) => cardFor({ start: START, ...data }, plan, today);

test('caught up: the week and today\'s reading', () => {
  const [c, ...rest] = card({ read: readThrough(89) });
  assert.equal(rest.length, 0);
  assert.equal(c.title, 'Week 13 · caught up');
  assert.deepEqual(c.lines, [`Today: ${plan[89]}`]);
  assert.equal(c.status, 'normal');
  assert.equal(c.link, APP_URL);
});

test('behind: how many, and the first unread', () => {
  const [c] = card({ read: readThrough(90, [50, 60]) });
  assert.equal(c.title, 'Week 13 · 2 behind');
  assert.deepEqual(c.lines, [`Next: ${plan[50]}`]);
});

test('ahead: the next unread after today', () => {
  const [c] = card({ read: readThrough(92) });
  assert.equal(c.title, 'Week 13 · caught up');
  assert.deepEqual(c.lines, [`Ahead · next: ${plan[92]}`]);
});

test('with a group, only readings before the current group week count as behind', () => {
  // Meeting Wednesday: the group week ends Wed Dec 2 (reading 92) and starts at reading 86.
  const [c] = card({ meetDay: 3, read: readThrough(86) });
  assert.equal(c.title, 'Week 13 · caught up');
  assert.deepEqual(c.lines, [`Next: ${plan[86]}`]);
  assert.equal(card({ meetDay: 3, read: readThrough(85) })[0].title, 'Week 13 · 1 behind');
});

test('meeting day says so, until the meeting card is closed', () => {
  assert.deepEqual(card({ meetDay: 0, read: readThrough(90) })[0].lines.at(-1), 'Meeting today');
  assert.equal(card({ meetDay: 0, metOn: TODAY, read: readThrough(90) })[0].lines.length, 1);
  assert.equal(card({ meetDay: 1, read: readThrough(90) })[0].lines.length, 1);
});

test('before the start, or with the whole plan read: no Card', () => {
  assert.deepEqual(card({ read: {} }, '2026-08-31'), []);
  assert.deepEqual(card({ read: readThrough(plan.length) }), []);
});

test('missing or malformed progress: no Card', () => {
  assert.deepEqual(cardFor(null, plan, TODAY), []);
  assert.deepEqual(cardFor({ start: 'soon' }, plan, TODAY), []);
  assert.deepEqual(cardFor({ start: START }, [], TODAY), []);
});
