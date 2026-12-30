import test from 'node:test';
import assert from 'node:assert/strict';
import { removeDeadLinks } from './check-links.js';

const status = (code) => async () => new Response(null, { status: code });
const fail = (code, hostname) => async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code, hostname } }); };
const LOOKUPS = { 'nowhere.test': { Status: 3 }, 'blip.test': { Status: 3 }, 'here.test': { Status: 0, Answer: [{ type: 1 }] }, 'unsure.test': { Status: 2 } };
let blips = 0;
const SITES = {
  'https://ok.test/': status(200),
  'https://blocked.test/': status(403),
  'https://broken.test/': status(500),
  'https://slow.test/': fail('ETIMEDOUT'),
  'https://missing.test/page': status(404),
  'https://nowhere.test/': fail('ENOTFOUND', 'nowhere.test'),
  'https://here.test/': fail('ENOTFOUND', 'here.test'),
  'https://unsure.test/': fail('ENOTFOUND', 'unsure.test'),
  'https://blip.test/': () => (blips++ ? status(200)() : fail('ENOTFOUND', 'blip.test')()),
};
const get = async (url) => {
  const { host, searchParams } = new URL(url);
  return host === 'cloudflare-dns.com' ? Response.json(LOOKUPS[searchParams.get('name')]) : SITES[url]();
};

test('only links that are clearly dead twice are removed, and every place is kept', async () => {
  const items = [...Object.keys(SITES), null].map((url, id) => ({ id, url }));
  const result = await removeDeadLinks(items, get);
  assert.deepEqual([...result.dead].sort(), ['https://missing.test/page', 'https://nowhere.test/']);
  assert.equal(result.items.length, items.length);
  assert.deepEqual(result.items.filter((item) => !item.url).map((item) => item.id), [4, 5, 9]);
});

test('nothing is removed when most links fail, which points to a broken check', async () => {
  await assert.rejects(removeDeadLinks([{ url: 'https://a.test/' }, { url: 'https://b.test/' }], status(404)), /Nothing was removed/);
});
