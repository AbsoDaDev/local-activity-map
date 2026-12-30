import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { SourceError, findLocation, getEvents, getPlaces } from './sources.js';

const PORT = 3000;
const KEYS = { ticketmaster: process.env.TICKETMASTER_API_KEY, skiddle: process.env.SKIDDLE_API_KEY };
const FILES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/plan.js': ['plan.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

class BadRequest extends Error {}

function readArea(params) {
  const number = (name, min, max) => {
    const raw = params.get(name);
    const value = Number(raw);
    if (!raw || !(value >= min && value <= max)) throw new BadRequest(`Invalid ${name}.`);
    return value;
  };
  return {
    lat: Number(number('lat', -90, 90).toFixed(3)),
    lon: Number(number('lon', -180, 180).toFixed(3)),
    km: Math.round(number('km', 1, 10)),
  };
}

const API = {
  '/api/location': async (params) => {
    const query = params.get('q')?.trim();
    if (!query || query.length > 200) throw new BadRequest('Enter a place to search.');
    return { location: await findLocation(query) };
  },
  '/api/places': async (params) => ({ items: await getPlaces(readArea(params)) }),
  '/api/events': async (params) => {
    const date = params.get('date') ?? undefined;
    const days = Number(params.get('days'));
    if (date ? !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) : ![1, 7, 30].includes(days)) {
      throw new BadRequest('Invalid dates.');
    }
    const area = readArea(params);
    return await getEvents({ ...area, days, date }, KEYS) ?? { needsKey: true, items: [], total: 0 };
  },
};

createServer(async (req, res) => {
  const send = (status, type, body) => {
    res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };
  const json = (status, body) => send(status, 'application/json', JSON.stringify(body));
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return json(405, { error: 'Method not allowed.' });
    if (Object.hasOwn(API, pathname)) return json(200, await API[pathname](searchParams));
    if (Object.hasOwn(FILES, pathname)) {
      const [file, type] = FILES[pathname];
      return send(200, type, await readFile(new URL(`public/${file}`, import.meta.url)));
    }
    json(404, { error: 'Not found.' });
  } catch (error) {
    if (error instanceof BadRequest) return json(400, { error: error.message });
    if (error instanceof SourceError) return json(502, { error: error.message });
    console.error(error);
    json(500, { error: 'Something went wrong.' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
