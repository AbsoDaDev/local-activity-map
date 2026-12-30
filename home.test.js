import test from 'node:test';
import assert from 'node:assert/strict';
import { MOODS, countdown, isTomorrow, startingSoon, surprise, withoutChains } from './public/home.js';
import { buildPlan } from './public/plan.js';

const at = (time) => new Date(`2027-01-02T${time}`);
const KINDS = { Food: 'cafe', 'Stage & screen': 'cinema', 'Museums & art': 'museum', 'Sport & games': 'bowling_alley' };
const items = ['Food', 'Food', 'Food', 'Museums & art', 'Attractions', 'Markets', 'Stage & screen', 'Sport & games', 'Clubs', 'Bars & pubs']
  .flatMap((category, i) => [0, 1].map((n) => ({
    id: `${i}-${n}`, name: `${category} ${i}-${n}`, category, kind: KINDS[category] ?? '', lat: 51.5, lon: -0.1, notable: true, price: { gbp: 5 },
  })));

test('every button gives a real plan at any time of day', () => {
  for (let hour = 0; hour < 24; hour++) {
    const now = at(`${String(hour).padStart(2, '0')}:10`);
    for (const mood of [surprise(now), ...MOODS]) {
      const date = isTomorrow(mood, now) ? '2027-01-03' : '2027-01-02';
      const context = { items, date, budget: mood.budget, centre: items[0], picked: new Set(mood.picked), kids: mood.kids, isOpen: () => true, random: Math.random };
      const { stops } = buildPlan(context, mood, now);
      assert.ok(stops.length >= 2, `${mood.label} at ${hour}:10 gave ${stops.length}`);
    }
  }
});

test('chains are left out of surprises', () => {
  const names = ['Caffè Nero', 'caffè nero', 'Caffè Nero', 'Quo Vadis', 'Twins', 'Twins'].map((name) => ({ name }));
  assert.deepEqual(withoutChains(names).map(({ name }) => name), ['Quo Vadis', 'Twins', 'Twins']);
});

test('starting soon skips what has begun, been cancelled or is repeated', () => {
  const event = (name, time, extra) => ({ name, date: '2027-01-02', time, status: '', ...extra });
  const list = startingSoon([event('Late', '22:00'), event('Gone', '09:00'), event('Off', '20:00', { status: 'cancelled' }),
    event('Soon', '19:00'), event('Late', '23:00'), event('No time', '')], at('18:00'));
  assert.deepEqual(list.map(({ event: { name, time } }) => `${name} ${time}`), ['Soon 19:00', 'Late 22:00']);
});

test('countdowns read naturally', () => {
  const from = (time, date = '2027-01-02') => countdown(new Date(`${date}T${time}`), at('18:00'));
  assert.deepEqual([from('18:20'), from('19:00'), from('20:15'), from('09:00', '2027-01-03'), from('19:00', '2027-01-03')],
    ['Starts in 20 min', 'Starts in 1h', 'Starts in 2h 15m', 'Starts in 15h', 'In 1 day']);
});
