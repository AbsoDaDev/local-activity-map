import test from 'node:test';
import assert from 'node:assert/strict';
import { addPhotos } from './photos.js';

test('places get a credited photo only when its licence is free', async () => {
  const row = (id, file) => ({ place: { value: `http://www.wikidata.org/entity/${id}` }, photo: { value: `http://commons.wikimedia.org/wiki/Special:FilePath/${file}` } });
  const info = (licence) => [{
    thumburl: 'https://thumb.wikimedia.org/a.jpg?utm=1', descriptionurl: 'https://commons.wikimedia.org/wiki/File:A.jpg',
    extmetadata: { Artist: { value: '<a href="x">Ann &amp; Bo</a>' }, LicenseShortName: { value: licence } },
  }];
  const get = async (url) => Response.json(new URL(url).host === 'query.wikidata.org'
    ? { results: { bindings: [row('Q1', 'A%20b.jpg'), row('Q2', 'B.jpg')] } }
    : { query: { pages: { 1: { title: 'File:A b.jpg', imageinfo: info('CC BY-SA 4.0') }, 2: { title: 'File:B.jpg', imageinfo: info('Fair use') } } } });
  const items = await addPhotos([{ id: 1, wikidata: 'Q1' }, { id: 2, wikidata: 'Q2' }, { id: 3, wikidata: 'Q3' }, { id: 4 }], get);
  assert.deepEqual(items, [
    { id: 1, photo: { url: 'https://thumb.wikimedia.org/a.jpg', credit: 'Ann & Bo, CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:A.jpg' } },
    { id: 2 }, { id: 3 }, { id: 4 },
  ]);
});
