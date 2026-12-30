// Builds a day plan. No page or network code, so it can be tested on its own.
const EVENTS = 'events';
// Times are minutes after midnight. from: usual start. latest: last sensible start. minutes: usual length. least: shortest worthwhile visit.
// early: how long before its start an event may begin.
const SLOTS = [
  { label: 'Breakfast', from: 480, latest: 555, minutes: 45, least: 30, categories: ['Food'] },
  { label: 'Morning', from: 600, latest: 690, minutes: 120, least: 60, early: 45, categories: [EVENTS, 'Museums & art', 'Attractions', 'Markets'] },
  { label: 'Lunch', from: 750, latest: 840, minutes: 75, least: 45, categories: ['Food', 'Markets'] },
  { label: 'Afternoon', from: 855, latest: 960, minutes: 135, least: 60, categories: [EVENTS, 'Attractions', 'Museums & art', 'Sport & games', 'Markets'] },
  { label: 'Dinner', from: 1050, latest: 1200, minutes: 75, least: 45, categories: ['Food'] },
  { label: 'Evening', from: 1170, latest: 1260, minutes: 150, least: 75, early: 45, categories: [EVENTS, 'Stage & screen', 'Live venues', 'Sport & games'] },
  { label: 'Late', from: 1350, latest: 1500, minutes: 90, least: 45, adults: true, categories: [EVENTS, 'Clubs', 'Bars & pubs'] },
];
const GAP = 30; // minutes between stops, also how late an event may start
const DAY = 1440;
// What people can ask for in a plan, and the place categories each covers.
export const WANTS = {
  Food: ['Food'],
  Sightseeing: ['Attractions', 'Museums & art'],
  Activities: ['Sport & games'],
  Shows: ['Stage & screen', 'Live venues'],
  Nightlife: ['Clubs', 'Bars & pubs'],
  Markets: ['Markets'],
};
// Which place filter each kind of event belongs to.
const EVENT_FILTER = {
  Music: 'Live venues', 'Arts & Theatre': 'Stage & screen', Comedy: 'Stage & screen', Film: 'Stage & screen',
  Exhibitions: 'Museums & art', Festivals: 'Attractions', Family: 'Attractions', Sports: 'Sport & games',
};
// These only make sense with a specific event on.
const NEEDS_EVENT = ['stadium', 'events_venue'];

// Sellers rarely say who a show is for, so these go by its name. Expect to add to them.
const FOR_ADULTS = /\badults?\b|\b18 ?\+|over[- ]18s?|naughty|undone|x-rated|uncensored|burlesque|boozy|casino|vegas/i;
const FOR_CHILDREN = /peppa pig|bluey|paw patrol|hey duggee|cocomelon|baby shark|teletubbies|in the night garden|gruffalo|stick man|room on the broom|smartest giant|the snowman|tiger who came to tea|hungry caterpillar|dear zoo|monkey puzzle|supertato|animals come to|\bkids\b|children['’]?s|for children|toddlers?|baby (sensory|rave|disco)|family (show|fun|tickets?|concert|day|jam|disco|workshop)/i;
const FOR_FAMILIES = /disney|lion king|paddington|matilda|nutcracker|\bpanto|cinderella|dick whittington|aladdin|snow white|sleeping beauty|beanstalk|peter pan|beauty and the beast|\bfrozen\b|harry potter|^wicked\b|mary poppins|^oliver!|totoro|starlight express|charlie and the chocolate|wizard of oz|puss in boots|goldilocks|circus|on ice\b|\bfamily\b|\bfamilies\b/i;
const FAMILY_KINDS = ['zoo', 'aquarium', 'theme_park', 'museum', 'bowling_alley', 'amusement_arcade', 'ice_rink'];
const NIGHTLIFE = WANTS.Nightlife;

const forChildren = ({ name, category }) => !NIGHTLIFE.includes(category) && !FOR_ADULTS.test(name)
  && (category === 'Family' || FOR_CHILDREN.test(name));
const forFamilies = (item) => forChildren(item)
  || (!FOR_ADULTS.test(item.name) && (item.time ? FOR_FAMILIES.test(item.name) : FAMILY_KINDS.includes(item.kind)));

// With children, only events known to suit them count. Without, shows made for young children are left out.
function suitsGroup(item, kids) {
  if (!kids) return item.time == null || !forChildren(item);
  if (NIGHTLIFE.includes(item.category) || FOR_ADULTS.test(item.name)) return false;
  if (item.time != null) return forFamilies(item) || item.category === 'Exhibitions';
  // A theatre or music venue on its own says nothing about what is on.
  return item.category !== 'Live venues' && (item.category !== 'Stage & screen' || item.kind === 'cinema');
}

export function metresBetween(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

function at(date, minutes) {
  const result = new Date(`${date}T00:00`);
  result.setMinutes(minutes);
  return result;
}

function timing(item, slot, date) {
  const start = item.time ? minutesOf(item.time) : slot.start;
  return { arrive: at(date, start), leave: at(date, start + slot.minutes) };
}

const wants = (slot, picked) => !picked.size || slot.categories.some((category) => picked.has(category));

// Fits the parts of the day into the chosen hours. An end at or before the start means the next day, and no end means as late as it goes.
function schedule({ from, until }, { date, picked, kids }, now) {
  const today = (now - at(date, 0)) / 60_000;
  const first = Math.max(minutesOf(from), Math.ceil(today / 15) * 15);
  const end = until ? minutesOf(until) + (minutesOf(until) <= minutesOf(from) ? DAY : 0) : Infinity;
  const slots = [];
  let free = first;
  for (const slot of SLOTS) {
    if (kids && slot.adults) continue;
    if (!wants(slot, picked) && !slot.categories.includes(EVENTS)) continue;
    const start = Math.max(slot.from, slots.length ? free + GAP : free);
    const minutes = Math.min(slot.minutes, end - start);
    if (start > slot.latest || minutes < slot.least) continue;
    slots.push({ ...slot, start, minutes, earliest: Math.max(free, start - (slot.early ?? 0)), end });
    free = start + minutes;
  }
  return slots;
}

function suits(item, slot, { picked, kids }) {
  if (item.price.gbp == null || item.lat == null || !suitsGroup(item, kids)) return false;
  if (item.time != null) {
    const start = minutesOf(item.time);
    return slot.categories.includes(EVENTS) && start >= slot.earliest && start <= slot.start + GAP && start + slot.minutes <= slot.end
      && !['cancelled', 'postponed'].includes(item.status)
      && (!picked.size || picked.has(EVENT_FILTER[item.category] ?? item.category));
  }
  return slot.categories.includes(item.category)
    && (!picked.size || picked.has(item.category))
    && !NEEDS_EVENT.includes(item.kind)
    && (item.category !== 'Attractions' || item.notable);
}

// Lower is better: limited-time or live, close, well known, confirmed open, different from the other stops,
// and made for families when children are coming.
function score(item, from, others, { random, kids }) {
  return metresBetween(from, item) / 800
    + (item.notable || item.time ? 0 : 1)
    + (item.hours || item.time ? 0 : 1)
    + (others.some(({ category }) => category === item.category) && item.category !== 'Food' ? 1.5 : 0)
    - (item.time ? 3 : 0)
    - (item.limited ? 2 : 0)
    - (kids && forFamilies(item) ? 2 : 0)
    + random() * 2;
}

// context: { items, date, budget, centre, picked, kids, isOpen(item, from, to) => true | false | null, random }
function choose(slot, stops, allowance, context, excluded = new Set()) {
  const { centre, date, isOpen } = context;
  const others = stops.map(({ item }) => item);
  const before = stops.filter((stop) => stop.slot.start < slot.start).at(-1);
  const ranked = context.items
    .filter((item) => suits(item, slot, context) && item.price.gbp <= allowance
      && !excluded.has(item.id) && !others.some(({ name }) => name === item.name))
    .map((item) => [score(item, before?.item ?? centre, others, context), item])
    .sort((a, b) => a[0] - b[0]);
  for (const [, item] of ranked) {
    const { arrive, leave } = timing(item, slot, date);
    const open = item.time ? true : isOpen(item, arrive, leave);
    if (open !== false) return { slot, item, arrive, leave, hoursKnown: open === true };
  }
  return null;
}

function cheapest(slot, context) {
  const { items, date, isOpen } = context;
  const { arrive, leave } = timing({}, slot, date);
  return items.filter((item) => suits(item, slot, context))
    .sort((a, b) => a.price.gbp - b.price.gbp)
    .find((item) => item.time || isOpen(item, arrive, leave) !== false)?.price.gbp;
}

export const planCost = (stops) => stops.reduce((sum, { item }) => sum + item.price.gbp, 0);

// hours: { from: '10:00', until: '01:00' }, where until may be empty
export function buildPlan(context, hours, now = new Date()) {
  const upcoming = schedule(hours, context, now);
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
  const missing = upcoming.filter((slot) => wants(slot, context.picked) && !stops.some((stop) => stop.slot === slot)).map(({ label }) => label);
  return { stops, missing };
}

// Replaces one stop and leaves the rest alone. Returns null when nothing else fits.
export function swapStop(stops, index, context, rejected) {
  const others = stops.filter((_, i) => i !== index);
  const stop = choose(stops[index].slot, others, context.budget - planCost(others), context, rejected);
  return stop && stops.with(index, stop);
}
