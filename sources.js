// Fetches activity data from outside services and normalises it for the page.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createCache, createQueue } from './limits.js';
import { metresBetween } from './public/plan.js';

const HEADERS = { 'User-Agent': 'local-activity-map/0.1' };

// Some categories are only useful, or manageable in number, with an extra filter.
const CATEGORY_TAGS = [
  ['Food', 'amenity', ['restaurant', 'cafe'], '[opening_hours]'],
  ['Clubs', 'amenity', ['nightclub']],
  ['Bars & pubs', 'amenity', ['bar', 'pub', 'biergarten']],
  ['Live venues', 'amenity', ['music_venue', 'events_venue', 'concert_hall']],
  ['Stage & screen', 'amenity', ['theatre', 'cinema', 'arts_centre']],
  ['Museums & art', 'tourism', ['museum', 'gallery']],
  ['Attractions', 'tourism', ['attraction', 'zoo', 'theme_park', 'aquarium']],
  ['Sport & games', 'leisure', ['stadium', 'bowling_alley', 'escape_game', 'ice_rink', 'amusement_arcade']],
  ['Markets', 'amenity', ['marketplace']],
];

// Groups that commonly rely on volunteers. Being listed does not mean they need any now.
const VOLUNTEER_TAGS = [
  ['Food & clothing banks', 'social_facility', ['food_bank', 'soup_kitchen', 'clothing_bank']],
  ['Charities', 'office', ['charity']],
  ['Charity shops', 'shop', ['charity']],
  ['Community centres', 'amenity', ['community_centre']],
  ['Community gardens', 'garden:type', ['community']],
  ['Animal shelters', 'amenity', ['animal_shelter']],
];
const ALL_TAGS = [...CATEGORY_TAGS, ...VOLUNTEER_TAGS];

// Rough spend per person in pounds, used only when no real price is published.
const TYPICAL_GBP = {
  restaurant: 22, cafe: 9, nightclub: 20, bar: 18, pub: 14, biergarten: 14,
  music_venue: 25, events_venue: 25, concert_hall: 35, theatre: 40, cinema: 14, arts_centre: 15,
  museum: 18, gallery: 0, zoo: 28, theme_park: 35, aquarium: 28,
  stadium: 30, bowling_alley: 14, escape_game: 28, ice_rink: 15, amusement_arcade: 12, marketplace: 10,
  Music: 40, Sports: 45, 'Arts & Theatre': 40, Film: 14, Other: 25,
  Festivals: 35, Exhibitions: 18, Comedy: 18, Family: 15, Clubs: 20, 'Bars & pubs': 10,
};

export class SourceError extends Error {}
class BusySourceError extends SourceError {}

// Open to any project. The main server, overpass-api.de, asks websites not to use it and refuses some hosts.
const PLACES_URL = 'https://overpass.private.coffee/api/interpreter';

const MINUTE = 60_000;
const locations = createCache({ max: 500, ttlMs: 24 * 60 * MINUTE });
const places = createCache({ max: 20, ttlMs: 6 * 60 * MINUTE }); // several megabytes each in big cities
const events = createCache({ max: 60, ttlMs: 30 * MINUTE });
const exchangeRates = createCache({ max: 1, ttlMs: 12 * 60 * MINUTE });

// Photon is free to use in projects that are fair with it.
const lookupQueue = createQueue({ atOnce: 1, gapMs: 1100, maxWaiting: 10 });
const postcodeQueue = createQueue({ atOnce: 2, gapMs: 100, maxWaiting: 30 });
const placesQueue = createQueue({ atOnce: 2, maxWaiting: 10 });
const eventsQueue = createQueue({ atOnce: 4, maxWaiting: 30 });

async function getJson(name, url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, headers: HEADERS, signal: AbortSignal.timeout(40_000) });
  } catch (error) {
    // The address is left out because it can contain an API key.
    console.error(`${name} unreachable:`, error.cause?.code ?? error.cause?.message ?? error.name);
    throw new SourceError(`${name} could not be reached. Try again shortly.`);
  }
  if ([429, 503, 504].includes(res.status)) throw new BusySourceError(`${name} is busy. Wait a minute and try again.`);
  if (res.status === 401) throw new SourceError(`${name} rejected the API key. Check .env and restart.`);
  if (!res.ok) throw Object.assign(new SourceError(`${name} returned an error (${res.status}).`), { status: res.status });
  try {
    return await res.json();
  } catch {
    throw new SourceError(`${name} sent an unreadable reply.`);
  }
}

export function webUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// Where event sellers keep their pictures. The page may only load images from these (see server.js).
export const PICTURE_HOSTS = ['d31fr2pwly4c4s.cloudfront.net', 'skiddle.imgix.net', 's1.ticketm.net'];

function picture(value) {
  const url = webUrl(value)?.replace(/^http:/, 'https:');
  return url && PICTURE_HOSTS.includes(new URL(url).host) ? { url } : null;
}

// Prices are { gbp, label }. gbp is null when there is nothing sensible to compare.
function typicalPrice(kind) {
  const gbp = TYPICAL_GBP[kind];
  if (gbp == null) return { gbp: null, label: 'Price not listed' };
  return { gbp, label: gbp ? `about £${gbp}` : 'usually free' };
}

function placePrice(tags, kind) {
  if (tags.fee === 'no') return { gbp: 0, label: 'Free' };
  const charge = /^(?:£\s?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s?(?:GBP|£))$/.exec(tags.charge?.trim() ?? '');
  if (charge) return { gbp: Number(charge[1] ?? charge[2]), label: `£${charge[1] ?? charge[2]}` };
  if (tags.fee === 'yes' && !TYPICAL_GBP[kind]) return { gbp: null, label: 'Paid, price not listed' };
  return typicalPrice(kind);
}

function eventPrice(event, category, rates) {
  const range = event.priceRanges?.find(({ min }) => min != null);
  if (!range) return typicalPrice(category);
  const rate = range.currency === 'GBP' ? 1 : rates[range.currency];
  return {
    gbp: rate ? range.min / rate : null,
    label: range.min ? `from ${range.currency === 'GBP' ? '£' : `${range.currency} `}${range.min}` : 'Free',
  };
}

// "Kings Cross, London" and "king's cross station" both become "kings cross".
const plainName = (text) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’.]/g, '')
  .replace(/,.*$/, '').replace(/\s+station$/, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Areas are saved with the most important first, so the first match is the best one.
export function savedLocation({ areas }, query) {
  const place = query.split(',').slice(1).join(',').trim();
  if (place && !/^(greater )?london\b/i.test(place)) return null;
  const area = areas.find(({ name }) => plainName(name) === plainName(query));
  if (!area) return null;
  return {
    name: area.name === 'London' ? 'London, United Kingdom' : `${area.name}, London, United Kingdom`,
    lat: area.lat, lon: area.lon, address: { country_code: 'gb', state: 'England' },
  };
}

export function toLocation({ geometry, properties: p }) {
  const [lon, lat] = geometry.coordinates;
  const name = [...new Set([p.name ?? [p.housenumber, p.street].filter(Boolean).join(' '), p.city, p.state, p.country])].filter(Boolean).join(', ');
  return { name, lat, lon, address: { country_code: p.countrycode?.toLowerCase(), state: p.state } };
}

// Accepts full postcodes and districts, with or without the space: "NW1 5DP", "nw15dp", "NW1".
export function readPostcode(query) {
  const text = query.replace(/,?\s*london$/i, '').replace(/\s+/g, '').toUpperCase();
  const [, district, rest] = text.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})?$/) ?? [];
  return district ? { district, full: rest ? `${district} ${rest}` : null } : null;
}

export function postcodeLocation(result) {
  const [country] = [result.country].flat();
  // A district can cover several councils, so only a full postcode names one.
  return {
    name: [result.postcode ?? result.outcode, result.postcode && result.admin_district, country].filter(Boolean).join(', '),
    lat: result.latitude, lon: result.longitude, address: { country_code: 'gb', state: country },
  };
}

async function findPostcode({ district, full }) {
  // Central districts such as W1 and EC1 only exist with a letter, so try a central one.
  // W1A is mostly mailing addresses, so W1 uses W1B, beside Oxford Circus.
  const paths = full ? [`postcodes/${encodeURIComponent(full)}`] : [`outcodes/${district}`, `outcodes/${district}${district === 'W1' ? 'B' : 'A'}`];
  for (const path of paths) {
    try {
      const { result } = await getJson('Postcode search', `https://api.postcodes.io/${path}`);
      if (result?.latitude != null) return postcodeLocation(result);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  return null;
}

export async function findLocation(query) {
  const postcode = readPostcode(query);
  if (postcode) return locations(`postcode ${postcode.full ?? postcode.district}`, () => postcodeQueue(() => findPostcode(postcode)));
  const saved = savedLocation(await loadSavedPlaces(), query);
  if (saved) return saved;
  return locations(query.toLowerCase(), () => lookupQueue(async () => {
    const params = new URLSearchParams({ q: query, limit: '1', lang: 'en' });
    const { features } = await getJson('Place search', `https://photon.komoot.io/api/?${params}`).catch(() => {
      throw new SourceError('AbsoExplore covers London for now. Try an area, station or postcode, like Camden Town or NW1.');
    });
    return features?.length ? toLocation(features[0]) : null;
  }));
}

export function toPlace(element) {
  const { tags = {} } = element;
  const match = ALL_TAGS.find(([, key, values]) => values.includes(tags[key]));
  const { lat, lon } = element.center ?? element;
  if (!match || !tags.name || lat == null || lon == null) return null;
  const [category, key] = match;
  const volunteer = VOLUNTEER_TAGS.includes(match);
  return {
    id: `${element.type}/${element.id}`,
    name: tags.name,
    category,
    kind: tags[key],
    lat,
    lon,
    address: [tags['addr:housenumber'], tags['addr:street'], tags['addr:postcode']].filter(Boolean).join(' '),
    hours: tags.opening_hours ?? '',
    url: webUrl(tags.website ?? tags['contact:website']),
    price: volunteer ? { gbp: null, label: '' } : placePrice(tags, tags[key]),
    volunteer,
    notable: Boolean(tags.wikidata || tags.wikipedia),
    wikidata: /^Q\d+$/.exec(tags.wikidata ?? '')?.[0],
  };
}

// The names people search for in an area, biggest first.
const AREA_KINDS = ['city', 'town', 'borough', 'suburb', 'quarter', 'neighbourhood', 'village', 'square', 'station'];
export async function downloadAreas(url, { lat, lon, km }) {
  const around = `(around:${km * 1000},${lat},${lon})`;
  const query = `[out:json][timeout:60];(node[name][place~"^(${AREA_KINDS.join('|')})$"]${around};node[name][railway=station]${around};);out;`;
  const data = await getJson('OpenStreetMap', url, { method: 'POST', body: new URLSearchParams({ data: query }) });
  if (data.remark) throw new SourceError('OpenStreetMap ran out of time.');
  return data.elements
    .map((node) => ({ name: node.tags.name, lat: node.lat, lon: node.lon, rank: AREA_KINDS.indexOf(node.tags.place ?? 'station') }))
    .sort((a, b) => a.rank - b.rank || metresBetween({ lat, lon }, a) - metresBetween({ lat, lon }, b))
    .map(({ rank, ...area }) => area);
}

export async function downloadPlaces(url, { lat, lon, km }, seconds = 30) {
  const filters = ALL_TAGS.map(([, key, values, extra = '']) =>
    `nwr[name]["${key}"~"^(${values.join('|')})$"]${extra}(around:${km * 1000},${lat},${lon});`);
  const data = await getJson('OpenStreetMap', url, {
    method: 'POST',
    body: new URLSearchParams({ data: `[out:json][timeout:${seconds}];(${filters.join('')});out center tags;` }),
  });
  // Overpass reports timeouts as a 200 with a remark and partial data.
  if (data.remark) throw new SourceError('OpenStreetMap ran out of time. Try a smaller distance.');
  return data.elements.map(toPlace).filter(Boolean);
}

// London is saved with the site (see update-places.js), so it works even when the live service does not.
let saved;
export function loadSavedPlaces() {
  saved ??= readFile(new URL('data/london.json.gz', import.meta.url)).then((file) => JSON.parse(gunzipSync(file)));
  return saved;
}

export function placesWithin({ area, items }, wanted) {
  if (metresBetween(area, wanted) + wanted.km * 1000 > area.km * 1000) return null;
  return items.filter((item) => metresBetween(wanted, item) <= wanted.km * 1000);
}

export async function getPlaces(area) {
  const nearby = placesWithin(await loadSavedPlaces(), area);
  if (nearby) return nearby;
  return places(`${area.lat},${area.lon},${area.km}`, () => placesQueue(async () => {
    try {
      return await downloadPlaces(PLACES_URL, area);
    } catch (error) {
      if (!(error instanceof BusySourceError)) throw error;
      await new Promise((done) => setTimeout(done, 10_000)); // the wait the service asks for
      return downloadPlaces(PLACES_URL, area);
    }
  }));
}

// Festivals, pop-ups and runs that end soon, as opposed to ordinary dated events.
function isLimited({ name, category, date, endDate, endUnknown }) {
  if (category === 'Festivals' || /pop-?up|limited[- ]time|one night only|last chance|farewell/i.test(name)) return true;
  return !endUnknown && endDate > date && Date.parse(endDate) - Date.now() < 90 * 86_400_000;
}

export function finishEvent(event) {
  return { ...event, limited: isLimited(event) };
}

// Sellers list a run as one entry per day. Joins them, keeping the first entry and every date.
export function joinRuns(items) {
  const runs = new Map();
  for (const item of items.toSorted(byStart)) {
    const key = eventKey(item, item.venue);
    const run = runs.get(key);
    if (!run) runs.set(key, { ...item, dates: [item.date] });
    else {
      if (!run.dates.includes(item.date)) run.dates.push(item.date);
      if (item.endDate > run.endDate) run.endDate = item.endDate;
    }
  }
  return [...runs.values()];
}

export function toEvent(event, rates = {}) {
  const venue = event._embedded?.venues?.[0];
  const point = venue?.location;
  const segment = event.classifications?.[0]?.segment?.name;
  const category = !segment || segment === 'Undefined' || segment === 'Miscellaneous' ? 'Other' : segment;
  const date = event.dates?.start?.localDate ?? '';
  return finishEvent({
    id: event.id,
    name: event.name,
    category,
    lat: point ? Number(point.latitude) : null,
    lon: point ? Number(point.longitude) : null,
    venue: venue?.name ?? '',
    // Local to the venue, which may not share the visitor's time zone.
    date,
    endDate: event.dates?.end?.localDate ?? date,
    time: event.dates?.start?.localTime?.slice(0, 5) ?? '',
    status: event.dates?.status?.code ?? '',
    url: webUrl(event.url),
    photo: picture(event.images?.find(({ width }) => width >= 400 && width <= 1100)?.url),
    price: eventPrice(event, category, rates),
  });
}

const SKIDDLE_CATEGORIES = {
  FEST: 'Festivals', EXHIB: 'Exhibitions', LIVE: 'Music', CLUB: 'Clubs', THEATRE: 'Arts & Theatre', ARTS: 'Arts & Theatre',
  COMEDY: 'Comedy', KIDS: 'Family', BARPUB: 'Bars & pubs', SPORT: 'Sports',
};

// Advance ticket prices first, then the price on the door, then a typical one.
// Skiddle sends 0 for some events that do cost money, so 0 alone never means free.
function skiddlePrice({ ticketpricing, entryprice }, category) {
  const pounds = (value) => (value ? `£${value.toFixed(2).replace('.00', '')}` : 'Free');
  const [min, max] = [ticketpricing?.minPrice, ticketpricing?.maxPrice].map((value) => (value == null || value === '' ? NaN : Number(value)));
  if (min >= 0 && (min || max)) return { gbp: min, label: max > min ? `${pounds(min)} to ${pounds(max)}` : pounds(min) };
  const door = /\d+(?:\.\d+)?/.exec(entryprice ?? '')?.[0];
  if (Number(door)) return { gbp: Number(door), label: pounds(Number(door)) };
  if (/free/i.test(entryprice ?? '')) return { gbp: 0, label: 'Free' };
  return min === 0 || door != null ? { gbp: null, label: 'Price not listed' } : typicalPrice(category);
}

export function toSkiddleEvent(event) {
  const { venue = {}, openingtimes = {} } = event;
  const category = SKIDDLE_CATEGORIES[event.EventCode] ?? 'Other';
  const lat = Number(venue.latitude);
  const lon = Number(venue.longitude);
  const located = Boolean(lat || lon);
  const date = (event.date ?? event.startdate ?? '').slice(0, 10);
  return finishEvent({
    id: `skiddle/${event.id}`,
    name: event.eventname ?? 'Untitled event',
    category,
    lat: located ? lat : null,
    lon: located ? lon : null,
    venue: venue.name ?? '',
    date,
    // Club nights end the next morning; that is still one date.
    endDate: Date.parse(event.enddate) - Date.parse(event.startdate) > 86_400_000 ? event.enddate.slice(0, 10) : date,
    time: (openingtimes.doorsopen || event.startdate?.slice(11, 16) || '').slice(0, 5),
    status: String(event.cancelled) === '1' ? 'cancelled' : '',
    url: webUrl(event.link),
    photo: picture(event.xlargeimageurl) ?? picture(event.largeimageurl) ?? picture(event.imageurl),
    price: skiddlePrice(event, category),
  });
}

function getTicketmaster({ lat, lon, km, days, date }, apiKey) {
  return events(`ticketmaster:${lat},${lon},${km},${date ?? days}`, () => eventsQueue(async () => {
    const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
    const now = Date.now();
    const params = new URLSearchParams({
      apikey: apiKey,
      latlong: `${lat},${lon}`,
      radius: km,
      unit: 'km',
      ...(date
        ? { localStartDateTime: `${date}T00:00:00,${date}T23:59:59` }
        : { startDateTime: stamp(now), endDateTime: stamp(now + days * 86_400_000) }),
      sort: 'date,asc',
      size: 200,
      locale: '*',
    });
    const data = await getJson('Ticketmaster', `https://app.ticketmaster.com/discovery/v2/events.json?${params}`);
    const found = data._embedded?.events ?? [];
    const foreign = found.some(({ priceRanges }) => priceRanges?.some(({ currency }) => currency !== 'GBP'));
    // Without rates, foreign prices still show; they just cannot be compared.
    const rates = foreign ? await getRates().catch(() => ({})) : {};
    const items = joinRepeats(found.map((event) => toEvent(event, rates)));
    return { items, unloaded: Math.max((data.page?.totalElements ?? 0) - found.length, 0) };
  }));
}

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Loads up to five pages of 100.
async function searchSkiddle({ lat, lon, km }, apiKey, filters) {
  const page = (offset) => eventsQueue(() => getJson('Skiddle', `https://www.skiddle.com/api/v1/events/search/?${new URLSearchParams({
    api_key: apiKey, latitude: lat, longitude: lon, radius: Math.ceil(km / 1.609), limit: 100, offset, ...filters,
  })}`));
  const first = await page(0);
  const total = Number(first.totalcount) || 0;
  const offsets = [100, 200, 300, 400].filter((offset) => offset < total);
  const rest = await Promise.all(offsets.map(page));
  const found = new Map([first, ...rest].flatMap(({ results }) => results ?? []).map((event) => [event.id, event]));
  return { items: [...found.values()].map(toSkiddleEvent), unloaded: Math.max(total - found.size, 0) };
}

// Festivals and exhibitions for the next 90 days, whatever dates were asked for, so each run's real end is known.
const LIMITED_CODES = ['FEST', 'EXHIB'];
function getSkiddleRuns(area, apiKey) {
  return events(`runs:${area.lat},${area.lon},${area.km}`, async () => {
    const filters = { minDate: isoDay(Date.now()), maxDate: isoDay(Date.now() + 90 * DAY) };
    const lists = await Promise.all(LIMITED_CODES.map((eventcode) => searchSkiddle(area, apiKey, { ...filters, eventcode })));
    return lists.flatMap(({ items, unloaded }) => {
      // Anything still going near the last date loaded may carry on past it.
      const last = unloaded ? items.map(({ date }) => date).sort().at(-1) : filters.maxDate;
      const certainBefore = isoDay(Date.parse(last) - 2 * DAY);
      return joinRuns(items).map((run) => ({ ...run, endUnknown: run.dates.length > 1 && run.endDate >= certainBefore }));
    });
  });
}

// Several dates of one show, where the last one loaded may not be the last there is.
export function joinRepeats(items) {
  return joinRuns(items).map((item) => (item.dates.length > 1 ? { ...item, endDate: item.date } : item));
}

// The runs open between two days. A run already under way counts from the first of those days.
export function runsBetween(runs, from, to) {
  return runs.flatMap((run) => {
    const oneEntry = run.dates.length === 1;
    const date = oneEntry && run.date < from && run.endDate >= from ? from : run.dates.find((day) => day >= from);
    if (!date || date > to) return [];
    const event = finishEvent({ ...run, date });
    const lastDay = run.dates.length > 1 && !run.endUnknown && date === run.endDate;
    return [{ ...event, limited: event.limited || lastDay }];
  });
}

function getSkiddle(area, apiKey) {
  const { lat, lon, km, days, date } = area;
  return events(`skiddle:${lat},${lon},${km},${date ?? days}`, async () => {
    const from = date ?? isoDay(Date.now());
    const to = date ?? isoDay(Date.now() + days * DAY);
    const [all, runs] = await Promise.all([
      searchSkiddle(area, apiKey, { minDate: from, maxDate: to }),
      getSkiddleRuns(area, apiKey),
    ]);
    const limited = runsBetween(runs, from, to);
    const inRuns = new Set(limited.map(({ name, venue }) => eventKey({ name }, venue)));
    const others = joinRepeats(all.items).filter((item) => !inRuns.has(eventKey(item, item.venue)));
    return { items: [...limited, ...others], unloaded: all.unloaded };
  });
}

const eventKey = ({ name }, ...rest) => [name, ...rest].join('|').toLowerCase().replace(/[^a-z0-9|]/g, '');
const byStart = (a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);

// The same show is often sold in several places.
export function mergeEvents(lists) {
  const seen = new Map();
  for (const event of lists.flat()) {
    const key = eventKey(event, event.venue, event.date);
    if (!seen.has(key)) seen.set(key, event);
  }
  return [...seen.values()].sort(byStart);
}

// Pass days for a rolling window from now, or date for one calendar day at the venue.
// Returns null when no provider has a key.
export async function getEvents(area, { ticketmaster, skiddle }) {
  const requests = [ticketmaster && getTicketmaster(area, ticketmaster), skiddle && getSkiddle(area, skiddle)].filter(Boolean);
  if (!requests.length) return null;
  const results = await Promise.allSettled(requests);
  const loaded = results.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
  const failed = results.find(({ status }) => status === 'rejected')?.reason;
  if (!loaded.length) throw failed;
  const items = mergeEvents(loaded.map((source) => source.items));
  const unloaded = loaded.reduce((sum, source) => sum + source.unloaded, 0);
  return { items, unloaded, warning: failed?.message ?? '' };
}
