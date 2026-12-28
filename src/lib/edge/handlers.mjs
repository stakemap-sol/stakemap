// What answers under /validators/ and /stakers/ (Cloudflare Pages Functions).
// The files of the data API are small and cached at the edge, a finished page
// is cached for ten minutes. A page that cannot be made says so with a 503,
// and nobody keeps that answer.

import { DATA, HELD, HOME, allPages, pageOfSlug, readStakerList, withStake } from './kit.mjs';
export { usePages } from './kit.mjs';
import { homeFacts, programsList, stakerPage, stakersList, validatorPage, validatorsList } from './pages.mjs';
import { intoShell } from './shell.mjs';
import { YEAR, networkYear, pathOf, poolYear, readYear, validatorYear } from './year.mjs';

const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const FRESH = 600; // seconds a finished page may be served from the cache

class NotFound extends Error {}

async function data(path, base = DATA) {
  const r = await fetch(`${base}/${path}`, { headers: { 'User-Agent': 'stakemap.info pages' }, cf: { cacheTtl: 300, cacheEverything: true } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}
const must = (x, what) => { if (!x) throw new Error(`${what} is missing`); return x; };

const send = (body, type, extra = {}) => new Response(body, { headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': `public, max-age=300, s-maxage=${FRESH}`, 'X-Content-Type-Options': 'nosniff', ...extra } });
const moved = (to) => new Response(null, { status: 301, headers: { Location: to, 'Cache-Control': 'public, max-age=3600' } });

/** The frame of the page, and the safety headers of the site that come with it (public/_headers). */
async function shellOf(ctx, url) {
  const r = await ctx.env.ASSETS.fetch(new Request(new URL('/shell/', url.origin)));
  if (!r.ok) throw new Error(`shell: ${r.status}`);
  const headers = {};
  for (const name of ['Strict-Transport-Security', 'Content-Security-Policy', 'Permissions-Policy', 'Referrer-Policy', 'X-Frame-Options']) {
    if (r.headers.get(name)) headers[name] = r.headers.get(name);
  }
  return { html: await r.text(), headers };
}
async function notFound(ctx, url) {
  const r = await ctx.env.ASSETS.fetch(new Request(new URL('/404', url.origin)));
  return new Response(r.body, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' } });
}

/** `make` returns a Response; the cache, the errors and the preview rule are the same for all. */
async function answer(ctx, make) {
  const url = new URL(ctx.request.url);
  if (!['GET', 'HEAD'].includes(ctx.request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  const cache = globalThis.caches?.default;
  const key = new Request(`${url.origin}${url.pathname}`); // the query (?epoch=, utm_...) makes no other page
  const kept = cache && (await cache.match(key));
  if (kept) return kept;
  let r;
  try {
    r = await make(url);
  } catch (error) {
    if (error instanceof NotFound) return notFound(ctx, url);
    console.error('page', url.pathname, error?.message);
    return new Response('The data of this page is not available right now. Please try again in a few minutes.', { status: 503, headers: { 'Retry-After': '120', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (url.hostname.endsWith('.pages.dev')) r.headers.set('X-Robots-Tag', 'noindex');
  if (cache && r.status === 200) ctx.waitUntil(cache.put(key, r.clone()));
  return r;
}

/** One page in the form the address asks for: .json, .md or HTML. */
async function give(ctx, url, page, form) {
  if (form === 'json') return send(`${JSON.stringify(page.json, null, 1)}\n`, 'application/json', { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex' });
  if (form === 'md') return send(page.md, 'text/markdown', { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex' });
  const shell = await shellOf(ctx, url);
  return send(intoShell(shell.html, page), 'text/html', shell.headers);
}

const split = (pathname, root) => {
  const rest = decodeURIComponent(pathname.slice(root.length));
  const form = rest.match(/\.(json|md)$/)?.[1] || 'html';
  return { rest, form, id: rest.replace(/\.(json|md)$/, '').replace(/\/$/, ''), slash: rest.endsWith('/') };
};

export const validators = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/validators') return moved(`/validators/${url.search}`);
  const { form, id, slash } = split(url.pathname, '/validators/');
  if (!id) {
    const [index, list] = await Promise.all([data('validators/index.json'), data('stakers/index.json')]);
    return give(ctx, url, validatorsList({ index: must(index, 'index'), list: readStakerList(must(list, 'list')) }), 'html');
  }
  if (!KEY.test(id)) throw new NotFound();
  // (what the programs say is an extra: a page never waits or fails for it)
  const [shard, list, programs, ownYear] = await Promise.all([data(`validators/${id}.json`), data('stakers/index.json'), data(`programs/by-validator/${id}.json`).catch(() => null), data(`year/${YEAR}/${id}.json`).catch(() => null)]);
  if (!shard) {
    // Not a vote account: perhaps the identity of a validator.
    const index = must(await data('validators/index.json'), 'index');
    const v = index.validators.find((x) => x.identity === id) || index.validators.find((x) => x.former_identities?.includes(id));
    if (!v) throw new NotFound();
    return moved(`/validators/${v.vote}${form === 'html' ? '/' : `.${form}`}`);
  }
  if (form === 'html' && !slash) return moved(`/validators/${id}/${url.search}`);
  return give(ctx, url, withYear(validatorPage({ shard, list: readStakerList(must(list, 'list')), duplicate: shard.same_name === true, programs }), ownYear), form);
});

export const stakers = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/stakers') return moved(`/stakers/${url.search}`);
  const { form, id, slash } = split(url.pathname, '/stakers/');
  const list = readStakerList(must(await data('stakers/index.json'), 'list'));
  if (!id) return give(ctx, url, stakersList({ list }), 'html');
  const page = pageOfSlug(id);
  if (!page) {
    // The group of the registry works too: /stakers/JITO_POOL/
    const same = allPages().find((p) => p.group === id.toUpperCase());
    if (same) return moved(`/stakers/${same.slug}${form === 'html' ? '/' : `.${form}`}`);
    throw new NotFound();
  }
  if (form === 'html' && !slash) return moved(`/stakers/${id}/${url.search}`);
  const parts = (await Promise.all((page.groups || [page.group]).map((g) => data(`stakers/${g}.json`)))).filter(Boolean);
  if (!parts.length) throw new NotFound();
  return give(ctx, url, stakerPage({ page, parts, list }), form);
});

/** /delegation-programs/, and the same as .json and .md */
export const delegationPrograms = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/delegation-programs') return moved(`/delegation-programs/${url.search}`);
  const form = url.pathname.match(/^\/delegation-programs(?:\/|\.(json|md))$/);
  if (!form) throw new NotFound();
  const [list, offers] = await Promise.all([data('stakers/index.json'), data('programs/offers.json').catch(() => null)]);
  return give(ctx, url, programsList({ list: readStakerList(must(list, 'list')), offers }), form[1] || 'html');
});

const xml = (urls) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${HOME}${u.path}</loc><lastmod>${u.date}</lastmod></url>`).join('\n')}\n</urlset>\n`;
export const sitemapValidators = (ctx) => answer(ctx, async () => {
  const [index, list] = await Promise.all([data('validators/index.json'), data('stakers/index.json')]);
  const date = must(list, 'list').ts;
  return send(xml([{ path: '/validators/', date }, ...withStake(must(index, 'index')).map((v) => ({ path: `/validators/${v.vote}/`, date })), ...(await yearPaths())]), 'application/xml');
});
export const sitemapStakers = (ctx) => answer(ctx, async () => {
  const list = readStakerList(must(await data('stakers/index.json'), 'list'));
  const alive = (p) => (p.groups || [p.group]).some((g) => (list.byGroup.get(g)?.active || 0) >= HELD);
  return send(xml([{ path: '/stakers/', date: list.ts }, { path: '/delegation-programs/', date: list.ts }, ...allPages().filter(alive).map((p) => ({ path: `/stakers/${p.slug}/`, date: list.ts }))]), 'application/xml');
});

/**
 * The home page is the app, and the app is drawn by a script. This puts the
 * same facts into the HTML as text and links. Whatever happens here, the app
 * goes out as it is.
 */
export async function home(ctx) {
  const asset = await ctx.env.ASSETS.fetch(ctx.request);
  try {
    if (asset.status !== 200 || !(asset.headers.get('content-type') || '').includes('text/html')) return asset;
    const copy = asset.clone();
    const list = readStakerList(must(await data('stakers/index.json'), 'list'));
    const html = (await copy.text()).replace(/<\/main>/, () => `${homeFacts({ list })}</main>`);
    const headers = new Headers(asset.headers);
    headers.delete('content-length');
    headers.delete('etag');
    return new Response(html, { status: 200, headers });
  } catch (error) {
    console.error('home', error?.message);
    return asset;
  }
}

// ---- the year: /2026/, /2026/<name or vote account>/, /2026/pools/<name>/ -------

/** A line on the page of a validator that leads to its year. */
function withYear(page, x) {
  if (!x || !x.active_now || !(x.earned >= 1)) return page;
  const words = `${YEAR}: its stakers earned ${Math.round(x.earned).toLocaleString('en-US')} SOL`;
  return { ...page, body: page.body.replace('</header>', () => `</header><p class="yr-line"><a href="/${YEAR}/${x.vote}/">${words}</a></p>`), md: `${page.md}\nIts year ${words}. ${HOME}/${YEAR}/${x.vote}/\n` };
}

export const year = (ctx) => answer(ctx, async (url) => {
  const root = `/${YEAR}`;
  if (url.pathname === root) return moved(`${root}/${url.search}`);
  const top = url.pathname.match(/^\/\d{4}\.(json|md)$/);
  const { form, id, slash } = top ? { form: top[1], id: '' } : split(url.pathname, `${root}/`);
  const [raw, shown, stakersRaw] = await Promise.all([data(`year/${YEAR}.json`), data(`cards/${YEAR}/index.json`), data('stakers/index.json')]);
  if (!raw || !shown) throw new NotFound();
  const n = readYear(raw);
  const list = readStakerList(must(stakersRaw, 'list'));
  const pageOf = (group) => allPages().find((p) => p.group === group) || null;
  if (!id) return give(ctx, url, networkYear({ n, shown, list, pageOf }), form);
  if (form === 'html' && !slash) return moved(`${root}/${id}/${url.search}`);
  // A name that is not there (any more): the list with the name in its field.
  const search = () => { if (form !== 'html') throw new NotFound(); return new Response(null, { status: 302, headers: { Location: `${root}/?q=${encodeURIComponent(id.slice(0, 80))}`, 'Cache-Control': 'no-store' } }); };
  if (id.startsWith('pools/')) {
    const key = id.slice(6); // (the app knows a pool by its group, the page has a name)
    const page = pageOfSlug(key.toLowerCase()) || pageOf(key);
    const x = page && n.pools.find((p) => p.group === page.group);
    if (!x || !(shown.pools || []).includes(x.group)) return search();
    if (form === 'html' && key !== page.slug) return moved(poolPath(page));
    const shard = await data(`stakers/${x.group}.json`).catch(() => null);
    return give(ctx, url, poolYear({ x, page, n, list, ends: new Map((shard?.history?.epochs || []).map((e, i) => [e, shard.history.ts?.[i]])) }), form);
  }
  const row = KEY.test(id) ? n.byVote.get(id) : n.bySlug.get(id.toLowerCase());
  if (!row || !shown.validators.includes(row.vote)) return search();
  if (form === 'html' && `${root}/${id}/` !== pathOf(row)) return moved(pathOf(row));
  const [x, shard] = await Promise.all([data(`year/${YEAR}/${row.vote}.json`), data(`validators/${row.vote}.json`).catch(() => null)]);
  return give(ctx, url, validatorYear({ x: must(x, 'the year of the validator'), n, list, ends: new Map((shard?.epochs || []).map((e) => [e.epoch, e.ts])) }), form);
});
/** For the sitemap: every page of the year that has a picture. */
async function yearPaths() {
  const [raw, shown] = await Promise.all([data(`year/${YEAR}.json`), data(`cards/${YEAR}/index.json`)]).catch(() => []);
  if (!raw || !shown) return [];
  const n = readYear(raw);
  const pools = (shown.pools || []).map((g) => allPages().find((p) => p.group === g)).filter(Boolean).map((p) => `/${YEAR}/pools/${p.slug}/`);
  return [`/${YEAR}/`, ...pools, ...shown.validators.map((v) => n.byVote.get(v)).filter(Boolean).map(pathOf)].map((path) => ({ path, date: n.to }));
}
