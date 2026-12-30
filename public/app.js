/* global L */
import { WANTS, buildPlan, metresBetween, planCost, swapStop } from './plan.js';

const $ = (id) => document.getElementById(id);
const PAGE = 60;
const LIMITED = 'Limited time';
const COLOURS = {
  [LIMITED]: '#ffd23f',
  Food: '#b3331d',
  Clubs: '#c4104f', 'Bars & pubs': '#d97a00', 'Live venues': '#7132c8', 'Stage & screen': '#1c57d1',
  'Museums & art': '#008577', Attractions: '#c23ba5', 'Sport & games': '#3c7d15', Markets: '#7a4a24',
  Music: '#7132c8', Sports: '#3c7d15', 'Arts & Theatre': '#1c57d1', Film: '#d97a00',
  Festivals: '#c23ba5', Exhibitions: '#008577', Comedy: '#b3331d', Family: '#7a4a24',
  'Food & clothing banks': '#b3331d', Charities: '#c4104f', 'Charity shops': '#7132c8', 'Community centres': '#1c57d1',
  'Community gardens': '#3c7d15', 'Animal shelters': '#7a4a24', Other: '#5a5560',
};

const empty = () => ({ items: [], unloaded: 0, loading: false, error: '', needsKey: false });
const state = {
  area: null, // { name, lat, lon, address? }
  view: 'places',
  events: empty(),
  places: empty(),
  volunteer: empty(), // loaded together with places
  picked: new Set(), // categories to show; empty means all
  shown: PAGE,
  open: null, // { at, by: Map of item id to true, false or null } while showing only open places
  plan: null, // { stops, missing, context, rejected, note } once built
};
const requests = {};

const map = L.map('map', { preferCanvas: true }).setView([51.507, -0.128], 13);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://postcodes.io/docs/licences">postcode data</a> &copy; Crown, Royal Mail and ONS',
}).addTo(map);
const boundary = L.circle([0, 0], { radius: 0, color: '#1d1117', weight: 2, fill: false, interactive: false }).addTo(map);
const markers = L.layerGroup().addTo(map);
let markerById = new Map();

function el(tag, text = '', props = {}) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(text);
  return node;
}

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

async function api(path, params, signal) {
  const res = await fetch(`/api/${path}?${new URLSearchParams(params)}`, { signal });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

// A newer request of the same kind cancels the older one.
function begin(kind) {
  requests[kind]?.abort();
  requests[kind] = new AbortController();
  return requests[kind].signal;
}

function addScript(src, integrity) {
  return new Promise((resolve, reject) => {
    document.head.append(el('script', '', { src, integrity, crossOrigin: 'anonymous', onload: resolve, onerror: () => reject(new Error('The opening-hours reader could not load. Try again.')) }));
  });
}

// Large, so it only loads when someone first makes a plan.
let hoursLibrary;
function loadHoursLibrary() {
  hoursLibrary ??= addScript('https://unpkg.com/suncalc@1.9.0/suncalc.js', 'sha256-W/5BJ8uRt0NilRNdSR4tir7MrLyMTUUPswdxGDseJNI=')
    .then(() => addScript('https://unpkg.com/opening_hours@3.16.0/build/opening_hours.js', 'sha256-n9gClZUj+2m+klK9Tw/uwK7Gs2RYPoyvv3VQuP6eGiQ='))
    .catch((error) => {
      hoursLibrary = null;
      throw error;
    });
  return hoursLibrary;
}

// Returns true or false for a whole visit, or null when the hours are missing or unclear.
function makeIsOpen(area) {
  const parsed = new Map();
  return ({ hours }, from, to) => {
    if (!hours) return null;
    if (!parsed.has(hours)) {
      try {
        parsed.set(hours, new window.opening_hours(hours, area.address ? area : null));
      } catch {
        parsed.set(hours, null);
      }
    }
    const rules = parsed.get(hours);
    try {
      if (!rules || rules.getUnknown(from)) return null;
      const change = rules.getNextChange(from);
      return rules.getState(from) && (!change || change >= to);
    } catch {
      return null;
    }
  };
}

// Works out which of the loaded places are open at the chosen time.
async function checkOpen() {
  const choice = $('open').value;
  $('openat').hidden = choice !== 'at';
  const at = choice === 'at' ? new Date($('openat').value) : new Date();
  const signal = begin('open');
  state.open = null;
  state.shown = PAGE;
  if (!choice || Number.isNaN(at.getTime()) || state.places.loading) return render();
  setStatus('Checking opening hours…');
  try {
    await loadHoursLibrary();
    if (signal.aborted) return;
    const isOpen = makeIsOpen(state.area);
    state.open = { at, by: new Map(state.places.items.map((item) => [item.id, isOpen(item, at, new Date(at.getTime() + 60_000))])) };
    render();
  } catch (error) {
    if (signal.aborted) return;
    $('open').value = '';
    render();
    setStatus(error.message, true);
  }
}

async function makePlan() {
  const budget = $('budget').valueAsNumber;
  const date = $('date').value;
  if (!state.area || state.places.loading || state.places.error) return render();
  if (!$('planner').reportValidity()) return;
  const signal = begin('plan');
  state.plan = null;
  render();
  try {
    const { area } = state;
    const [events] = await Promise.all([
      api('events', { lat: area.lat, lon: area.lon, km: $('distance').value, date }, signal)
        .catch((error) => ({ items: [], error: error.message })),
      loadHoursLibrary(),
    ]);
    if (signal.aborted) return;
    const context = {
      items: [...state.places.items, ...events.items.filter((item) => item.date === date && item.time)],
      date, budget, centre: area, picked: new Set(state.picked), kids: $('kids').checked, isOpen: makeIsOpen(area), random: Math.random,
    };
    const note = events.error ? 'Events could not be checked, so none are included.' : events.needsKey ? 'Live events are left out until an events key is added.' : '';
    state.plan = { ...buildPlan(context, { from: $('from').value, until: $('ends').checked ? $('until').value : '' }), context, rejected: new Set(), note };
  } catch (error) {
    if (signal.aborted) return;
    state.plan = { stops: [], missing: [], error: error.message };
  }
  render();
  const { stops } = state.plan;
  if (state.view === 'plan' && stops.length) {
    map.fitBounds(L.latLngBounds(stops.map(({ item }) => [item.lat, item.lon])), { padding: [50, 50], maxZoom: 16, animate: false });
  }
}

function swap(index) {
  const { plan } = state;
  plan.rejected.add(plan.stops[index].item.id);
  const stops = swapStop(plan.stops, index, plan.context, plan.rejected);
  if (stops) plan.stops = stops;
  render();
  if (!stops) setStatus(`Nothing else fits for ${plan.stops[index].slot.label.toLowerCase()}. Raise the budget or distance for more choice.`, true);
  document.querySelectorAll('#stops .swap')[index]?.focus();
}

function store(kind, data) {
  state[kind] = { ...empty(), ...data };
  if (kind !== 'places') return;
  const [volunteer, places] = [true, false].map((wanted) => state.places.items.filter((item) => item.volunteer === wanted));
  state.volunteer = { ...state.places, items: volunteer };
  state.places.items = places;
}

async function load(kind) {
  const { lat, lon } = state.area;
  const signal = begin(kind);
  store(kind, { loading: true });
  render();
  try {
    const params = { lat, lon, km: $('distance').value };
    if (kind === 'events') params.days = $('days').value;
    const data = await api(kind, params, signal);
    for (const item of data.items) {
      item.metres = item.lat == null ? null : map.distance([lat, lon], [item.lat, item.lon]);
    }
    if (kind === 'places') data.items.sort((a, b) => a.metres - b.metres);
    store(kind, data);
  } catch (error) {
    if (signal.aborted) return;
    store(kind, { error: error.message });
  }
  if (kind === 'places') await checkOpen();
  if (kind === 'places' && state.view === 'plan') return makePlan();
  render();
}

function showArea(area) {
  begin('location'); // a slower place lookup must not replace this choice
  begin('plan');
  state.plan = null;
  state.area = area;
  state.picked.clear();
  state.shown = PAGE;
  boundary.setLatLng([area.lat, area.lon]).setRadius($('distance').value * 1000);
  map.fitBounds(boundary.getBounds(), { animate: false });
  $('here').hidden = true;
  load('events');
  load('places');
}

async function search(query) {
  const signal = begin('location');
  setStatus(`Finding ${query}…`);
  try {
    const { location } = await api('location', { q: query }, signal);
    if (signal.aborted) return;
    if (!location) return setStatus(`No place found for “${query}”. Check the spelling or add a country.`, true);
    history.replaceState(null, '', `?${new URLSearchParams({ q: query })}`);
    showArea({ ...location, query });
  } catch (error) {
    if (!signal.aborted) setStatus(error.message, true);
  }
}

const localDate = (date) => date.toLocaleDateString('sv-SE'); // YYYY-MM-DD
const shortDay = (date) => new Date(`${date}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

function eventDate({ date, endDate, time, dates = [], limited }) {
  if (!date) return 'Date to be confirmed';
  const later = dates.filter((day) => day > date).length;
  if (later && !limited) return `${shortDay(date)}, ${time} and ${later} more ${later === 1 ? 'date' : 'dates'}`;
  if (endDate > date) return date <= localDate(new Date()) ? 'On now' : `Starts ${shortDay(date)}`;
  return time ? `${shortDay(date)}, ${time}` : shortDay(date);
}

function limitedLabel({ date, endDate, endUnknown, limited }) {
  if (!limited) return '';
  if (endUnknown || !(endDate > date)) return LIMITED;
  const days = Math.round((Date.parse(endDate) - Date.parse(localDate(new Date()))) / 86_400_000);
  const left = days < 1 ? 'last day' : days === 1 ? '1 day left' : `${days} days left`;
  return `Ends ${shortDay(endDate)}, ${left}`;
}

const distance = (m) => (m == null ? '' : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

function details(item) {
  if (item.date == null) return [item.category, item.address, item.hours && `Hours: ${item.hours}`];
  const changed = ['cancelled', 'postponed', 'rescheduled'].includes(item.status) ? item.status : '';
  return [eventDate(item), item.venue, changed && changed[0].toUpperCase() + changed.slice(1)];
}

const link = (text, href) => el('a', text, { href, target: '_blank', rel: 'noopener noreferrer' });

function links(item) {
  if (item.date != null) return item.url ? [link('Details and tickets', item.url)] : [];
  // Uses the place's own position, never what the visitor searched for.
  const search = encodeURIComponent([item.name, item.address].filter(Boolean).join(' '));
  const google = `https://www.google.com/maps/search/${search}/@${item.lat},${item.lon},17z`;
  if (item.volunteer) {
    return [item.url ? link('Apply here', item.url) : link('Find contact details on Google', google)];
  }
  const hours = link('Check hours on Google', google);
  return item.url ? [link('Website', item.url), hours] : [hours];
}

function popup(item) {
  const box = el('div');
  box.append(el('strong', item.name), ...[limitedLabel(item), item.price.label, ...details(item)].filter(Boolean).map((text) => el('span', text)), ...links(item));
  return box;
}

function focusItem(item) {
  const marker = markerById.get(item.id);
  if (!marker) return;
  map.setView(marker.getLatLng(), Math.max(map.getZoom(), 16));
  marker.openPopup();
}

function renderList(items) {
  $('list').replaceChildren(...items.slice(0, state.shown).map((item) => {
    const row = el('li');
    const name = el('button', item.name, { type: 'button', disabled: item.lat == null });
    name.onclick = () => focusItem(item);
    row.append(name, el('span', distance(item.metres), { className: 'aside' }));
    const text = el('p', [item.price.label, ...details(item)].filter(Boolean).join(' · '));
    for (const anchor of links(item)) text.append(' · ', anchor);
    if (item.limited) text.prepend(el('span', limitedLabel(item), { className: 'limited' }), ' ');
    row.append(text);
    return row;
  }));
  $('more').hidden = items.length <= state.shown;
}

const clock = (date) => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function travel(from, to) {
  const metres = metresBetween(from, to) * 1.3; // streets are longer than a straight line
  const minutes = Math.max(1, Math.round(metres / 80));
  return minutes <= 30 ? `About ${minutes} min walk` : `About ${(metres / 1000).toFixed(1)} km, take transport`;
}

function renderStops(stops) {
  $('stops').replaceChildren(...stops.map(({ slot, item, arrive, leave, hoursKnown }, index) => {
    const row = el('li');
    const name = el('button', item.name, { type: 'button' });
    name.onclick = () => focusItem(item);
    const again = el('button', 'Swap', { type: 'button', className: 'swap' });
    again.setAttribute('aria-label', `Swap ${item.name} for something else`);
    again.onclick = () => swap(index);
    const text = el('p', [item.category, item.venue ?? item.address].filter(Boolean).join(' · '));
    if (item.limited) text.prepend(el('span', limitedLabel(item), { className: 'limited' }), ' ');
    for (const anchor of links(item)) text.append(' · ', anchor);
    const warnings = [
      !hoursKnown && 'Opening hours not confirmed',
      ['Stage & screen', 'Live venues'].includes(item.category) && 'Check what’s on and book',
    ].filter(Boolean).join('. ');
    row.append(
      el('b', String(index + 1)),
      el('p', `${slot.label}, ${clock(arrive)} to ${clock(leave)}`, { className: 'when' }),
      name, el('span', item.price.label, { className: 'aside' }), text,
    );
    if (warnings) row.append(el('p', warnings));
    if (index) row.append(el('p', `${travel(stops[index - 1].item, item)} from stop ${index}`));
    row.append(again);
    return row;
  }));
}

function renderRoute(stops) {
  markers.clearLayers();
  markerById = new Map();
  markers.addLayer(L.polyline(stops.map(({ item }) => [item.lat, item.lon]), { color: '#1d1117', weight: 3, dashArray: '6 8', interactive: false }));
  stops.forEach(({ item }, index) => {
    const icon = L.divIcon({ className: '', html: `<div class="pin">${index + 1}</div>`, iconSize: [32, 32] });
    const marker = L.marker([item.lat, item.lon], { icon, title: item.name }).bindPopup(() => popup(item));
    markers.addLayer(marker);
    markerById.set(item.id, marker);
  });
}

function planStatus({ stops, missing, context, note }) {
  const left = missing.length ? ` Nothing open fits your budget and choices for: ${missing.join(', ').toLowerCase()}.` : '';
  if (!stops.length) return left.trim() || 'Nothing fits between those times. Pick a longer stretch, a later day or more things to do.';
  return `About £${Math.round(planCost(stops))} of your £${context.budget} each, not counting travel.${context.kids ? ' Check age limits before you book.' : ''}${left} ${note}`.trim();
}

function sorted(items) {
  const order = $('sort').value;
  if (!order && state.view === 'events') return items.toSorted((a, b) => b.limited - a.limited);
  const direction = { low: 1, high: -1 }[order];
  if (!direction || state.view === 'volunteer') return items;
  const unknown = (item) => item.price.gbp == null;
  return items.toSorted((a, b) => unknown(a) - unknown(b) || direction * (a.price.gbp - b.price.gbp));
}

function renderMarkers(items) {
  markers.clearLayers();
  markerById = new Map();
  for (const item of items) {
    if (item.lat == null) continue;
    const marker = L.circleMarker([item.lat, item.lon], {
      radius: 7, color: '#fff', weight: 1.5, fillColor: COLOURS[item.category] ?? COLOURS.Other, fillOpacity: 1,
    }).bindPopup(() => popup(item));
    markers.addLayer(marker);
    markerById.set(item.id, marker);
  }
}

// choices: [label, categories it covers, count]
function renderFilters(choices) {
  $('filters').replaceChildren(...choices.map(([label, categories, count]) => {
    const on = categories.every((category) => state.picked.has(category));
    const button = el('button', '', { type: 'button' });
    const dot = el('i');
    dot.style.background = COLOURS[categories[0]] ?? COLOURS.Other;
    button.append(dot, [label, count].filter(Boolean).join(' '));
    button.dataset.label = label;
    button.setAttribute('aria-pressed', on);
    button.onclick = () => {
      for (const category of categories) state.picked[on ? 'delete' : 'add'](category);
      state.shown = PAGE;
      if (state.view === 'plan') makePlan();
      else render();
      document.querySelector(`#filters [data-label="${CSS.escape(label)}"]`)?.focus();
    };
    return button;
  }));
}

function categoryChoices(items) {
  const counts = new Map();
  const add = (category) => counts.set(category, (counts.get(category) ?? 0) + 1);
  for (const { category, limited } of items) {
    add(category);
    if (limited) add(LIMITED);
  }
  const known = Object.keys(COLOURS);
  return [...counts].sort((a, b) => known.indexOf(a[0]) - known.indexOf(b[0])).map(([category, count]) => [category, [category], count]);
}

// Links to sites that list real, current volunteer roles.
function renderOpenings() {
  const { query, address } = state.area;
  const sites = [[query ? `Idealist: ${query}` : 'Idealist', `https://www.idealist.org/en/volunteer${query ? `?${new URLSearchParams({ q: query })}` : ''}`]];
  if (address?.country_code === 'gb') {
    sites.push(['Doit Life', 'https://doit.life/volunteer'], ['Reach (skilled roles)', 'https://reachvolunteering.org.uk/']);
  }
  document.querySelector('#openings p').replaceChildren(...sites.flatMap(([text, href]) => [el('a', text, { href, target: '_blank', rel: 'noopener noreferrer' }), ' ']));
}

const inPicked = (item) => !state.picked.size || state.picked.has(item.category) || (item.limited && state.picked.has(LIMITED));

function statusText({ items, unloaded, loading, needsKey, warning }, visible) {
  if (loading) return `Loading ${state.view === 'volunteer' ? 'local groups' : state.view}…`;
  if (state.view === 'volunteer') {
    return items.length
      ? `${visible.length.toLocaleString()} charities and community groups nearby. “Apply here” opens the group’s own website. Not every group needs people right now.`
      : 'No charities or community groups are mapped here. Try a larger distance.';
  }
  if (needsKey) return 'Events, including limited-time ones, are not connected yet. Add a Skiddle key (festivals, exhibitions, club nights), a Ticketmaster key (big shows) or both. The README explains how.';
  if (!items.length) return `No ${state.view} found here. Try a larger distance${state.view === 'events' ? ' or more days' : ''}.`;
  if (state.open && state.view === 'places') {
    const when = state.open.at.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const unknown = items.filter((item) => inPicked(item) && state.open.by.get(item.id) === null).length;
    return `${visible.length.toLocaleString()} places listed as open on ${when}. ${unknown.toLocaleString()} more have no clear hours, so they are hidden.`;
  }
  const count = `${visible.length.toLocaleString()} ${state.view}`;
  const more = unloaded ? `. ${unloaded.toLocaleString()} later listings are not shown, so pick fewer days or a smaller distance to see everything` : '';
  return `${count} near ${state.area.name}${more}${warning ? `. ${warning}` : ''}`;
}

function render() {
  const planning = state.view === 'plan';
  const current = planning ? state.places : state[state.view];
  for (const button of document.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', button.dataset.view === state.view);
    if (button.dataset.view === 'plan') continue;
    const data = state[button.dataset.view];
    button.querySelector('span').textContent = data.loading || data.needsKey || data.error ? '' : data.items.length.toLocaleString();
  }
  $('options').hidden = planning || state.view === 'volunteer';
  $('openings').hidden = state.view !== 'volunteer';
  renderOpenings();
  $('planner').hidden = !planning;
  $('wants').hidden = !planning;
  $('days').hidden = state.view !== 'events';
  $('open').hidden = state.view !== 'places';
  $('openat').hidden = state.view !== 'places' || $('open').value !== 'at';
  $('sort').options[0].text = state.view === 'events' ? 'Limited-time first' : 'Nearest first';
  $('sort').options[1].hidden = state.view !== 'events';
  renderFilters(planning ? Object.entries(WANTS).filter(([want]) => want !== 'Nightlife' || !$('kids').checked) : categoryChoices(current.items));
  if (planning) {
    const stops = state.plan?.stops ?? [];
    renderList([]);
    renderStops(stops);
    renderRoute(stops);
    const error = current.error || state.plan?.error;
    return setStatus(error || (state.plan ? planStatus(state.plan) : 'Planning your day…'), Boolean(error));
  }
  const visible = sorted(current.items.filter((item) => inPicked(item) && (!state.open || state.view !== 'places' || state.open.by.get(item.id))));
  renderStops([]);
  renderList(visible);
  renderMarkers(visible);
  setStatus(current.error || statusText(current, visible), Boolean(current.error));
}

$('search').onsubmit = (event) => {
  event.preventDefault();
  const query = $('query').value.trim();
  if (query) search(query);
};
$('distance').onchange = () => state.area && showArea(state.area);
$('days').onchange = () => state.area && load('events');
$('more').onclick = () => {
  state.shown += PAGE;
  render();
};
for (const button of document.querySelectorAll('[data-view]')) {
  button.onclick = () => {
    state.view = button.dataset.view;
    state.shown = PAGE;
    state.picked.clear();
    if ($('sort').value === 'soon') $('sort').value = '';
    if (!state.area) return;
    if (state.view === 'plan' && !state.plan) makePlan();
    else render();
  };
}
for (const id of ['open', 'openat']) $(id).onchange = () => state.area && checkOpen();
$('sort').onchange = () => {
  state.shown = PAGE;
  if (state.area) render();
};
$('planner').onsubmit = (event) => {
  event.preventDefault();
  makePlan();
};
for (const id of ['date', 'from', 'until', 'budget']) $(id).onchange = makePlan;
$('ends').onchange = () => {
  $('until').disabled = !$('ends').checked;
  makePlan();
};
$('kids').onchange = () => {
  for (const category of WANTS.Nightlife) state.picked.delete(category); // not offered with kids
  makePlan();
};
$('until').disabled = !$('ends').checked; // browsers can restore a tick after a reload
const tomorrow = new Date();
$('date').min = localDate(tomorrow);
tomorrow.setDate(tomorrow.getDate() + 1);
$('date').value = localDate(tomorrow);
$('openat').value = `${localDate(new Date())}T19:00`;
$('locate').onclick = () => {
  setStatus('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      $('query').value = '';
      showArea({ name: 'you', lat: coords.latitude, lon: coords.longitude });
    },
    () => setStatus('Your location is unavailable. Allow location access, or search for a place.', true),
  );
};
map.on('dragend', () => { $('here').hidden = false; });
$('here').onclick = () => {
  const { lat, lng } = map.getCenter().wrap();
  $('query').value = '';
  showArea({ name: 'this point on the map', lat, lon: lng });
};

$('query').value = new URLSearchParams(location.search).get('q') || 'London';
search($('query').value);
