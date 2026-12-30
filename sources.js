// Fetches activity data from outside services and normalises it for the page.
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

const cache = new Map();
function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = load();
  cache.set(key, { value, expires: Date.now() + ttlMs });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  return value;
}

async function getJson(name, url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, headers: HEADERS, signal: AbortSignal.timeout(40_000) });
  } catch {
    throw new SourceError(`${name} could not be reached. Try again shortly.`);
  }
  if (res.status === 429) throw new SourceError(`${name} is busy. Wait a minute and try again.`);
  if (res.status === 401) throw new SourceError(`${name} rejected the API key. Check .env and restart.`);
  if (!res.ok) throw new SourceError(`${name} returned an error (${res.status}).`);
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

// Nominatim allows at most one request per second, so lookups queue.
let nextLookup = Promise.resolve();
export function findLocation(query) {
  return cached(`geo:${query.toLowerCase()}`, 24 * 3600_000, () => {
    const lookup = nextLookup.then(async () => {
      const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '1', addressdetails: '1', 'accept-language': 'en' });
      const [hit] = await getJson('Place search', `https://nominatim.openstreetmap.org/search?${params}`);
      if (!hit) return null;
      const { country_code, state } = hit.address ?? {};
      return { name: hit.display_name, lat: Number(hit.lat), lon: Number(hit.lon), address: { country_code, state } };
    });
    nextLookup = lookup.catch(() => {}).then(() => new Promise((done) => setTimeout(done, 1100)));
    return lookup;
  });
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
  };
}

export function getPlaces({ lat, lon, km }) {
  return cached(`places:${lat},${lon},${km}`, 6 * 3600_000, async () => {
    const filters = ALL_TAGS.map(([, key, values, extra = '']) =>
      `nwr[name]["${key}"~"^(${values.join('|')})$"]${extra}(around:${km * 1000},${lat},${lon});`);
    const data = await getJson('OpenStreetMap', 'https://overpass-api.de/api/interpreter', {
      method: 'POST',
      body: new URLSearchParams({ data: `[out:json][timeout:30];(${filters.join('')});out center tags;` }),
    });
    // Overpass reports timeouts as a 200 with a remark and partial data.
    if (data.remark) throw new SourceError('OpenStreetMap ran out of time. Try a smaller distance.');
    return data.elements.map(toPlace).filter(Boolean);
  });
}

// How much of each currency one pound buys.
function getRates() {
  return cached('rates', 12 * 3600_000, async () =>
    (await getJson('Exchange rates', 'https://api.frankfurter.dev/v1/latest?base=GBP')).rates);
}

// Festivals, pop-ups and runs that end soon, as opposed to ordinary dated events.
function isLimited({ name, category, date, endDate }) {
  if (category === 'Festivals' || /pop-?up|limited[- ]time|one night only|last chance|farewell/i.test(name)) return true;
  return endDate > date && Date.parse(endDate) - Date.now() < 90 * 86_400_000;
}

function finishEvent(event) {
  return { ...event, limited: isLimited(event) };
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
    price: eventPrice(event, category, rates),
  });
}

const SKIDDLE_CATEGORIES = {
  FEST: 'Festivals', EXHIB: 'Exhibitions', LIVE: 'Music', CLUB: 'Clubs', THEATRE: 'Arts & Theatre', ARTS: 'Arts & Theatre',
  COMEDY: 'Comedy', KIDS: 'Family', BARPUB: 'Bars & pubs', SPORT: 'Sports',
};

export function toSkiddleEvent(event) {
  const { venue = {}, openingtimes = {} } = event;
  const category = SKIDDLE_CATEGORIES[event.EventCode] ?? 'Other';
  const lat = Number(venue.latitude);
  const lon = Number(venue.longitude);
  const located = Boolean(lat || lon);
  const amount = /^£?\s?(\d+(?:\.\d+)?)/.exec(event.entryprice ?? '')?.[1];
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
    price: amount == null ? typicalPrice(category) : { gbp: Number(amount), label: Number(amount) ? `£${amount}` : 'Free' },
  });
}

function getTicketmaster({ lat, lon, km, days, date }, apiKey) {
  return cached(`ticketmaster:${lat},${lon},${km},${date ?? days}`, 15 * 60_000, async () => {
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
    const items = found.map((event) => toEvent(event, rates));
    return { items, total: data.page?.totalElements ?? items.length };
  });
}

function getSkiddle({ lat, lon, km, days, date }, apiKey) {
  return cached(`skiddle:${lat},${lon},${km},${date ?? days}`, 15 * 60_000, async () => {
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const search = (extra) => getJson('Skiddle', `https://www.skiddle.com/api/v1/events/search/?${new URLSearchParams({
      api_key: apiKey,
      latitude: lat,
      longitude: lon,
      radius: Math.ceil(km / 1.609), // miles
      minDate: date ?? day(Date.now()),
      maxDate: date ?? day(Date.now() + days * 86_400_000),
      limit: 100,
      ...extra,
    })}`);
    // Ask for festivals and exhibitions by name so busy areas cannot crowd them out.
    const [all, ...limited] = await Promise.all([{}, { eventcode: 'FEST' }, { eventcode: 'EXHIB' }].map(search));
    const found = new Map([...limited, all].flatMap(({ results }) => results ?? []).map((event) => [event.id, event]));
    return { items: [...found.values()].map(toSkiddleEvent), total: Math.max(Number(all.totalcount) || 0, found.size) };
  });
}

// The same show is often sold in several places.
export function mergeEvents(lists) {
  const seen = new Map();
  for (const event of lists.flat()) {
    const key = [event.name, event.venue, event.date].join('|').toLowerCase().replace(/[^a-z0-9|]/g, '');
    if (!seen.has(key)) seen.set(key, event);
  }
  return [...seen.values()].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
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
  const unloaded = loaded.reduce((sum, source) => sum + source.total - source.items.length, 0);
  return { items, total: items.length + unloaded, warning: failed?.message ?? '' };
}
