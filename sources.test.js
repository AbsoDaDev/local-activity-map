import test from 'node:test';
import assert from 'node:assert/strict';
import { joinRepeats, joinRuns, loadSavedPlaces, mergeEvents, placesWithin, postcodeLocation, readPostcode, runsBetween, savedLocation, toEvent, toLocation, toPlace, toSkiddleEvent, webUrl } from './sources.js';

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

test('daily entries for one exhibition become a run with a real end date', () => {
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const entry = (offset) => toSkiddleEvent({ id: offset, EventCode: 'EXHIB', eventname: 'Private Lives', date: day(offset), venue: { name: 'Gallery' } });
  const runs = joinRuns([3, 1, 2, 5].map(entry));
  assert.equal(runs.length, 1);
  const [now] = runsBetween(runs, day(1), day(7));
  assert.deepEqual([now.date, now.endDate, now.limited], [day(1), day(5), true]);
  assert.equal(runsBetween(runs, day(4), day(4)).length, 0); // closed that day
  assert.equal(runsBetween(runs, day(5), day(5))[0].date, day(5));
  const [single] = runsBetween(joinRuns([{ ...entry(-3), endDate: day(9) }]), day(0), day(0));
  assert.equal(single.date, day(0));
});

test('ticket prices win over door prices and read cleanly', () => {
  const price = (extra) => toSkiddleEvent({ id: 1, EventCode: 'CLUB', ...extra }).price.label;
  assert.equal(price({ ticketpricing: { minPrice: 12.5, maxPrice: 12.5 }, entryprice: '£20.00' }), '£12.50');
  assert.equal(price({ entryprice: '£18.00' }), '£18');
  assert.equal(price({ entryprice: '£0.00' }), 'Price not listed');
  assert.equal(price({ ticketpricing: { minPrice: '10.00', maxPrice: '25.00' } }), '£10 to £25');
  assert.equal(price({ ticketpricing: { minPrice: 0, maxPrice: 0 }, entryprice: '' }), 'Price not listed');
  assert.equal(price({ ticketpricing: { minPrice: 0, maxPrice: 0 }, entryprice: 'Free entry' }), 'Free');
  assert.equal(price({ ticketpricing: { minPrice: null, maxPrice: null } }), 'about £20');
  assert.equal(price({}), 'about £20');
});

test('an end date is only claimed when it is known', () => {
  const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const show = (offset, name = 'Show') => toSkiddleEvent({ id: offset, EventCode: 'THEATRE', eventname: name, date: day(offset), venue: { name: 'V' } });
  const [repeat] = joinRepeats([show(1), show(2), show(3)]);
  assert.deepEqual([repeat.dates.length, repeat.endDate, repeat.limited], [3, day(1), false]);
  const [run] = joinRuns([show(1), show(2)]);
  assert.equal(runsBetween([{ ...run, endUnknown: true }], day(1), day(1))[0].limited, false);
  assert.equal(runsBetween([run], day(2), day(2))[0].limited, true); // its last day
});

test('London searches use saved areas and leave other cities alone', async () => {
  const saved = await loadSavedPlaces();
  const find = (query) => savedLocation(saved, query);
  assert.ok(Math.abs(find('London').lat - 51.507) < 0.01);
  for (const query of ['soho', 'Camden Town', "King's Cross", 'kings cross, london', 'Brixton Station']) {
    assert.match(find(query).name, /London/, query);
  }
  assert.equal(find('Soho, New York'), null);
  assert.equal(find('Manchester'), null);
});

test('place search results become a readable name', () => {
  const place = toLocation({ geometry: { coordinates: [-2.2, 53.4] }, properties: { name: 'Manchester', state: 'England', country: 'United Kingdom', countrycode: 'GB' } });
  assert.deepEqual(place, { name: 'Manchester, England, United Kingdom', lat: 53.4, lon: -2.2, address: { country_code: 'gb', state: 'England' } });
});

test('postcodes are recognised however they are typed', () => {
  for (const query of ['NW15DP', 'nw1 5dp', ' NW1  5DP ', 'NW1 5DP, London']) {
    assert.deepEqual(readPostcode(query), { district: 'NW1', full: 'NW1 5DP' }, query);
  }
  assert.equal(readPostcode('sw1a1aa').full, 'SW1A 1AA');
  assert.deepEqual(readPostcode('E17'), { district: 'E17', full: null });
  for (const query of ['Soho', 'London', '10 Downing Street', 'NW1 5D']) assert.equal(readPostcode(query), null, query);
});

test('postcode results become a readable name', () => {
  assert.deepEqual(postcodeLocation({ postcode: 'NW1 5DP', latitude: 51.5, longitude: -0.1, admin_district: 'Westminster', country: 'England' }),
    { name: 'NW1 5DP, Westminster, England', lat: 51.5, lon: -0.1, address: { country_code: 'gb', state: 'England' } });
  assert.equal(postcodeLocation({ outcode: 'NW1', latitude: 1, longitude: 1, admin_district: ['Camden', 'Westminster'], country: ['England'] }).name, 'NW1, England');
});

test('Skiddle events use the largest picture from a known address', () => {
  const small = 'http://d31fr2pwly4c4s.cloudfront.net/small.jpg';
  const large = 'https://d31fr2pwly4c4s.cloudfront.net/large.jpg';
  const photo = (event) => toSkiddleEvent({ id: 1, ...event }).photo;
  assert.deepEqual(photo({ imageurl: small, largeimageurl: large }), { url: large });
  assert.deepEqual(photo({ imageurl: small, xlargeimageurl: 'https://elsewhere.test/x.jpg' }), { url: small.replace('http:', 'https:') });
  assert.equal(photo({}), null);
});
