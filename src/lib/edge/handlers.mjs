// What answers under /validators/ and /stakers/ (Cloudflare Pages Functions).
// The files of the data API are small and cached at the edge, a finished page
// is cached for ten minutes. A page that cannot be made says so with a 503,
// and nobody keeps that answer.

import { DATA, HELD, HOME, allPages, pageOfSlug, readStakerList, withStake } from './kit.mjs';
export { usePages } from './kit.mjs';
import { common, homeFacts, programsList, stakerPage, stakersList, validatorPage, validatorsList } from './pages.mjs';
import { epochPage, epochsList, newestStories } from './epochs.mjs';
import { badgeSvg, stakerBadge, validatorBadge } from './badge.mjs';
import { unlocksCalendar, unlocksPage } from './unlocks.mjs';
import { idleFacts, walletPage } from './wallet.mjs';
import { yieldsPage } from './yields.mjs';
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
/**
 * The picture of a link: the server draws one per epoch for every validator
 * with stake and for every staker, cards/index.json names them. Without that
 * list, or when a page is not in it, the picture of the site stays.
 */
const extra = (path) => data(path).catch(() => null); // what a page can do without
const cardList = () => extra('cards/index.json');
export function withCard(page, cards, kind, id) {
  if (cards?.[kind]?.includes(id)) page.card = { url: `${DATA}/cards/${kind}/${id}.jpg?e=${cards.epoch}`, alt: page.title };
  return page;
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

/** The last vote of a validator that has missed a whole epoch, from validators/silent.json. Nothing when that file is old: an hour of outage is no news, and our own node can be the one that is behind. */
export function silentOf(file, vote, now = Date.now()) {
  const row = file?.validators?.[vote];
  if (!row || !(now - Date.parse(file.ts) < 36e5) || (row[0] && row[0] >= file.epoch - 1)) return null;
  return { epoch: row[0] || 0, day: row[2] || null };
}
export const validators = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/validators') return moved(`/validators/${url.search}`);
  const { form, id, slash } = split(url.pathname, '/validators/');
  if (!id) {
    const [index, list] = await Promise.all([data('validators/index.json'), data('stakers/index.json')]);
    return give(ctx, url, validatorsList({ index: must(index, 'index'), list: readStakerList(must(list, 'list')) }), 'html');
  }
  if (!KEY.test(id)) throw new NotFound();
  // (what the programs say and what a staker earned are extras: a page never fails for them)
  const [shard, list, programs, earned, cards, ownYear] = await Promise.all([data(`validators/${id}.json`), data('stakers/index.json'), extra(`programs/by-validator/${id}.json`), extra(`yields/by-validator/${id}.json`), form === 'html' ? cardList() : null, extra(`year/${YEAR}/${id}.json`)]);
  if (!shard) {
    // Not a vote account: perhaps the identity of a validator.
    const index = must(await data('validators/index.json'), 'index');
    const v = index.validators.find((x) => x.identity === id) || index.validators.find((x) => x.former_identities?.includes(id));
    if (!v) throw new NotFound();
    return moved(`/validators/${v.vote}${form === 'html' ? '/' : `.${form}`}`);
  }
  if (form === 'html' && !slash) return moved(`/validators/${id}/${url.search}`);
  // (the calendar of lockups only where such stake lies)
  const unlocks = Object.keys(shard.current?.groups || {}).some((g) => g.startsWith('LOCKED_')) ? await extra('unlocks.json') : null;
  const silent = shard.current?.meta?.delinquent === true ? silentOf(await extra('validators/silent.json'), id) : null;
  return give(ctx, url, withYear(withCard(validatorPage({ shard, list: readStakerList(must(list, 'list')), duplicate: shard.same_name === true, programs, earned, unlocks, silent }), cards, 'validators', id), ownYear), form);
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
  const [cards, pools, ...files] = await Promise.all([form === 'html' ? cardList() : null, extra('yields/pools.json'), ...(page.groups || [page.group]).map((g) => data(`stakers/${g}.json`))]);
  const parts = files.filter(Boolean);
  if (!parts.length) throw new NotFound();
  return give(ctx, url, withCard(stakerPage({ page, parts, list, pools }), cards, 'stakers', page.slug), form);
});

/** /delegation-programs/, and the same as .json and .md */
export const delegationPrograms = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/delegation-programs') return moved(`/delegation-programs/${url.search}`);
  const form = url.pathname.match(/^\/delegation-programs(?:\/|\.(json|md))$/);
  if (!form) throw new NotFound();
  const [list, offers, reach] = await Promise.all([data('stakers/index.json'), extra('programs/offers.json'), extra('programs/reach.json')]);
  return give(ctx, url, programsList({ list: readStakerList(must(list, 'list')), offers, reach }), form[1] || 'html');
});

/** /yields/, and the same as .json and .md: what stakers earned, validators and pool tokens side by side. */
export const yields = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/yields') return moved(`/yields/${url.search}`);
  const form = url.pathname.match(/^\/yields(?:\/|\.(json|md))$/);
  if (!form) throw new NotFound();
  const [latest, pools, index, list] = await Promise.all([data('yields/latest.json'), extra('yields/pools.json'), data('validators/index.json'), data('stakers/index.json')]);
  if (!latest) throw new NotFound(); // (the page begins with its data)
  return give(ctx, url, yieldsPage({ latest, pools, index: must(index, 'index'), list: readStakerList(must(list, 'list')) }, common), form[1] || 'html');
});

/** /epochs/ and /epochs/<n>/, the page also as .json and .md: what changed in an epoch and why. */
export const epochs = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/epochs') return moved(`/epochs/${url.search}`);
  const twin = url.pathname.match(/^\/epochs\.(json|md)$/);
  const { form, id, slash } = twin ? { form: twin[1], id: '' } : split(url.pathname, '/epochs/');
  const index = await data('digest/index.json');
  if (!index?.epochs?.length) throw new NotFound(); // (the pages begin with their data)
  if (!id) return give(ctx, url, epochsList({ index, week: await extra('digest/week.json') }, common), form);
  if (!/^\d{3,5}$/.test(id) || !index.epochs.some((e) => e.epoch === Number(id))) throw new NotFound();
  if (form === 'html' && !slash) return moved(`/epochs/${id}/${url.search}`);
  const [story, list] = await Promise.all([data(`digest/${id}.json`), data('stakers/index.json')]);
  if (!story) throw new NotFound();
  return give(ctx, url, epochPage({ story, index, list: readStakerList(must(list, 'list')) }, common), form);
});

/** /wallet/, the same as .json and .md: where a wallet stakes. The address stays in the browser, an address in the path goes behind the # sign.
 *  The browser itself watches over it: this page runs our own files and the counter, and talks to nobody else. */
const WALLET_POLICY = `upgrade-insecure-requests; script-src 'self' 'unsafe-inline' https://plausible.io; connect-src 'self' ${new URL(DATA).origin} https://plausible.io; form-action 'self'`;
export const wallet = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/wallet') return moved(`/wallet/${url.search}`);
  const key = url.pathname.match(/^\/wallet\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/);
  if (key) return new Response(null, { status: 302, headers: { Location: `/wallet/#${key[1]}`, 'Cache-Control': 'no-store' } });
  const form = url.pathname.match(/^\/wallet(?:\/|\.(json|md))$/);
  if (!form) throw new NotFound();
  const [wallets, yields] = await Promise.all([data('wallets/index.json'), extra('yields/latest.json')]);
  if (!wallets?.now) throw new NotFound(); // (the page begins with its data)
  const page = await give(ctx, url, walletPage({ wallets, yields }, common), form[1] || 'html');
  if (!form[1]) page.headers.set('Content-Security-Policy', WALLET_POLICY);
  return page;
});

/** /unlocks/, the same as .json and .md, and as a calendar to subscribe to: when locked stake opens. */
export const unlocks = (ctx) => answer(ctx, async (url) => {
  if (url.pathname === '/unlocks') return moved(`/unlocks/${url.search}`);
  const form = url.pathname.match(/^\/unlocks(?:\/|\.(json|md|ics))$/);
  if (!form) throw new NotFound();
  const today = new Date().toISOString().slice(0, 10);
  const file = await data('unlocks.json');
  if (!file?.days) throw new NotFound();
  if (form[1] === 'ics') return send(unlocksCalendar(file, today), 'text/calendar', { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex', 'Content-Disposition': 'inline; filename="solana-unlocks.ics"' });
  const [index, list] = await Promise.all([data('validators/index.json'), data('stakers/index.json')]);
  return give(ctx, url, unlocksPage({ unlocks: file, index: must(index, 'index'), list: readStakerList(must(list, 'list')), today }, common), form[1] || 'html');
});

/** /badge/<vote account, or slug of a staker>.svg: a small sign for their own site, new with every epoch. */
let mark = null; // (the same few hundred bytes for every badge)
async function markUri(ctx, url) {
  if (mark) return mark;
  const r = await ctx.env.ASSETS.fetch(new Request(new URL('/brand/stakemap-mark-72.png', url.origin)));
  if (!r.ok) return null;
  const bytes = new Uint8Array(await r.arrayBuffer());
  mark = `data:image/png;base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))}`;
  return mark;
}
export const badges = (ctx) => answer(ctx, async (url) => {
  const ask = url.pathname.match(/^\/badge\/([A-Za-z0-9-]+?)(?:-(light|dark))?\.svg$/);
  if (!ask) throw new NotFound();
  const [, id, look = 'auto'] = ask;
  // (the list comes first: a staker that nobody has written about has its name from there)
  const list = readStakerList(must(await data('stakers/index.json'), 'list'));
  const page = KEY.test(id) ? null : pageOfSlug(id);
  if (!page && !KEY.test(id)) throw new NotFound();
  const files = await Promise.all(page ? (page.groups || [page.group]).map((g) => data(`stakers/${g}.json`)) : [data(`validators/${id}.json`)]);
  const parts = files.filter(Boolean);
  const what = !parts.length ? null : page ? stakerBadge(page, parts, list) : validatorBadge(parts[0], list);
  if (!what) throw new NotFound();
  return send(badgeSvg({ ...what, look, mark: await markUri(ctx, url) }), 'image/svg+xml', { 'Cache-Control': 'public, max-age=3600, s-maxage=3600', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Robots-Tag': 'noindex' });
});

const xml = (urls) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${HOME}${u.path}</loc><lastmod>${u.date}</lastmod></url>`).join('\n')}\n</urlset>\n`;
export const sitemapValidators = (ctx) => answer(ctx, async () => {
  const [index, list] = await Promise.all([data('validators/index.json'), data('stakers/index.json')]);
  const date = must(list, 'list').ts;
  return send(xml([{ path: '/validators/', date }, ...withStake(must(index, 'index')).map((v) => ({ path: `/validators/${v.vote}/`, date })), ...(await yearPaths())]), 'application/xml');
});
export const sitemapStakers = (ctx) => answer(ctx, async () => {
  const [raw, yields, stories, locked, wallets] = await Promise.all([data('stakers/index.json'), extra('yields/network.json'), extra('digest/index.json'), extra('unlocks.json'), extra('wallets/index.json')]);
  const list = readStakerList(must(raw, 'list'));
  const own = [...(wallets?.now ? [{ path: '/wallet/', date: wallets.ts }] : []), ...(locked?.days ? [{ path: '/unlocks/', date: locked.read_at }] : []), ...(yields ? [{ path: '/yields/', date: list.ts }] : []), ...(stories?.epochs?.length ? [{ path: '/epochs/', date: stories.epochs[0].ended }, ...stories.epochs.map((e) => ({ path: `/epochs/${e.epoch}/`, date: e.ended }))] : [])];
  const alive = (p) => (p.groups || [p.group]).some((g) => (list.byGroup.get(g)?.active || 0) >= HELD);
  return send(xml([{ path: '/stakers/', date: list.ts }, { path: '/delegation-programs/', date: list.ts }, ...own, ...allPages().filter((p) => !p.main && alive(p)).map((p) => ({ path: `/stakers/${p.slug}/`, date: list.ts }))]), 'application/xml');
});

/**
 * People share the address of the app (/?validator=..., /?pool=...). The apps
 * that show such a link with a picture read the HTML and run no script, so
 * they get the page of that validator or staker, with its title and picture.
 */
const READS_LINKS = /twitterbot|telegrambot|discordbot|slackbot|linkedinbot|whatsapp|facebookexternalhit|facebot|cardyb|embedly|iframely|redditbot|mastodon|skypeuripreview|viber|pinterest/i;
function ownPath(url) {
  const vote = url.searchParams.get('validator');
  const group = url.searchParams.get('pool');
  const page = group && (allPages().find((p) => p.group === group) || pageOfSlug(group.toLowerCase().replace(/_/g, '-').replace(/-dao$/, '')));
  return vote && KEY.test(vote) ? `/validators/${vote}/` : page ? `/stakers/${page.slug}/` : '';
}
const ownPage = (ctx, url, path) => (path.startsWith('/validators/') ? validators : stakers)({ request: new Request(url.origin + path), env: ctx.env, waitUntil: (p) => ctx.waitUntil(p) });
async function linkPreview(ctx) {
  if (!READS_LINKS.test(ctx.request.headers.get('User-Agent') || '')) return null;
  const url = new URL(ctx.request.url);
  const path = ownPath(url);
  if (!path) return null;
  const r = await ownPage(ctx, url, path);
  return r.status === 200 || r.status === 301 ? r : null;
}
/**
 * Everybody else gets the app, and the app then carries the title, the
 * description, the main address and the picture of that page, so a search
 * engine counts every shared address for the page it belongs to. When the page
 * takes longer than a moment, or does not exist, the head stays as it is.
 */
const HEAD_WAIT = 900;
const HEAD_TAGS = [/<title>[\s\S]*?<\/title>/, /<link rel="canonical"[^>]*>/, /<meta name="description"[^>]*>/,
  ...['og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt'].map((k) => new RegExp(`<meta property="${k}"[^>]*>`)), ...['twitter:title', 'twitter:description', 'twitter:image'].map((k) => new RegExp(`<meta name="${k}"[^>]*>`))];
async function withOwnHead(ctx, html) {
  const url = new URL(ctx.request.url);
  let path = ownPath(url);
  if (!path) return html;
  const late = new Promise((done) => { setTimeout(done, HEAD_WAIT, null); });
  let r = await Promise.race([ownPage(ctx, url, path), late]);
  if (r?.status === 301) { // the identity of a validator: its page stands under the vote account
    path = new URL(r.headers.get('Location'), url.origin).pathname;
    r = await Promise.race([ownPage(ctx, url, path), late]);
  }
  if (r?.status !== 200) return html;
  const page = await r.text();
  return HEAD_TAGS.reduce((out, tag) => { const own = page.match(tag)?.[0]; return own ? out.replace(tag, () => own) : out; }, html);
}

/**
 * The home page is the app, and the app is drawn by a script. This puts the
 * same facts into the HTML as text and links. Whatever happens here, the app
 * goes out as it is.
 */
export async function home(ctx) {
  const shown = await linkPreview(ctx);
  if (shown) return shown;
  const asset = await ctx.env.ASSETS.fetch(ctx.request);
  try {
    if (asset.status !== 200 || !(asset.headers.get('content-type') || '').includes('text/html')) return asset;
    const copy = asset.clone();
    const [raw, stories, yields, wallets] = await Promise.all([data('stakers/index.json'), extra('digest/index.json'), extra('yields/network.json'), extra('wallets/index.json')]);
    const news = newestStories(stories);
    const list = readStakerList(must(raw, 'list'));
    const app = await copy.text();
    const html = (await withOwnHead(ctx, app).catch(() => app)).replace(/<\/main>/, () => `${homeFacts({ list, news: news.html, yields: Boolean(yields), idle: idleFacts(wallets?.now)?.short || '' })}</main>`).replace(/<\/head>/, () => `${news.head}</head>`);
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
