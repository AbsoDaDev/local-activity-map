// What the front page offers. No page code, so it can be tested on its own.
import { WANTS } from './plan.js';

const pick = (...wants) => wants.flatMap((want) => WANTS[want]);
const DAYTIME = { from: '14:00', until: '23:00', last: '15:30' };
const EVENING = { from: '17:30', until: '', last: '19:00' };

// last: once it is later than this today, the plan is for tomorrow. An empty until runs into the night.
export const MOODS = [
  { label: 'Date night', budget: 90, picked: pick('Food', 'Shows'), from: '17:30', until: '', last: '18:30' },
  { label: 'Broke but bored', budget: 15, picked: pick('Food', 'Sightseeing', 'Markets'), from: '11:00', until: '18:00', last: '13:00' },
  { label: 'Rainy day', budget: 60, picked: ['Food', 'Museums & art', 'Sport & games', 'Stage & screen'], from: '11:00', until: '22:00', last: '14:00' },
  { label: 'Big night out', budget: 80, picked: pick('Food', 'Shows', 'Nightlife'), from: '17:30', until: '', last: '19:00' },
  { label: 'With the kids', budget: 60, picked: [], kids: true, from: '10:00', until: '18:00', last: '12:00' },
];

const clock = (date) => date.toTimeString().slice(0, 5);

export function surprise(now = new Date()) {
  const time = clock(now);
  const evening = time > DAYTIME.last && time <= EVENING.last;
  return { label: 'Surprise me', budget: 80, picked: [], ...(evening ? EVENING : DAYTIME) };
}

export const isTomorrow = ({ last }, now = new Date()) => clock(now) > last;

// Leaves out names with several branches nearby, which make for a dull surprise.
export function withoutChains(places) {
  const branches = Map.groupBy(places, ({ name }) => name.toLowerCase());
  return places.filter(({ name }) => branches.get(name.toLowerCase()).length < 3);
}

// The next events to begin, soonest first, one entry per show.
export function startingSoon(events, now = new Date(), count = 12) {
  const names = new Set();
  return events
    .filter(({ date, time, status }) => date && time && !['cancelled', 'postponed'].includes(status))
    .map((event) => ({ event, start: new Date(`${event.date}T${event.time}`) }))
    .filter(({ start }) => start > now)
    .sort((a, b) => a.start - b.start)
    .filter(({ event }) => !names.has(event.name) && names.add(event.name))
    .slice(0, count);
}

export function countdown(start, now = new Date()) {
  const minutes = Math.max(1, Math.round((start - now) / 60_000));
  if (minutes < 60) return `Starts in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Starts in ${hours}h${hours < 6 && minutes % 60 ? ` ${minutes % 60}m` : ''}`;
  return `In ${Math.floor(hours / 24)} ${hours < 48 ? 'day' : 'days'}`;
}
