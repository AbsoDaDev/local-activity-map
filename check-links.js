// Finds website links that are clearly dead. Sites that block scripts, time out or have errors are kept,
// because they may still open for people.
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; link-check)', Accept: 'text/html' };

// This computer's own lookup can be wrong, so a public one has to agree that a site has no address.
async function hasNoAddress(host, get) {
  const response = await get(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, {
    headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return false;
  const { Status, Answer = [] } = await response.json();
  return Status === 3 || (Status === 0 && !Answer.some((record) => record.type === 1)); // 3 = no such domain
}

async function isDead(url, get) {
  try {
    const response = await get(url, { headers: HEADERS, signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return response.status === 404 || response.status === 410;
  } catch (error) {
    const { code, hostname } = error.cause ?? {};
    return code === 'ENOTFOUND' && hasNoAddress(hostname, get).catch(() => false);
  }
}

// Checks many sites at once, but only one page at a time on each site.
async function findDead(urls, atOnce, get) {
  const sites = [...Map.groupBy(urls, (url) => new URL(url).host).values()];
  const dead = [];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (sites.length) {
      for (const url of sites.pop()) if (await isDead(url, get)) dead.push(url);
    }
  }));
  return dead;
}

export async function removeDeadLinks(items, get = fetch) {
  const urls = [...new Set(items.map((item) => item.url).filter(Boolean))];
  const suspects = await findDead(urls, 50, get);
  const dead = new Set(await findDead(suspects, 10, get)); // a second, gentler try rules out blips
  if (dead.size > urls.length / 3) {
    throw new Error(`${dead.size} of ${urls.length} links looked dead, so the check itself probably failed. Nothing was removed.`);
  }
  return { items: items.map((item) => (dead.has(item.url) ? { ...item, url: null } : item)), dead, checked: urls.length };
}
