// Finds free photos of well-known places on Wikimedia, with the credit their licences ask for.
const HEADERS = { 'User-Agent': 'local-activity-map/0.1' };
const FREE = /^(CC0|CC BY|Public domain|PD|No restrictions|OGL|FAL|Attribution)/i;

const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

// One request at a time, waiting as long as the service asks when it is busy.
async function ask(url, params, get) {
  const body = new URLSearchParams({ format: 'json', ...params });
  for (let tries = 1; ; tries++) {
    const response = await get(url, { method: 'POST', body, headers: HEADERS, signal: AbortSignal.timeout(60_000) });
    if (response.ok) return response.json();
    if (response.status !== 429 || tries === 5) throw new Error(`${new URL(url).host} returned an error (${response.status}).`);
    await wait(Math.min(Number(response.headers.get('retry-after')) || 10, 60));
  }
}

function* batches(list, size = 50) { // the most either service takes at once
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

const plain = (html = '') => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&(quot|#0?39|nbsp|lt|gt);/g, ' ').replace(/\s+/g, ' ').trim();

export function toPhoto(info) {
  const { Artist, LicenseShortName } = info.extmetadata ?? {};
  const licence = plain(LicenseShortName?.value);
  if (!info.thumburl || !FREE.test(licence)) return null;
  const artist = plain(Artist?.value).slice(0, 60) || 'unknown';
  return { url: info.thumburl.split('?')[0], credit: `${artist}, ${licence}`, page: info.descriptionurl };
}

// Swaps each item's Wikidata id for a photo, where there is one.
export async function addPhotos(items, get = fetch) {
  const ids = [...new Set(items.map((item) => item.wikidata).filter(Boolean))];
  const query = `SELECT ?place ?photo { VALUES ?place { ${ids.map((id) => `wd:${id}`).join(' ')} } ?place wdt:P18 ?photo }`;
  const { results } = await ask('https://query.wikidata.org/sparql', { query }, get);
  const last = (address) => decodeURIComponent(address.split('/').pop());
  const fileOf = new Map(results.bindings.map(({ place, photo }) => [last(place.value), `File:${last(photo.value)}`]));
  const photoOf = new Map();
  for (const titles of batches([...new Set(fileOf.values())])) {
    const { query: found } = await ask('https://commons.wikimedia.org/w/api.php', {
      action: 'query', prop: 'imageinfo', iiprop: 'url|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName', iiurlwidth: '500', titles: titles.join('|'),
    }, get);
    for (const { title, imageinfo } of Object.values(found.pages)) {
      if (imageinfo) photoOf.set(title, toPhoto(imageinfo[0]));
    }
  }
  return items.map(({ wikidata, ...item }) => {
    const photo = photoOf.get(fileOf.get(wikidata)?.replaceAll('_', ' '));
    return photo ? { ...item, photo } : item;
  });
}
