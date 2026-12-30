// Refreshes the saved London places. A one-off download, which the main OpenStreetMap server allows.
import { mkdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { removeDeadLinks } from './check-links.js';
import { addPhotos } from './photos.js';
import { downloadAreas, downloadPlaces } from './sources.js';

const area = { lat: 51.507, lon: -0.128, km: 25 };
const url = 'https://overpass-api.de/api/interpreter';
const found = await downloadPlaces(url, area, 120);
const areas = await downloadAreas(url, area);
if (found.length < 10_000 || areas.length < 1_000) {
  throw new Error(`Only ${found.length} places and ${areas.length} areas came back, so the old file was kept.`);
}
console.log('Finding photos and checking website links. This takes a few minutes.');
const { items, dead } = await removeDeadLinks(await addPhotos(found));
await mkdir('data', { recursive: true });
await writeFile('data/london.json.gz', gzipSync(JSON.stringify({ updated: new Date().toISOString().slice(0, 10), area, areas, items }), { level: 9 }));
console.log(`Saved ${items.length} places and ${areas.length} areas, and removed ${dead.size} dead website links.`);
