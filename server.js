import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { BusyError, createRateLimit } from './limits.js';
import { PICTURE_HOSTS, SourceError, findLocation, getEvents, getPlaces } from './sources.js';

// Private to this computer unless a host sets HOST.
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
const compress = promisify(gzip);
const allowVisitor = createRateLimit({ max: 60, windowMs: 60_000 });
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // Map tiles require the site address, but nobody needs the search text.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com",
    "style-src 'self' https://unpkg.com https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    `img-src 'self' data: https://tile.openstreetmap.org https://unpkg.com https://thumb.wikimedia.org https://upload.wikimedia.org ${PICTURE_HOSTS.map((host) => `https://${host}`).join(' ')}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};
const KEYS = { ticketmaster: process.env.TICKETMASTER_API_KEY, skiddle: process.env.SKIDDLE_API_KEY };
const FILES = {
  '/': ['index.html', 'text/html'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/app.js': ['app.js', 'text/javascript'],
  '/home.js': ['home.js', 'text/javascript'],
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
    return await getEvents({ ...area, days, date }, KEYS) ?? { needsKey: true, items: [] };
  },
};

// Behind a host's proxy every connection looks the same, so use the address it reports.
// It can be faked, which is why the queues in sources.js also cap total outside requests.
function visitorOf(req) {
  return req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
}

const server = createServer(async (req, res) => {
  const send = async (status, type, body) => {
    const headers = { ...HEADERS, 'Content-Type': `${type}; charset=utf-8`, Vary: 'Accept-Encoding' };
    const zipped = body.length > 1000 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const content = zipped ? await compress(body) : body;
    if (zipped) headers['Content-Encoding'] = 'gzip';
    res.writeHead(status, headers);
    res.end(content);
  };
  const json = (status, body) => send(status, 'application/json', JSON.stringify(body));
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return json(405, { error: 'Method not allowed.' });
    if (Object.hasOwn(API, pathname)) {
      if (!allowVisitor(visitorOf(req))) return await json(429, { error: 'Too many searches. Wait a minute and try again.' });
      return await json(200, await API[pathname](searchParams));
    }
    if (Object.hasOwn(FILES, pathname)) {
      const [file, type] = FILES[pathname];
      return await send(200, type, await readFile(new URL(`public/${file}`, import.meta.url)));
    }
    json(404, { error: 'Not found.' });
  } catch (error) {
    if (error instanceof BadRequest) return json(400, { error: error.message });
    if (error instanceof BusyError) return json(503, { error: error.message });
    if (error instanceof SourceError) return json(502, { error: error.message });
    console.error(error);
    json(500, { error: 'Something went wrong.' });
  }
});
server.listen(PORT, HOST, () => console.log(`Open http://localhost:${PORT}`));
// Hosts send this before each new version; finish current requests first.
process.once('SIGTERM', () => server.close(() => process.exit(0)));
