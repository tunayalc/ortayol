import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, dayLabel, dayNames, dayTitle, defaultWindow, fitWindow, MAX_DAYS_AHEAD, MAX_STEPS, today, toMinutes, upcomingWindow, weekDays, weekOf, windowLimits, windowTitle } from '../src/timeWindow';
import type { TimeWindow } from '../src/types';

const at = (text: string) => Date.parse(`${text}+03:00`);  // Turkish wall clock, whatever zone the test runs in
const tuesday = at('2026-12-22T10:10:00');
const window = (patch: Partial<TimeWindow> = {}): TimeWindow => ({ date: '2026-12-26', start: '14:00', end: '19:00', step_minutes: 30, ...patch });
const steps = (w: TimeWindow) => (toMinutes(w.end) - toMinutes(w.start)) / w.step_minutes;

test('days follow the Turkish calendar around midnight, month and year ends', () => {
  assert.equal(today(at('2026-12-22T00:20:00')), '2026-12-22');   // still 21 December in UTC
  assert.equal(today(at('2026-12-22T23:50:00')), '2026-12-22');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-03-27', 2), '2027-03-29');            // a daylight-saving change elsewhere loses no day
  assert.equal(dayTitle('2027-01-09'), 'Cumartesi 9 Ocak');
  assert.deepEqual(['2026-12-22', '2026-12-23', '2026-12-24'].map(d => dayLabel(d, tuesday)), ['Bugün', 'Yarın', 'Perşembe 24']);
  assert.deepEqual(['2026-12-22', '2026-12-23', '2026-12-26', '2027-01-03'].map(d => dayNames(d, tuesday)), [['Bugün', '22'], ['Yarın', '23'], ['Cmt', '26'], ['Paz', '3']]);
  assert.equal(windowTitle(window()), 'Cumartesi 26 Aralık, 14:00–19:00');
});
test('the day list moves week by week up to 60 days and leaves out a day without hours', () => {
  assert.equal(weekDays(0, tuesday).length, 7);
  assert.equal(weekDays(0, at('2026-12-22T22:40:00'))[0], '2026-12-23');
  assert.deepEqual(weekDays(8, tuesday), [56, 57, 58, 59, 60].map(n => addDays('2026-12-22', n)));
  assert.equal(weekOf('2027-01-02', tuesday), 1);
  assert.equal(weekOf('2026-12-01', tuesday), 0);
});
test('the first suggestion is a coming Saturday, a week later when today is Saturday', () => {
  assert.equal(defaultWindow(tuesday).date, '2026-12-26');
  assert.equal(defaultWindow(at('2026-12-26T20:00:00')).date, '2027-01-02');
});
test('one rule for the width: at most 17 steps, end after start', () => {
  for (const step_minutes of [30, 60, 120]) {
    const wide = fitWindow(window({ start: '06:00', end: '23:00', step_minutes }), tuesday);
    assert.ok(steps(wide) <= MAX_STEPS);
    upcomingWindow(wide, tuesday);
  }
  assert.equal(fitWindow(window({ start: '10:00', end: '23:00' }), tuesday).end, '18:30');
  assert.equal(fitWindow(window({ start: '06:00', end: '23:00', step_minutes: 60 }), tuesday).end, '23:00');
  const limits = windowLimits(window({ start: '10:00', end: '18:30' }), tuesday);
  assert.deepEqual([limits.startMin, limits.startMax, limits.endMin, limits.endMax, limits.full], [600, 1080, 630, 1110, true]);
  assert.throws(() => upcomingWindow(window({ start: '14:00', end: '23:00' }), tuesday), /çok geniş/);
  assert.throws(() => upcomingWindow(window({ end: '14:00' }), tuesday), /sonra olmalı/);
});
test('hours that have passed are neither offered nor sent', () => {
  const evening = at('2026-12-26T17:50:00');
  assert.equal(windowLimits(window(), evening).startMin, toMinutes('18:30'));
  assert.deepEqual(fitWindow(window(), evening), window({ start: '18:30' }));
  assert.deepEqual(upcomingWindow(window(), at('2026-12-26T16:20:00')), window({ start: '17:00' }));
  assert.throws(() => upcomingWindow(window(), at('2026-12-26T19:30:00')), /bugün için geçti/);
  assert.throws(() => upcomingWindow(window({ date: '2026-12-21' }), tuesday), /gün geçti/);
  assert.throws(() => upcomingWindow(window({ date: addDays('2026-12-22', MAX_DAYS_AHEAD + 1) }), tuesday), /60 gün/);
  // Chosen as "today" before midnight: the form moves to a day that still exists.
  const moved = fitWindow(window({ date: '2026-12-22' }), at('2026-12-23T00:20:00'));
  assert.deepEqual([moved.date, moved.start, moved.end], ['2026-12-23', '14:00', '19:00']);
  assert.equal(fitWindow(window({ date: '2026-12-22' }), at('2026-12-22T22:45:00')).date, '2026-12-23');
  for (const now of [tuesday, evening, at('2026-12-26T22:20:00')]) { const fitted = fitWindow(window(), now); assert.deepEqual(fitWindow(fitted, now), fitted); }
});
