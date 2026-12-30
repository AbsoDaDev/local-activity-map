import test from 'node:test';
import assert from 'node:assert/strict';
import { WANTS, buildPlan, planCost, swapStop } from './public/plan.js';

let id = 0;
const place = (category, gbp, extra = {}) => ({
  id: String(++id), name: `${category} ${id}`, category, kind: '', lat: 51.5, lon: -0.1, hours: 'x', notable: true, price: { gbp }, ...extra,
});
const everything = () => ['Museums & art', 'Attractions', 'Food', 'Food', 'Stage & screen', 'Clubs', 'Bars & pubs']
  .flatMap((category) => [place(category, 5), place(category, 30)]);
const context = (items, budget, extra = {}) => ({
  items, budget, date: '2027-01-02', centre: { lat: 51.5, lon: -0.1 }, picked: new Set(), isOpen: () => true, random: Math.random, ...extra,
});
const ALL_DAY = { from: '10:00', until: '01:00' };
const before = new Date('2027-01-01T12:00');
const labels = ({ stops }) => stops.map(({ slot }) => slot.label);

test('never goes over budget, and fills the day when it can', () => {
  for (let budget = 0; budget <= 200; budget += 5) {
    const plan = buildPlan(context(everything(), budget), ALL_DAY, before);
    assert.ok(planCost(plan.stops) <= budget);
    assert.equal(plan.stops.length + plan.missing.length, 6);
    if (budget >= 30) assert.equal(plan.stops.length, 6);
    assert.equal(new Set(plan.stops.map(({ item }) => item.id)).size, plan.stops.length);
  }
});

test('leaves out closed, unpriced and filtered places', () => {
  const closed = place('Food', 1);
  const isOpen = (item) => item !== closed;
  assert.deepEqual(labels(buildPlan(context([closed, place('Food', null)], 50, { isOpen }), ALL_DAY, before)), []);
  const plan = buildPlan(context(everything(), 100, { picked: new Set(['Clubs']) }), ALL_DAY, before);
  assert.deepEqual(labels(plan), ['Late']);
});

test('today starts from now', () => {
  assert.deepEqual(labels(buildPlan(context(everything(), 200), ALL_DAY, new Date('2027-01-02T18:00'))), ['Dinner', 'Evening', 'Late']);
});

test('prefers a real event at its own time, but not a cancelled one', () => {
  const event = (status) => place('Music', 5, { time: '19:00', date: '2027-01-02', status });
  const plan = buildPlan(context([...everything(), event('onsale')], 200), { from: '17:30', until: '01:00' }, before);
  assert.equal(plan.stops[1].item.time, '19:00');
  assert.equal(plan.stops[1].arrive.getHours(), 19);
  assert.deepEqual(labels(buildPlan(context([event('cancelled')], 200), { from: '17:30', until: '01:00' }, before)), []);
});

test('a swap changes one stop, stays in budget and reports when nothing fits', () => {
  const ctx = context(everything(), 200);
  const { stops } = buildPlan(ctx, ALL_DAY, before);
  const swapped = swapStop(stops, 1, ctx, new Set([stops[1].item.id]));
  assert.notEqual(swapped[1].item.id, stops[1].item.id);
  assert.deepEqual(swapped.toSpliced(1, 1), stops.toSpliced(1, 1));
  assert.ok(planCost(swapped) <= 200);
  assert.equal(swapStop(stops, 1, ctx, new Set(ctx.items.map((item) => item.id))), null);
});

test('a limited-time daytime event can lead the day', () => {
  const show = place('Exhibitions', 5, { time: '10:00', date: '2027-01-02', limited: true });
  const { stops } = buildPlan(context([...everything(), show], 200), ALL_DAY, before);
  assert.equal(stops[0].item, show);
});

test('every stop stays inside the chosen hours, without overlaps', () => {
  const hour = (n) => `${String(n % 24).padStart(2, '0')}:00`;
  const day = new Date('2027-01-02T00:00').getTime();
  const events = ['10:30', '14:45', '19:00', '20:00', '23:00'].map((time) => place('Music', 5, { time, date: '2027-01-02' }));
  for (let from = 6; from < 24; from++) {
    for (let length = 1; length < 24; length++) {
      const { stops } = buildPlan(context([...everything(), ...events], 500), { from: hour(from), until: hour(from + length) }, before);
      stops.forEach(({ arrive, leave }, i) => {
        assert.ok(arrive >= day + from * 3_600_000 && leave <= day + (from + length) * 3_600_000, `${from} for ${length}`);
        if (i) assert.ok(arrive >= stops[i - 1].leave, `overlap: ${from} for ${length}`);
      });
    }
  }
});

test('chosen hours decide which parts of the day are planned', () => {
  const plan = (from, until) => labels(buildPlan(context(everything(), 500), { from, until }, before));
  assert.deepEqual(plan('13:00', '18:00'), ['Lunch', 'Afternoon']);
  assert.deepEqual(plan('08:00', '12:00'), ['Breakfast', 'Morning']);
  assert.deepEqual(plan('22:00', '02:00'), ['Late']);
});

test('without an end time the plan runs into the night', () => {
  const plan = (from) => labels(buildPlan(context(everything(), 500), { from, until: '' }, before));
  assert.deepEqual(plan('10:00'), labels(buildPlan(context(everything(), 500), ALL_DAY, before)));
  assert.deepEqual(plan('20:00'), ['Dinner', 'Late']);
});

test('only plans what was asked for, and does not report the rest as missing', () => {
  const items = [...everything(), place('Sport & games', 5), place('Sport & games', 6), place('Markets', 5), place('Live venues', 5)];
  for (const [want, categories] of Object.entries(WANTS)) {
    const { stops, missing } = buildPlan(context(items, 500, { picked: new Set(categories) }), ALL_DAY, before);
    assert.ok(stops.length, want);
    assert.ok(stops.every(({ item }) => categories.includes(item.category)), want);
    if (want === 'Food') assert.deepEqual([labels({ stops }), missing], [['Lunch', 'Dinner'], []]);
  }
});

test('with kids there are only family events and no nightlife, and without them no children\'s shows', () => {
  const show = (name, category = 'Arts & Theatre', time = '10:30') => place(category, 5, { name, time, date: '2027-01-02' });
  const names = (item, kids) => buildPlan(context([item], 50, { kids }), ALL_DAY, before).stops.map((stop) => stop.item.name);
  for (const [item, normal, family] of [
    [show("Peppa Pig's Big Family Show!"), 0, 1],
    [show('Skate Session', 'Family'), 0, 1],
    [show('Dick Whittington And His Cat - Family Tickets'), 0, 1],
    [show('Dick Whittington And His Cat - Adult Tickets'), 1, 0],
    [show('Disney’s The Lion King'), 1, 1],
    [show('Magic Mike Live'), 1, 0],
    [show('Cinderella: Buttons Undone!'), 1, 0],
    [show('Stand up', 'Comedy'), 1, 0],
    [show('History In The Making', 'Exhibitions'), 1, 1],
    [show('Kids In America 80s Party', 'Clubs', '23:00'), 1, 0],
    [show("Sounds Familiar Music Quiz", 'Clubs', '23:00'), 1, 0],
  ]) assert.deepEqual([names(item, false).length, names(item, true).length], [normal, family], item.name);

  const items = [...everything(), place('Stage & screen', 5, { kind: 'cinema' })];
  const { stops, missing } = buildPlan(context(items, 500, { kids: true }), ALL_DAY, before);
  assert.deepEqual(labels({ stops }), ['Morning', 'Lunch', 'Afternoon', 'Dinner', 'Evening']);
  assert.equal(stops.at(-1).item.kind, 'cinema');
  assert.deepEqual(missing, []);
});
