import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, planCost, swapStop } from './public/plan.js';

let id = 0;
const place = (category, gbp, extra = {}) => ({
  id: String(++id), name: `${category} ${id}`, category, kind: '', lat: 51.5, lon: -0.1, hours: 'x', notable: true, price: { gbp }, ...extra,
});
const everything = () => ['Museums & art', 'Attractions', 'Food', 'Food', 'Stage & screen', 'Clubs', 'Bars & pubs']
  .flatMap((category) => [place(category, 5), place(category, 30)]);
const context = (items, budget, extra = {}) => ({
  items, budget, date: '2027-01-02', centre: { lat: 51.5, lon: -0.1 }, picked: new Set(), isOpen: () => true, random: Math.random, ...extra,
});
const before = new Date('2027-01-01T12:00');
const labels = ({ stops }) => stops.map(({ slot }) => slot.label);

test('never goes over budget, and fills the day when it can', () => {
  for (let budget = 0; budget <= 200; budget += 5) {
    const plan = buildPlan(context(everything(), budget), 'all', before);
    assert.ok(planCost(plan.stops) <= budget);
    assert.equal(plan.stops.length + plan.missing.length, 6);
    if (budget >= 30) assert.equal(plan.stops.length, 6);
    assert.equal(new Set(plan.stops.map(({ item }) => item.id)).size, plan.stops.length);
  }
});

test('leaves out closed, unpriced and filtered places', () => {
  const closed = place('Food', 1);
  const isOpen = (item) => item !== closed;
  assert.deepEqual(labels(buildPlan(context([closed, place('Food', null)], 50, { isOpen }), 'all', before)), []);
  const plan = buildPlan(context(everything(), 100, { picked: new Set(['Clubs']) }), 'all', before);
  assert.deepEqual(labels(plan), ['Late']);
});

test('skips parts of the day that have passed', () => {
  assert.deepEqual(labels(buildPlan(context(everything(), 200), 'all', new Date('2027-01-02T18:00'))), ['Evening', 'Late']);
});

test('prefers a real event at its own time, but not a cancelled one', () => {
  const event = (status) => place('Music', 5, { time: '19:00', date: '2027-01-02', status });
  const plan = buildPlan(context([...everything(), event('onsale')], 200), 'evening', before);
  assert.equal(plan.stops[1].item.time, '19:00');
  assert.equal(plan.stops[1].arrive.getHours(), 19);
  assert.deepEqual(labels(buildPlan(context([event('cancelled')], 200), 'evening', before)), []);
});

test('a swap changes one stop, stays in budget and reports when nothing fits', () => {
  const ctx = context(everything(), 200);
  const { stops } = buildPlan(ctx, 'all', before);
  const swapped = swapStop(stops, 1, ctx, new Set([stops[1].item.id]));
  assert.notEqual(swapped[1].item.id, stops[1].item.id);
  assert.deepEqual(swapped.toSpliced(1, 1), stops.toSpliced(1, 1));
  assert.ok(planCost(swapped) <= 200);
  assert.equal(swapStop(stops, 1, ctx, new Set(ctx.items.map((item) => item.id))), null);
});

test('a limited-time daytime event can lead the day', () => {
  const show = place('Exhibitions', 5, { time: '10:00', date: '2027-01-02', limited: true });
  const { stops } = buildPlan(context([...everything(), show], 200), 'all', before);
  assert.equal(stops[0].item, show);
});
