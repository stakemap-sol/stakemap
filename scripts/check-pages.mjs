// What a search engine or an AI assistant gets from the site, checked from the
// outside and without JavaScript. No dependencies, Node 22+.
//
//   node scripts/check-pages.mjs                                  the live site
//   node scripts/check-pages.mjs https://next.<project>.pages.dev  a preview
//   options: --sample 12   how many validators and stakers to open
//            --strict      pages that are not built yet count as faults
//
// Exit code 1 when something is wrong. Run it before a release that touches
// pages, texts, headers or addresses.

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => (args.includes(`--${name}`) ? Number(args[args.indexOf(`--${name}`) + 1]) : fallback);

const HOME = 'https://stakemap.info';
const ORIGIN = (args.find((a) => /^https?:/.test(a)) || HOME).replace(/\/$/, '');
const DATA = 'https://data.stakemap.info/v1/mainnet-beta';
const PREVIEW = /\.pages\.dev$/.test(new URL(ORIGIN).hostname);
const SAMPLE = option('sample', 12);
// Stands in for the placeholders of llms.txt.
const KNOWN = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub';
const LAMPORTS = 1e9;
const BOTS = ['Googlebot/2.1', 'bingbot/2.0', 'GPTBot/1.2', 'OAI-SearchBot/1.3', 'ChatGPT-User/1.0', 'ClaudeBot/1.0', 'Claude-SearchBot/1.0', 'PerplexityBot/1.0', 'CCBot/2.0'];

const results = [];
const note = (state, group, what, detail = '') => results.push({ state, group, what, detail });
const check = (ok, group, what, detail = '') => note(ok ? 'ok' : 'FAULT', group, what, ok ? '' : detail);

async function get(url, { agent = 'stakemap-check/1.0', redirect = 'manual' } = {}) {
  const started = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { redirect, headers: { 'User-Agent': agent } });
      const body = await response.text();
      return { url, status: response.status, headers: response.headers, body, ms: Date.now() - started };
    } catch (error) {
      if (attempt === 2) return { url, status: 0, headers: new Headers(), body: '', ms: 0, error: String(error) };
    }
  }
}

const decode = (s) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const attribute = (tag, name) => decode(tag.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i'))?.slice(1).find((x) => x !== undefined) ?? '');
const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || [];

/** Everything a robot reads in the head and in the text of a page. */
function read(html) {
  const metas = tags(html, 'meta');
  const links = tags(html, 'link');
  const meta = (name) => attribute(metas.find((m) => attribute(m, 'name') === name || attribute(m, 'property') === name) || '', 'content');
  const jsonld = [];
  for (const [, code] of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { jsonld.push(JSON.parse(code)); } catch { jsonld.push(null); }
  }
  const body = html.slice(Math.max(0, html.search(/<body/i)));
  const text = decode(body.replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  return {
    titles: [...html.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => decode(m[1]).trim()),
    description: meta('description'),
    robots: meta('robots'),
    image: meta('og:image'),
    canonical: attribute(links.find((l) => attribute(l, 'rel') === 'canonical') || '', 'href'),
    alternates: links.filter((l) => attribute(l, 'rel') === 'alternate').map((l) => ({ type: attribute(l, 'type'), href: attribute(l, 'href') })),
    h1: [...body.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => decode(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()),
    hrefs: tags(body, 'a').map((a) => attribute(a, 'href')),
    jsonld,
    text,
  };
}

const typesOf = (jsonld) => jsonld.flatMap((x) => (x?.['@graph'] || [x])).filter(Boolean).flatMap((x) => x['@type']);

/** The rules that hold for every page that should be found. */
function common(group, page, path) {
  const p = read(page.body);
  const where = `${group} ${path}`;
  check(page.status === 200 && /text\/html/.test(page.headers.get('content-type') || ''), where, 'answers 200 with HTML', `status ${page.status}`);
  if (page.status !== 200) return null;
  check(p.titles.length === 1 && p.titles[0].length >= 10 && p.titles[0].length <= 78, where, 'one title of a sane length', JSON.stringify(p.titles));
  check(p.description.length >= 70 && p.description.length <= 165, where, 'a description of 70 to 165 characters', `${p.description.length}: ${p.description}`);
  check(p.h1.length === 1 && p.h1[0].length > 1, where, 'one H1 with words in it', JSON.stringify(p.h1));
  check(p.canonical === `${HOME}${path}`, where, 'canonical points to itself on the main address', p.canonical || 'none');
  check(!/noindex/.test(p.robots), where, 'no noindex in the page', p.robots);
  check(p.jsonld.length > 0 && p.jsonld.every(Boolean), where, 'JSON-LD is valid', `${p.jsonld.length} blocks`);
  check(/^https:\/\//.test(p.image), where, 'a preview picture', p.image || 'none');
  check(page.ms < 3000, where, 'answers within 3 seconds', `${page.ms} ms`);
  return p;
}

// ---- the site as a whole ---------------------------------------------------

const robots = await get(`${ORIGIN}/robots.txt`);
check(robots.status === 200 && /^sitemap:/im.test(robots.body), 'site', 'robots.txt names the sitemap', `status ${robots.status}`);
check(!/^disallow:\s*\/\s*$/im.test(robots.body), 'site', 'robots.txt closes the site to nobody');

const status = JSON.parse((await get(`${DATA}/status.json`)).body);
const recent = [0, 1, 2].map((n) => status.current_epoch - n).join('|');

const home = await get(`${ORIGIN}/`);
const homePage = common('home', home, '/');
if (homePage) {
  const facts = /(\d{2,3}(\.\d+)?\s*M|\d{2,3},\d{3},\d{3})\s*SOL\b/.test(homePage.text) && new RegExp(`epoch\\s+(${recent})\\b`, 'i').test(homePage.text);
  note(facts ? 'ok' : 'todo', 'home /', 'the stake of the network with its epoch stands in the HTML', facts ? '' : 'a robot sees no stake, no pool and no validator');
  for (const target of ['/validators/', '/stakers/']) note(homePage.hrefs.some((h) => h === target || h === `${HOME}${target}`) ? 'ok' : 'todo', 'home /', `a plain link to ${target}`);
}
for (const bot of BOTS) {
  const seen = await get(`${ORIGIN}/`, { agent: `Mozilla/5.0 (compatible; ${bot})` });
  if (seen.status !== 200 || Math.abs(seen.body.length - home.body.length) > 2000) note('FAULT', 'site', `${bot} gets the same page as people`, `status ${seen.status}, ${seen.body.length} bytes against ${home.body.length}`);
}
const missing = await get(`${ORIGIN}/no-such-page-${Date.now()}/`);
check(missing.status === 404, 'site', 'an unknown address answers 404', `status ${missing.status}`);
if (PREVIEW) check(/noindex/.test(home.headers.get('x-robots-tag') || ''), 'site', 'a preview stays out of search', 'no X-Robots-Tag: noindex');
else {
  check(!/noindex/.test(home.headers.get('x-robots-tag') || ''), 'site', 'no X-Robots-Tag: noindex on the live site');
  const www = await get(ORIGIN.replace('://', '://www.') + '/');
  // Status 0: this machine may not reach the host, which says nothing about the site.
  if (www.status) check([301, 308].includes(www.status) && (www.headers.get('location') || '').startsWith(HOME), 'site', 'www leads to the main address', `status ${www.status}`);
}

// ---- sitemap and llms.txt --------------------------------------------------

const index = await get(`${ORIGIN}/sitemap-index.xml`);
const maps = [...index.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const listed = [];
for (const map of maps) {
  const { body } = await get(map.replace(HOME, ORIGIN));
  for (const [, entry] of body.matchAll(/<url>([\s\S]*?)<\/url>/g)) listed.push({ loc: entry.match(/<loc>([^<]+)/)?.[1], lastmod: entry.match(/<lastmod>([^<]+)/)?.[1] });
}
check(listed.length > 0, 'sitemap', 'has addresses', `status ${index.status}`);
check(listed.every((x) => x.loc?.startsWith(`${HOME}/`) && !x.loc.includes('?')), 'sitemap', 'only clean addresses of the main host', listed.find((x) => !x.loc?.startsWith(`${HOME}/`) || x.loc.includes('?'))?.loc);
check(listed.every((x) => x.lastmod && Date.parse(x.lastmod) <= Date.now() + 6e5), 'sitemap', 'every address has a lastmod that is not in the future');
note(listed.length > 100 ? 'ok' : 'todo', 'sitemap', 'knows the pages of validators and stakers', `${listed.length} address(es)`);

const llms = await get(`${ORIGIN}/llms.txt`);
check(llms.status === 200 && llms.body.startsWith('# '), 'llms.txt', 'answers 200', `status ${llms.status}`);
const told = [...new Set(llms.body.match(/https:\/\/[^\s)"<>]+/g) || [])].map((u) => u.replace(/[.,;:]+$/, '').replace('VOTE_ACCOUNT', KNOWN).replace('GROUP', 'JITO_POOL').replace('KEY', 'sfdp')).filter((u) => /^https:\/\/(stakemap\.info|data\.stakemap\.info)\//.test(u) && !/\/v1\/$/.test(u));
for (const url of told) {
  const answer = await fetch(url.replace(HOME, ORIGIN), { method: 'HEAD', headers: { 'User-Agent': 'stakemap-check/1.0' } }).catch(() => ({ status: 0 }));
  // (the server for assistants takes questions only by POST and says so)
  if (url.endsWith('/mcp') && answer.status === 405) continue;
  if (answer.status >= 400 || !answer.status) note('FAULT', 'llms.txt', 'every link in it works', `${answer.status} ${url}`);
}

// ---- pages of validators and stakers ----------------------------------------

const api = await get(`${ORIGIN}/api/`);
if (api.status === 200) {
  common('api', api, '/api/');
  let spec = null;
  try {
    spec = JSON.parse((await get(`${ORIGIN}/openapi.json`)).body);
  } catch {
    /* reported below */
  }
  check(/^3\./.test(spec?.openapi || ''), 'api', '/openapi.json is an OpenAPI file');
  for (const [path, { get: file }] of Object.entries(spec?.paths || {})) {
    const url = spec.servers[0].url + (file.parameters || []).reduce((u, q) => u.replace(`{${q.name}}`, q.example), path);
    const answer = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': 'stakemap-check/1.0' } }).catch(() => ({ status: 0 }));
    check(answer.status === 200, 'api', `${path} answers`, `status ${answer.status}`);
  }
} else {
  note('todo', 'api', '/api/ with the OpenAPI file');
}

const lists = { validators: await get(`${ORIGIN}/validators/`), stakers: await get(`${ORIGIN}/stakers/`) };
const built = lists.validators.status === 200 || lists.stakers.status === 200;
if (!built) note('todo', 'pages', 'pages of validators and stakers', `/validators/ answers ${lists.validators.status}, /stakers/ ${lists.stakers.status}`);
else {
  const live = JSON.parse((await get(`${DATA}/live.json`)).body);
  const { epoch } = live.metadata;
  const ranked = [...live.validators].sort((a, b) => b.totals.total_active_lamports - a.totals.total_active_lamports);
  const step = Math.max(1, Math.floor(ranked.length / SAMPLE));
  const chosen = new Map();
  const add = (v) => v && chosen.set(v.info.vote_pubkey, v);
  add(ranked[0]);
  add(ranked.find((v) => !v.info.name));
  add(ranked.find((v) => /[^\x20-\x7e]/.test(v.info.name || '')));
  for (let i = step; i < ranked.length && chosen.size < SAMPLE; i += step) add(ranked[i]);

  const titles = new Map();
  const unique = (title, path) => {
    if (titles.has(title)) note('FAULT', path, 'a title of its own', `the same as ${titles.get(title)}`);
    titles.set(title, path);
  };
  const near = (text, lamports) => {
    const want = lamports / LAMPORTS;
    return (text.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) || []).some((n) => Math.abs(Number(n.replace(/,/g, '')) - want) <= Math.max(1, want * 0.005));
  };
  const twins = async (p, path) => {
    for (const type of ['application/json', 'text/markdown']) {
      const link = p.alternates.find((a) => a.type === type);
      if (!link) { note('FAULT', path, `an alternate of type ${type}`, 'no link in the head'); continue; }
      const twin = await get(new URL(link.href, HOME).href.replace(HOME, ORIGIN));
      check(twin.status === 200 && (twin.headers.get('content-type') || '').startsWith(type), path, `its ${type} twin`, `status ${twin.status}, ${twin.headers.get('content-type')}`);
      if (type === 'application/json') { try { JSON.parse(twin.body); } catch { note('FAULT', path, 'the JSON twin can be read', 'not JSON'); } }
    }
  };

  for (const kind of ['validators', 'stakers']) {
    const p = common('list', lists[kind], `/${kind}/`);
    if (p) { unique(p.titles[0], `/${kind}/`); check(p.hrefs.filter((h) => h.includes(`/${kind}/`)).length > 20, `list /${kind}/`, 'links to its pages as plain links'); }
  }

  const programs = await get(`${ORIGIN}/delegation-programs/`);
  if (programs.status !== 200) note('todo', '/delegation-programs/', 'the page of all programs', `status ${programs.status}`);
  else {
    const path = '/delegation-programs/';
    const p = common('list', programs, path);
    if (p) {
      unique(p.titles[0], path);
      await twins(p, path);
      check(new Set(p.hrefs.filter((h) => /\/stakers\/[a-z0-9-]+\/$/.test(h))).size >= 10, path, 'links to the pages of the programs');
      check(typesOf(p.jsonld).includes('ItemList'), path, 'JSON-LD ItemList');
    }
  }

  // The sign for a website: a drawing with the mark in it, in both looks.
  const sign = await get(`${ORIGIN}/badge/jito.svg`);
  if (sign.status !== 200) note('todo', '/badge/', 'the sign for a website', `status ${sign.status}`);
  else {
    for (const path of ['/badge/jito.svg', '/badge/jito-dark.svg', '/badge/Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub.svg']) {
      const r = await get(ORIGIN + path);
      check(r.status === 200 && /^image\/svg\+xml/.test(r.headers.get('content-type') || '') && r.body.startsWith('<svg ') && r.body.includes('data:image/png;base64,') && !/undefined|NaN/.test(r.body), path, 'a drawing with the mark', `status ${r.status}`);
    }
    check((await get(`${ORIGIN}/badge/nobody.svg`)).status === 404, '/badge/nobody.svg', 'an unknown name is not there');
  }
  // (these two begin with their data: until then they answer 404)
  const yields = await get(`${ORIGIN}/yields/`);
  if (yields.status !== 200) note('todo', '/yields/', 'what stakers earned', `status ${yields.status}`);
  else {
    const path = '/yields/';
    const p = common('list', yields, path);
    const file = JSON.parse((await get(`${DATA}/yields/latest.json`)).body);
    if (p) {
      unique(p.titles[0], path);
      await twins(p, path);
      check(p.text.includes(`${file.network['30'].median.toFixed(2)}% a year`), path, 'the median of the data stands in the text', String(file.network['30'].median));
      check(new Set(p.hrefs.filter((h) => /\/validators\/[1-9A-HJ-NP-Za-km-z]{32,44}\/$/.test(h))).size >= file.ranked_all, path, 'links to every validator of the table');
      check(typesOf(p.jsonld).includes('ItemList'), path, 'JSON-LD ItemList');
      check((await get(`${ORIGIN}/dashboard-assets/compare.js`)).status === 200, path, 'the comparison has its script');
    }
  }
  const wallet = await get(`${ORIGIN}/wallet/`);
  if (wallet.status !== 200) note('todo', '/wallet/', 'where a wallet stakes', `status ${wallet.status}`);
  else {
    const path = '/wallet/';
    const p = common('list', wallet, path);
    const file = JSON.parse((await get(`${DATA}/wallets/index.json`)).body);
    if (p) {
      unique(p.titles[0], path);
      await twins(p, path);
      check(p.text.includes(file.now.wallets.toLocaleString('en-US')), path, 'the number of wallets of the data stands in the text', String(file.now.wallets));
      if (file.now.idle?.accounts) check(p.text.includes(`${file.now.idle.accounts.toLocaleString('en-US')} stake accounts`), path, 'the accounts without a validator stand in the text', String(file.now.idle.accounts));
      check(!/<form[^>]*\baction=/.test(wallet.body), path, 'the address of a wallet is sent to nobody');
      check((await get(`${ORIGIN}/dashboard-assets/wallet.js`)).status === 200, path, 'the page has its script');
    }
  }
  const unlocks = await get(`${ORIGIN}/unlocks/`);
  if (unlocks.status !== 200) note('todo', '/unlocks/', 'when locked stake opens', `status ${unlocks.status}`);
  else {
    const path = '/unlocks/';
    const p = common('list', unlocks, path);
    if (p) {
      unique(p.titles[0], path);
      await twins(p, path);
      const ics = await get(`${ORIGIN}/unlocks.ics`);
      check(ics.status === 200 && /^text\/calendar/.test(ics.headers.get('content-type') || '') && ics.body.startsWith('BEGIN:VCALENDAR'), path, 'the calendar to subscribe to', `status ${ics.status}`);
    }
  }
  const all = await get(`${ORIGIN}/epochs/`);
  if (all.status !== 200) note('todo', '/epochs/', 'the pages of the epochs', `status ${all.status}`);
  else {
    const p = common('list', all, '/epochs/');
    const list = JSON.parse((await get(`${DATA}/digest/index.json`)).body).epochs;
    if (p) check(new Set(p.hrefs.filter((h) => /\/epochs\/\d+\/$/.test(h))).size === list.length, '/epochs/', 'links to every epoch');
    for (const e of [list[0], list.at(-1)]) {
      const path = `/epochs/${e.epoch}/`;
      const one = common('epoch', await get(`${ORIGIN}${path}`), path);
      if (!one) continue;
      unique(one.titles[0], path);
      await twins(one, path);
      check(one.text.includes(`Epoch ${e.epoch} of Solana`), path, 'names its epoch');
      check(one.alternates.some((x) => x.type === 'application/atom+xml'), path, 'names the feed');
    }
  }

  for (const v of chosen.values()) {
    const { vote_pubkey: vote, identity_pubkey: identity } = v.info;
    const path = `/validators/${vote}/`;
    const page = await get(`${ORIGIN}${path}`);
    const p = common('validator', page, path);
    if (!p) continue;
    unique(p.titles[0], path);
    check(p.text.includes(vote) && p.text.includes(identity), path, 'vote account and identity in the text');
    check(near(p.text, v.totals.total_active_lamports), path, 'the stake in the text equals the live data', `${Math.round(v.totals.total_active_lamports / LAMPORTS)} SOL not found`);
    check(new RegExp(`epoch\\s+(${epoch}|${epoch - 1})\\b`, 'i').test(p.text), path, 'names the current epoch');
    for (const type of ['BreadcrumbList', 'WebPage', 'Dataset']) check(typesOf(p.jsonld).includes(type), path, `JSON-LD ${type}`);
    check(p.hrefs.some((h) => h.includes('/stakers/')) || !v.aggregations.by_pool.some((x) => x.name !== 'OTHER' && x.active_lamports > 1e12), path, 'links to its stakers');
    await twins(p, path);
  }

  const first = chosen.values().next().value.info;
  const byIdentity = await get(`${ORIGIN}/validators/${first.identity_pubkey}/`);
  check([301, 308].includes(byIdentity.status) && (byIdentity.headers.get('location') || '').includes(first.vote_pubkey), 'addresses', 'an identity key leads to the vote account', `status ${byIdentity.status}`);
  const bare = await get(`${ORIGIN}/validators/${first.vote_pubkey}`);
  check([301, 308].includes(bare.status), 'addresses', 'an address without the slash leads to the one with it', `status ${bare.status}`);
  const stranger = await get(`${ORIGIN}/validators/11111111111111111111111111111111/`);
  check(stranger.status === 404, 'addresses', 'an unknown key answers 404', `status ${stranger.status}`);
  const past = read((await get(`${ORIGIN}/validators/${first.vote_pubkey}/?epoch=${epoch - 20}`)).body);
  check(past.canonical === `${HOME}/validators/${first.vote_pubkey}/`, 'addresses', 'a past epoch points to the page without it', past.canonical);

  const stakerPaths = [...new Set((lists.stakers.body.match(/\/stakers\/[a-z0-9-]+\//g) || []))].slice(0, SAMPLE);
  for (const path of stakerPaths) {
    const p = common('staker', await get(`${ORIGIN}${path}`), path);
    if (!p) continue;
    unique(p.titles[0], path);
    check(/SOL/.test(p.text) && /epoch\s+\d{3,}/i.test(p.text), path, 'stake with its epoch in the text');
    check(p.hrefs.some((h) => h.includes('/validators/')), path, 'links to its validators');
    await twins(p, path);
  }

  // A sample of the sitemap must open and must want to be found.
  for (const { loc } of listed.filter((_, i) => i % Math.ceil(listed.length / SAMPLE) === 0)) {
    const page = await get(loc.replace(HOME, ORIGIN));
    check(page.status === 200 && !/noindex/.test(read(page.body).robots), 'sitemap', 'its addresses open and may be indexed', `${page.status} ${loc}`);
  }
}

// ---- report ------------------------------------------------------------------

const faults = results.filter((r) => r.state === 'FAULT');
const todo = results.filter((r) => r.state === 'todo');
console.log(`${ORIGIN}: ${results.filter((r) => r.state === 'ok').length} right, ${faults.length} wrong, ${todo.length} not built yet`);
for (const r of [...faults, ...todo]) console.log(`${r.state.padEnd(5)}  ${r.group} - ${r.what}${r.detail ? `: ${String(r.detail).slice(0, 200)}` : ''}`);
process.exitCode = faults.length || (flag('strict') && todo.length) ? 1 : 0;
