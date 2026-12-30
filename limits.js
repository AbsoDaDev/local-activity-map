// Limits that protect this server and the free services it relies on.
export class BusyError extends Error {}

// Runs at most `atOnce` tasks, starting at least `gapMs` apart. Refuses work once `maxWaiting` are queued.
export function createQueue({ atOnce, gapMs = 0, maxWaiting }) {
  const waiting = [];
  let running = 0;
  let nextStart = 0;
  let timer = null;

  function pump() {
    if (timer || running >= atOnce || !waiting.length) return;
    const wait = nextStart - Date.now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null;
        pump();
      }, wait);
      return;
    }
    const { task, resolve, reject } = waiting.shift();
    running += 1;
    nextStart = Date.now() + gapMs;
    Promise.resolve().then(task).then(resolve, reject).finally(() => {
      running -= 1;
      pump();
    });
    pump();
  }

  return (task) => new Promise((resolve, reject) => {
    if (waiting.length >= maxWaiting) return reject(new BusyError('Lots of people are searching right now. Try again in a minute.'));
    waiting.push({ task, resolve, reject });
    pump();
  });
}

// Remembers results for a while, dropping the oldest once `max` are stored.
export function createCache({ max, ttlMs }) {
  const entries = new Map();
  return (key, load) => {
    const hit = entries.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const value = load();
    entries.delete(key);
    entries.set(key, { value, expires: Date.now() + ttlMs });
    if (entries.size > max) entries.delete(entries.keys().next().value);
    value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key); });
    return value;
  };
}

// Returns a check that is false once a visitor passes `max` requests in the current window.
export function createRateLimit({ max, windowMs }) {
  let counts = new Map();
  let resetAt = 0;
  return (visitor) => {
    if (Date.now() >= resetAt) {
      counts = new Map();
      resetAt = Date.now() + windowMs;
    }
    const count = (counts.get(visitor) ?? 0) + 1;
    counts.set(visitor, count);
    return count <= max;
  };
}
