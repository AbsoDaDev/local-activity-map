import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSavedPlaces, mergeEvents, placesWithin, toEvent, toPlace, toSkiddleEvent, webUrl } from './sources.js';

test('places use the centre of mapped buildings and drop unusable entries', () => {
  const place = toPlace({ type: 'way', id: 1, center: { lat: 51, lon: 0 }, tags: { name: 'X', amenity: 'nightclub' } });
  assert.equal(place.category, 'Clubs');
  assert.equal(place.lat, 51);
  assert.equal(toPlace({ type: 'node', id: 2, lat: 1, lon: 1, tags: { amenity: 'bar' } }), null);
});

test('events keep venue-local time and tolerate missing details', () => {
  const event = toEvent({
    id: 'a', name: 'Gig', url: 'https://example.com/a',
    dates: { start: { localDate: '2027-01-02', localTime: '19:30:00' }, status: { code: 'onsale' } },
    classifications: [{ segment: { name: 'Music' } }],
    _embedded: { venues: [{ name: 'Hall', location: { latitude: '51.5', longitude: '-0.1' } }] },
  });
  assert.deepEqual([event.date, event.time, event.lat, event.category], ['2027-01-02', '19:30', 51.5, 'Music']);
  assert.deepEqual([toEvent({ id: 'b', name: 'TBA' }).lat, toEvent({ id: 'b', name: 'TBA' }).category], [null, 'Other']);
});

test('only web links are passed to the page', () => {
  assert.equal(webUrl('javascript:alert(1)'), null);
  assert.equal(webUrl('https://example.com'), 'https://example.com/');
});

test('prices use published figures first, then typical ones, and never invent attraction prices', () => {
  const price = (tags) => toPlace({ type: 'node', id: 1, lat: 1, lon: 1, tags: { name: 'X', ...tags } }).price;
  assert.deepEqual(price({ tourism: 'museum', fee: 'yes', charge: '29 GBP' }), { gbp: 29, label: '£29' });
  assert.deepEqual(price({ tourism: 'museum', fee: 'no' }), { gbp: 0, label: 'Free' });
  assert.equal(price({ amenity: 'nightclub' }).label, 'about £20');
  assert.equal(price({ tourism: 'attraction' }).gbp, null);
  assert.equal(price({ tourism: 'gallery', fee: 'yes' }).gbp, null);
  const event = { id: 'a', name: 'Gig', priceRanges: [{ currency: 'EUR', min: 24 }] };
  assert.deepEqual(toEvent(event, { EUR: 1.2 }).price, { gbp: 20, label: 'from EUR 24' });
  assert.equal(toEvent(event).price.gbp, null);
});

test('limited-time events are festivals, pop-ups and runs that end soon', () => {
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const run = (name, start, end) => toEvent({ id: name, name, dates: { start: { localDate: day(start) }, end: { localDate: day(end) } } }).limited;
  assert.equal(run('Light show', -5, 10), true);
  assert.equal(run('Long run', -5, 400), false);
  assert.equal(run('Gig', 2, 2), false);
  assert.equal(run('Pop-up market', 2, 2), true);
});

test('Skiddle events keep overnight club nights as one date', () => {
  const event = toSkiddleEvent({
    id: '9', EventCode: 'CLUB', eventname: 'Night', date: '2027-01-02', startdate: '2027-01-02T22:30:00+00:00', enddate: '2027-01-03T05:00:00+00:00',
    openingtimes: { doorsopen: '22:30' }, entryprice: '£12.50', cancelled: '0', link: 'https://example.com', venue: { name: 'V', latitude: 51.5, longitude: -0.1 },
  });
  assert.deepEqual([event.category, event.endDate, event.time, event.price.gbp, event.limited, event.status], ['Clubs', '2027-01-02', '22:30', 12.5, false, '']);
  assert.equal(toSkiddleEvent({ id: 1 }).lat, null);
});

test('the same show from two sellers appears once', () => {
  const show = { venue: 'O2', date: '2027-01-02', time: '19:00' };
  assert.equal(mergeEvents([[{ ...show, name: 'The Band' }], [{ ...show, name: 'the band!' }, { ...show, name: 'Other' }]]).length, 2);
});

test('saved places answer only searches they fully cover', async () => {
  const saved = await loadSavedPlaces();
  const soho = placesWithin(saved, { lat: 51.513, lon: -0.135, km: 1 });
  assert.ok(soho.length > 200 && soho.length < saved.items.length);
  assert.ok(soho.some(({ category }) => category === 'Clubs'));
  assert.equal(placesWithin(saved, { lat: 51.507, lon: 0.2, km: 10 }), null);
  assert.equal(placesWithin(saved, { lat: 48.857, lon: 2.352, km: 1 }), null);
});
