// Refreshes the saved London places. A one-off download, which the main OpenStreetMap server allows.
import { mkdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { downloadPlaces } from './sources.js';

const area = { lat: 51.507, lon: -0.128, km: 25 };
const items = await downloadPlaces('https://overpass-api.de/api/interpreter', area, 120);
if (items.length < 10_000) throw new Error(`Only ${items.length} places came back, so the old file was kept.`);
await mkdir('data', { recursive: true });
await writeFile('data/london.json.gz', gzipSync(JSON.stringify({ updated: new Date().toISOString().slice(0, 10), area, items }), { level: 9 }));
console.log(`Saved ${items.length} places.`);
