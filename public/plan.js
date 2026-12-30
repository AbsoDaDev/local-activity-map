// Builds a day plan. No page or network code, so it can be tested on its own.
const EVENTS = 'events';
// early: how many minutes before the usual start an event may begin.
const SLOTS = [
  { label: 'Morning', part: 'day', from: '10:00', minutes: 120, early: 45, categories: [EVENTS, 'Museums & art', 'Attractions'] },
  { label: 'Lunch', part: 'day', from: '12:30', minutes: 75, categories: ['Food', 'Markets'] },
  { label: 'Afternoon', part: 'day', from: '14:15', minutes: 135, categories: [EVENTS, 'Attractions', 'Museums & art', 'Sport & games', 'Markets'] },
  { label: 'Dinner', part: 'evening', from: '17:30', minutes: 75, categories: ['Food'] },
  { label: 'Evening', part: 'evening', from: '19:30', minutes: 150, early: 45, categories: [EVENTS, 'Stage & screen', 'Live venues'] },
  { label: 'Late', part: 'evening', from: '22:30', minutes: 90, categories: [EVENTS, 'Clubs', 'Bars & pubs'] },
];
// Which place filter each kind of event belongs to.
const EVENT_FILTER = {
  Music: 'Live venues', 'Arts & Theatre': 'Stage & screen', Comedy: 'Stage & screen', Film: 'Stage & screen',
  Exhibitions: 'Museums & art', Festivals: 'Attractions', Family: 'Attractions', Sports: 'Sport & games',
};
// These only make sense with a specific event on.
const NEEDS_EVENT = ['stadium', 'events_venue'];

export function metresBetween(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

function timing(item, slot, date) {
  const arrive = new Date(`${date}T${item.time ?? slot.from}`);
  return { arrive, leave: new Date(arrive.getTime() + slot.minutes * 60_000) };
}

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function suits(item, slot, picked) {
  if (item.price.gbp == null || item.lat == null) return false;
  if (item.time != null) {
    const late = minutesOf(item.time) - minutesOf(slot.from);
    return slot.categories.includes(EVENTS) && late >= -(slot.early ?? 0) && late <= 30
      && !['cancelled', 'postponed'].includes(item.status)
      && (!picked.size || picked.has(EVENT_FILTER[item.category] ?? item.category));
  }
  return slot.categories.includes(item.category)
    && (!picked.size || picked.has(item.category))
    && !NEEDS_EVENT.includes(item.kind)
    && (item.category !== 'Attractions' || item.notable);
}

// Lower is better: limited-time or live, close, well known, confirmed open, different from the other stops.
function score(item, from, others, random) {
  return metresBetween(from, item) / 800
    + (item.notable || item.time ? 0 : 1)
    + (item.hours || item.time ? 0 : 1)
    + (others.some(({ category }) => category === item.category) && item.category !== 'Food' ? 1.5 : 0)
    - (item.time ? 3 : 0)
    - (item.limited ? 2 : 0)
    + random() * 2;
}

// context: { items, date, budget, centre, picked, isOpen(item, from, to) => true | false | null, random }
function choose(slot, stops, allowance, context, excluded = new Set()) {
  const { centre, date, isOpen, random } = context;
  const others = stops.map(({ item }) => item);
  const before = stops.filter((stop) => SLOTS.indexOf(stop.slot) < SLOTS.indexOf(slot)).at(-1);
  const ranked = context.items
    .filter((item) => suits(item, slot, context.picked) && item.price.gbp <= allowance
      && !excluded.has(item.id) && !others.some(({ name }) => name === item.name))
    .map((item) => [score(item, before?.item ?? centre, others, random), item])
    .sort((a, b) => a[0] - b[0]);
  for (const [, item] of ranked) {
    const { arrive, leave } = timing(item, slot, date);
    const open = item.time ? true : isOpen(item, arrive, leave);
    if (open !== false) return { slot, item, arrive, leave, hoursKnown: open === true };
  }
  return null;
}

function cheapest(slot, { items, picked, date, isOpen }) {
  const { arrive, leave } = timing({}, slot, date);
  return items.filter((item) => suits(item, slot, picked))
    .sort((a, b) => a.price.gbp - b.price.gbp)
    .find((item) => item.time || isOpen(item, arrive, leave) !== false)?.price.gbp;
}

export const planCost = (stops) => stops.reduce((sum, { item }) => sum + item.price.gbp, 0);

export function buildPlan(context, part, now = new Date()) {
  const upcoming = SLOTS.filter((slot) => (part === 'all' || slot.part === part) && timing({}, slot, context.date).arrive > now);
  let wanted = upcoming
    .map((slot) => ({ slot, least: cheapest(slot, context) }))
    .filter(({ least }) => least != null);
  // Drop the dearest parts of the day until the cheapest version of the rest is affordable.
  const reserve = (list) => list.reduce((sum, { least }) => sum + least, 0);
  while (reserve(wanted) > context.budget) {
    const dearest = wanted.reduce((a, b) => (b.least >= a.least ? b : a));
    wanted = wanted.filter((entry) => entry !== dearest);
  }
  const stops = [];
  wanted.forEach(({ slot }, index) => {
    // Keep enough back for every later stop.
    const allowance = context.budget - planCost(stops) - reserve(wanted.slice(index + 1));
    const stop = choose(slot, stops, allowance, context);
    if (stop) stops.push(stop);
  });
  const missing = upcoming.filter((slot) => !stops.some((stop) => stop.slot === slot)).map(({ label }) => label);
  return { stops, missing };
}

// Replaces one stop and leaves the rest alone. Returns null when nothing else fits.
export function swapStop(stops, index, context, rejected) {
  const others = stops.filter((_, i) => i !== index);
  const stop = choose(stops[index].slot, others, context.budget - planCost(others), context, rejected);
  return stop && stops.with(index, stop);
}
