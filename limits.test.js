import test from 'node:test';
import assert from 'node:assert/strict';
import { BusyError, createCache, createQueue, createRateLimit } from './limits.js';

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

test('the queue limits parallel work, refuses overflow and survives failures', async () => {
  const queue = createQueue({ atOnce: 2, maxWaiting: 3 });
  let running = 0;
  let peak = 0;
  const work = async () => {
    peak = Math.max(peak, ++running);
    await pause(10);
    running -= 1;
    return 'ok';
  };
  const failing = queue(async () => { throw new Error('boom'); });
  const jobs = [queue(work), queue(work), queue(work), queue(work)];
  await assert.rejects(queue(work), BusyError);
  await assert.rejects(failing, /boom/);
  assert.deepEqual(await Promise.all(jobs), ['ok', 'ok', 'ok', 'ok']);
  assert.equal(peak, 2);
});

test('the queue spaces out starts', async () => {
  const queue = createQueue({ atOnce: 1, gapMs: 60, maxWaiting: 5 });
  const starts = [];
  await Promise.all([1, 2, 3].map(() => queue(async () => starts.push(Date.now()))));
  assert.ok(starts[1] - starts[0] >= 58 && starts[2] - starts[1] >= 58);
});

test('the cache shares results, forgets failures and stays small', async () => {
  const cached = createCache({ max: 2, ttlMs: 1000 });
  let loads = 0;
  const load = async () => ++loads;
  await Promise.all([cached('a', load), cached('a', load)]);
  assert.equal(loads, 1);
  await assert.rejects(cached('bad', async () => { throw new Error('no'); }));
  assert.equal(await cached('bad', load), 2);
  await cached('c', load);
  assert.equal(await cached('a', load), 4);
});

test('one busy visitor does not block another', () => {
  const allow = createRateLimit({ max: 2, windowMs: 1000 });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true]);
});
