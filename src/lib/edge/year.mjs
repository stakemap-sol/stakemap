// /2026/: the year of Solana, of every validator and of every pool token, as a
// picture to show and as a page: what the stakers earned, what 1,000 SOL of
// 1 January became, who came. From year/2026.json, year/2026/<vote>.json and
// the pictures cards/2026/<vote account or group>.jpg.
//
// A page of the year says what one is glad to show. A place in the lower half
// and stake that went away stand in the lists of the map, not here.

import { cleanName } from '../page-texts/page-texts.mjs';
import { DATA, HOME, esc, face, facts, fmtDate, fmtShort, fmtSol, link, month, notOneStaker, stakerOf, table } from './kit.mjs';

export const YEAR = 2026;
const ROOT = `/${YEAR}/`;
const PICTURES = `${DATA}/cards/${YEAR}`;
const FIRST_ROWS = 100;
const SOURCE = 'StakeMap by CryptoVik';

// (written by hand: ten thousand numbers through a locale formatter cost more than the rest of the page)
const sol = (x) => { let a = String(Math.round(x)), out = ''; while (a.length > 3) { out = `,${a.slice(-3)}${out}`; a = a.slice(0, -3); } return a + out; }; // whole SOL
const two = (x) => { const c = Math.round(x * 100); return `${sol(Math.floor(c / 100))}.${String(c % 100).padStart(2, '0')}`; };
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
// (a name is cleaned once for as long as the worker lives)
const CLEAN = new Map();
const short = (name) => {
  if (!CLEAN.has(name)) { if (CLEAN.size > 5000) CLEAN.clear(); CLEAN.set(name, cleanName(name)); }
  return CLEAN.get(name);
};
const SLUG = new Map();
const keyName = (vote) => `${vote.slice(0, 8)}...${vote.slice(-4)}`;
const times = (now, then) => (now / then < 10 ? (now / then).toFixed(1) : Math.round(now / then).toLocaleString('en-US'));

// ---- reading the files -------------------------------------------------------

const rowsOf = (fields = [], rows = []) => rows.map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i]])));
const plain = (name) => {
  if (!name) return '';
  if (!SLUG.has(name)) { if (SLUG.size > 5000) SLUG.clear(); SLUG.set(name, name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')); }
  return SLUG.get(name);
};

/**
 * year/2026.json with its rows as objects, and an address for every validator:
 * its name, when it is the only one with this name or by far the largest of
 * them (nobody takes the page of another by taking its name), else its key.
 */
export function readYear(raw) {
  const at = Object.fromEntries(raw.fields.map((f, i) => [f, i]));
  const rows = raw.rows.map((r) => ({ vote: r[at.vote], name: short(r[at.name]), earned: r[at.earned], thousand: r[at.thousand], place: r[at.place], stake: r[at.stake], givers: r[at.givers], joined: r[at.joined], signs: r[at.signs] || [], slug: '' }));
  const same = new Map();
  for (const r of rows) {
    const s = plain(r.name);
    if (s.length > 1 && s.length <= 60 && s !== 'pools') same.set(s, [...(same.get(s) || []), r]);
  }
  const bySlug = new Map();
  for (const [s, all] of same) {
    const [first, second] = [...all].sort((a, b) => b.earned - a.earned || b.stake - a.stake);
    if (second && !(first.earned >= 10 * second.earned && first.stake >= 10 * second.stake)) continue;
    first.slug = s;
    bySlug.set(s, first);
  }
  return { ...raw, rows, bySlug, byVote: new Map(rows.map((r) => [r.vote, r])), pools: rowsOf(raw.pools_fields, raw.pools) };
}
export const pathOf = (r) => `${ROOT}${r.slug || r.vote}/`;
export const poolPath = (page) => `${ROOT}pools/${page.slug}/`;

// ---- words -------------------------------------------------------------------

// (what a search engine shows: a title of up to 78 characters, a description of up to 165)
const titled = (name, words) => {
  const full = `${name} ${words} | StakeMap`;
  if (full.length <= 78) return full;
  const brief = `${name} in ${YEAR} | StakeMap`;
  return brief.length <= 78 ? brief : `${name.slice(0, 50).trim()}... in ${YEAR} | StakeMap`;
};
const described = (...parts) => {
  let out = '';
  for (const part of parts.filter(Boolean)) if (`${out} ${part}`.trim().length <= 165) out = `${out} ${part}`.trim();
  return out;
};
const until = (n) => (n.whole ? '' : ' so far');
const inYear = (n) => `in ${n.year}${until(n)}`;
/** The month in which an epoch began, without the year when it is the year of the page. */
const monthOf = (ends, n) => (epoch) => { const at = ends.get(epoch - 1) || ends.get(epoch); return at ? month(at).replace(` ${n.year}`, '') : ''; };
const range = (n) => (n.range ??= `epochs ${n.first_epoch} to ${n.last_epoch}${n.whole ? '' : `, 1 January to ${fmtDate(n.to)}`}`);
/** The same words while the year runs and after its last epoch, which ends on the first day of the next one. */
const was = (n, now, then) => (n.whole ? then : now);

/** The signs of honour, the rarest first: [icon, short words, one line]. */
function signsOf(x, n, name, when) {
  const place = `1,000 SOL of 1 January became ${two(x.thousand)} SOL with it`;
  const all = {
    best: () => ['stake-rank', `No. ${x.place} for stakers`, x.place === 1 ? `${place}, more than with any other of the ${n.ranked} validators that were there all year.` : `${place}, and only with ${x.place === 2 ? 'one' : 'two'} of the ${n.ranked} validators that were there all year it became more.`],
    tenth: () => ['stake-rank', 'Top 10% for stakers', `${place}, place ${x.place} of the ${n.ranked} validators that were there all year.`],
    zero: () => ['share', '0% commission all year', `0% of the rewards and 0% of MEV in every one of the ${x.epochs} epochs. ${n.signs?.zero > 1 ? `${n.signs.zero} validators can say that.` : ''}`.trim()],
    double: () => ['activating', `Stake grew ${times(x.stake, x.stake_first)} times`, `From ${fmtShort(x.stake_first)} SOL on 1 January to ${fmtShort(x.stake)} SOL.`],
    magnet: () => ['people', `${x.joined.length} new pools and programs`, `None of them had stake with it on 1 January, and every one of them ${was(n, 'has stake with it now', 'had it at the end of the year')}.`],
    new: () => ['nav-pools', `New in ${n.year}`, `Its first stake came ${when(x.began) ? `in ${when(x.began)}` : `with epoch ${x.began}`}.`],
    every: () => ['vote-account-age', 'Rewards in every epoch', `Not one of the ${x.epochs} epochs went by without rewards for its stakers.`],
  };
  return (x.signs || []).filter((k) => all[k]).map((k) => ({ key: k, icon: all[k]()[0], title: all[k]()[1], line: all[k]()[2] }));
}
function poolSignsOf(x, n, symbol, when) {
  const all = {
    best: () => ['stake-rank', `No. ${x.place} for holders`, `1,000 SOL of 1 January became ${two(x.thousand)} SOL in ${symbol}${x.place === 1 ? `, more than in any other of the ${n.pools_ranked} large pool tokens` : `, place ${x.place} of the ${n.pools_ranked} large pool tokens`}.`],
    tenth: () => ['stake-rank', 'Top 10% for holders', `Place ${x.place} of ${n.pools_ranked} by what 1,000 SOL of 1 January became.`],
    double: () => ['activating', `Stake grew ${times(x.stake, x.stake_first)} times`, `From ${fmtShort(x.stake_first)} SOL on 1 January to ${fmtShort(x.stake)} SOL.`],
    wide: () => ['validators', `${was(n, 'Funds', 'Funded')} ${count(x.validators, 'validator')}`, `Every one of them ${was(n, 'holds 100 SOL or more of it', 'held 100 SOL or more of it at the end of the year')}.`],
    new: () => ['nav-pools', `New in ${n.year}`, `It began ${when(x.began) ? `in ${when(x.began)}` : `with epoch ${x.began}`}.`],
  };
  return (x.signs || []).filter((k) => all[k]).map((k) => ({ key: k, icon: all[k]()[0], title: all[k]()[1], line: all[k]()[2] }));
}

// ---- the words of a post -----------------------------------------------------
// One sign, the best thing of the year first, the name, one number, and a
// question that sends the reader to look for his own. The reader of the page
// sees the words before the press and changes them as he likes.

const S = { cup: '\u{1F3C6}', rocket: '\u{1F680}', heart: '\u{1F49A}', up: '\u{1F4C8}', magnet: '\u{1F9F2}', young: '\u{1F331}', bolt: '\u26A1', sun: '\u2600\uFE0F', world: '\u{1F30D}', map: '\u{1F5FA}\uFE0F' };

/** A validator: [who speaks, the words] for the one who runs it and for the one who stakes with it. */
export function validatorPosts(x, n, name, when = () => '') {
  const has = (k) => (x.signs || []).includes(k);
  const y = n.year;
  const earned = sol(x.earned || 0);
  const thousand = x.thousand ? sol(x.thousand) : '';
  if (!(x.earned >= 1)) return [['We run it', `${S.sun} ${name} is on the map of Solana stake! Is your validator there too?`]];
  const grew = `1,000 SOL staked with`;
  const zero = has('zero') && n.signs?.zero > 1;
  const began = has('new') && x.began ? when(x.began) : '';
  const ours = has('best') && thousand ? `${S.cup} Number ${x.place} of the ${x.of || n.ranked} Solana validators that ran all of ${y}! ${grew} ${name} on January 1 became ${thousand} SOL. Where does yours stand?`
    : has('tenth') && thousand ? `${S.rocket} ${name} is in the top 10% of all Solana validators in ${y}! ${grew} us on January 1 became ${thousand} SOL. Where does yours stand?`
    : zero ? `${S.heart} ${name} took 0% commission all year! Our stakers earned ${earned} SOL in ${y} and kept all of it. Only ${n.signs.zero} of the ${n.ranked} Solana validators that ran all year can say that. Can yours?`
    : has('double') && x.stake_first > 0 ? `${S.up} ${name} grew ${times(x.stake, x.stake_first)} times in ${y}! ${fmtShort(x.stake)} SOL of stake ${was(n, 'now', 'by December 31')}, and ${earned} SOL earned for the people who trusted us. How was the year of your validator?`
    : has('magnet') && (x.joined || []).length > 1 ? `${S.magnet} ${x.joined.length} new pools and programs chose ${name} in ${y}, and our stakers earned ${earned} SOL! Who chose your validator?`
    : began ? `${S.young} Our first year on Solana! ${name} began in ${began} and has already earned ${earned} SOL for its stakers. How was the year of your validator?`
    : has('every') ? `${S.bolt} ${earned} SOL earned for the people who stake with ${name} in ${y}, with rewards in every single epoch! How much did your validator bring?`
    : `${S.sun} ${earned} SOL earned for the people who stake with ${name} in ${y}! How much did your validator bring?`;
  const mine = (has('best') || has('tenth')) && thousand ? `${S.rocket} I picked well: ${name} is in the top 10% of all Solana validators in ${y}! 1,000 SOL of January 1 became ${thousand} SOL. How did you pick?`
    : zero && thousand ? `${S.heart} My validator took 0% commission all year! ${grew} ${name} on January 1 became ${thousand} SOL. What did yours do for you in ${y}?`
    : thousand ? `${S.sun} My SOL spent ${y} with ${name}: 1,000 SOL of January 1 became ${thousand} SOL. What did yours do?`
    : `${S.sun} I stake with ${name}, and its stakers earned ${earned} SOL in ${y}! What did your validator bring?`;
  return [['We run it', ours], ['I stake with it', mine]];
}
/** A pool with a token: for the one who runs it and for the one who holds the token. */
export function poolPosts(x, n, name, symbol, when = () => '') {
  const has = (k) => (x.signs || []).includes(k);
  const y = n.year;
  const thousand = x.thousand ? sol(x.thousand) : '';
  const many = (v) => v.toLocaleString('en-US');
  const ever = Math.max(x.ever || 0, x.validators || 0);
  const began = has('new') && x.began ? when(x.began) : '';
  const ours = (has('best') || has('tenth')) && thousand ? `${S.cup} ${symbol} is number ${x.place} of ${n.pools_ranked} large pool tokens on Solana in ${y}! 1,000 SOL became ${thousand} SOL. Which one do you hold?`
    : has('wide') && ever > 1 && x.earned >= 1 ? `${S.world} ${many(ever)} Solana validators got stake from ${name} in ${y}, and its holders earned ${sol(x.earned)} SOL! Was yours one of them?`
    : has('double') && x.stake_first > 0 && x.validators > 2 ? `${S.up} ${name} grew ${times(x.stake, x.stake_first)} times in ${y}: ${fmtShort(x.stake)} SOL of stake with ${many(x.validators)} validators! Is yours one of them?`
    : began && x.validators > 2 ? `${S.young} First year on Solana! ${name} began in ${began} and funds ${many(x.validators)} validators already. Is yours one of them?`
    : x.earned >= 1 ? `${S.sun} The holders of ${symbol} earned ${sol(x.earned)} SOL in ${y}! What did your SOL do?`
    : `${S.sun} ${name} is on the map of Solana stake! Who stakes with your validator?`;
  const out = [['We run it', ours]];
  if (thousand) out.push(['I hold it', `${S.sun} My SOL spent ${y} in ${symbol}: 1,000 SOL of January 1 became ${thousand} SOL${ever > 1 ? `, and ${many(ever)} validators got stake from it` : ''}. What did yours do?`]);
  return out;
}
const networkPosts = (n, all) => [['', `${S.map} Stake on Solana earned ${all} SOL in ${n.year}! Every validator has a page with its own year${n.signs?.zero > 1 ? `, and ${n.signs.zero} of the ${n.ranked} that ran all year never took a commission` : ''}. Find yours:`]];

// ---- parts of the page -------------------------------------------------------

const icon = (name) => `<img src="/brand/icons/${name}.webp" alt="" width="54" height="54" loading="lazy" decoding="async">`;
const ICON = { 'nav-pools': '/brand/decor/nav-pools.webp' };
const medals = (list) => `<ul class="yr-signs">${list.map((s) => `<li>${ICON[s.icon] ? icon('x').replace('/brand/icons/x.webp', ICON[s.icon]) : icon(s.icon)}<div><b>${esc(s.title)}</b><span>${esc(s.line)}</span></div></li>`).join('')}</ul>`;

const picture = (id, stamp) => `${PICTURES}/${id}.jpg?v=${stamp}`; // (a new picture has a new address, so nobody shows an old one)
const hero = (src, alt) => `<figure class="yr-hero"><a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="${esc(alt)}" width="1200" height="630" fetchpriority="high"></a></figure>`;
const X_SIGN = '<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';
/** The address that opens a post with these words. Without the script of the page it is the first of `posts`. */
export const postOf = (text, url) => `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}&via=stakemap_sol`;
/** posts = [[who speaks, the words], ...], `label` = what the large button says. */
const actions = ({ url, posts, src, file, live, label = `Share your ${YEAR}` }) => `<div class="yr-share" data-yr-url="${esc(url)}">${posts.length > 1 ? `<div class="yr-voice" role="group" aria-label="Who is speaking">${posts.map(([who, text], i) => `<button type="button" class="${i ? '' : 'on'}" aria-pressed="${!i}" data-yr-say="${esc(text)}">${esc(who)}</button>`).join('')}</div>` : ''}<textarea rows="3" maxlength="240" spellcheck="false" aria-label="The words of your post, change them as you like">${esc(posts[0][1])}</textarea>
<div class="yr-do"><a class="yr-gold" data-yr-x href="${esc(postOf(posts[0][1], url))}" target="_blank" rel="noopener">${X_SIGN}<span>${esc(label)}</span></a><a class="yr-b" href="${esc(src)}" download="${esc(file)}" data-yr-save target="_blank" rel="noopener">Save the picture</a><button class="yr-b" type="button" data-yr-copy="${esc(url)}">Copy the link</button><a class="go" href="${esc(live)}">Open it on the map</a></div></div>`;
const field = (label, large = false) => `<form class="yr-find${large ? ' large' : ''}" action="${ROOT}" method="get" role="search" data-src="${DATA}/"><label for="yr-q">${esc(label)}</label><div><input id="yr-q" name="q" type="search" placeholder="Name or vote account" autocomplete="off" spellcheck="false" enterkeyhint="search"><button class="yr-b main" type="submit">Show</button></div><ul class="yr-hits" hidden></ul></form>`;
const crumbsHtml = (crumbs) => `<nav class="crumbs" aria-label="Breadcrumb"><a href="/">StakeMap</a>${crumbs.map((c, i) => `<span aria-hidden="true">/</span>${i < crumbs.length - 1 ? link(c.path, c.name) : `<b>${esc(c.name)}</b>`}`).join('')}</nav>`;

const measured = (n) => `<section class="about"><h2>How it is counted</h2><p>Measured on the chain and not estimated: inflation, MEV and shared fees as they reached the stakers, after commission, epoch by epoch (${range(n)}${was(n, '', ', the whole year')}). ${was(n, 'The numbers go on until the last epoch of the year is over. ', '')}Pools and programs count from 100 SOL on. Past rates are no promise.</p><p>The same as data, free to use with a link: <a href="${DATA}/year/${n.year}.json">year/${n.year}.json</a>. <a href="/api/">All data and its description</a>.</p></section>`;

function frame({ path, title, description, crumbs, body, json, md, n, card, name }) {
  const url = HOME + path;
  const files = [['JSON', `${url.replace(/\/$/, '')}.json`, 'application/json'], ['Markdown', `${url.replace(/\/$/, '')}.md`, 'text/markdown']];
  return {
    path, title, description, robots: '', date: n.to, files, card,
    jsonld: [
      { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ name: 'StakeMap', path: '/' }, ...crumbs].map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: HOME + c.path })) },
      { '@context': 'https://schema.org', '@type': 'WebPage', name: title, description, url, dateModified: n.to, inLanguage: 'en', isPartOf: { '@type': 'WebSite', name: 'StakeMap', url: `${HOME}/` }, primaryImageOfPage: { '@type': 'ImageObject', contentUrl: card.url, width: 1200, height: 630, caption: name } },
    ],
    // (made when asked for: a page never needs its three forms at once)
    get body() { return `${crumbsHtml(crumbs)}${body()}${measured(n)}<script src="/dashboard-assets/year.js?v=4" defer></script>`; },
    get json() { return { ...json(), url, picture: card.url, source: SOURCE, license: 'CC BY 4.0' }; },
    get md() { return `${md()}\n---\nData: ${SOURCE}, ${range(n)} - ${url}\nMeasured on the chain, after commission. Past rates are no promise. License: CC BY 4.0.\n`; },
  };
}

/** Pools and programs that came in the year, with the month of their first stake. */
const arrivals = (joined, list, when) => joined.map(([group, epoch]) => ({ group, epoch, month: when(epoch), ...pick(stakerOf(group, list)) }));
const pick = (s) => ({ name: s.page?.short || s.name, href: s.href, logo: s.logo });
const flags = (rows) => `<ul class="yr-came">${rows.map((r) => `<li>${face(r.name, r.logo)}<span>${link(r.href, r.name)}<small>${r.month ? `since ${esc(r.month)}` : `since epoch ${r.epoch}`}</small></span></li>`).join('')}</ul>`;

// ---- one validator -----------------------------------------------------------

/** x = year/2026/<vote>.json, n = readYear(year/2026.json), list = the stakers, ends = epoch -> time of its end. */
export function validatorYear({ x, n, list, ends = new Map() }) {
  const row = n.byVote.get(x.vote) || { vote: x.vote };
  const name = short(x.name) || keyName(x.vote);
  const when = monthOf(ends, n);
  const signs = signsOf({ ...x, epochs: x.epochs || n.epochs }, n, name, when);
  const came = arrivals(x.joined || [], list, when);
  const from = (x.givers || []).map((g) => pick(stakerOf(g, list)));
  const earned = x.earned >= 1;
  const good = x.place && x.place <= x.of / 2; // the upper half is glad to see its place
  const grew = x.stake_first >= 1e11 && x.stake >= 1.2 * x.stake_first;
  const path = pathOf(row);
  const src = picture(x.vote, n.last_epoch);
  const lead = [
    earned ? `The stakers of ${name} earned ${sol(x.earned)} SOL ${inYear(n)}, after its commission.` : `${name} ${was(n, 'holds', 'held')} ${fmtSol(x.stake)} SOL of stake ${was(n, 'now', `at the end of ${n.year}`)}.`,
    x.thousand ? `1,000 SOL staked with it on 1 January grew to ${two(x.thousand)} SOL${good ? `, place ${x.place} of the ${x.of} validators that were there all year; with the median validator it was ${two(x.median_thousand)} SOL` : ''}.` : '',
  ].filter(Boolean).join(' ');
  const title = titled(name, `in ${n.year}${earned ? `: ${sol(x.earned)} SOL for its stakers` : ''}`);
  const description = described(
    earned ? `The stakers of ${name} earned ${sol(x.earned)} SOL ${inYear(n)}, after commission.` : `${name} on Solana in ${n.year}: ${fmtSol(x.stake)} SOL of stake.`,
    x.thousand ? `1,000 SOL of 1 January became ${two(x.thousand)} SOL.` : '',
    came.length ? `New in the year: ${came.slice(0, 2).map((c) => c.name).join(' and ')}.` : '',
    `Who came and who stakes with it, from the chain, epoch by epoch.`,
  );
  const alt = `${name} in ${n.year} on Solana: ${[earned ? `${sol(x.earned)} SOL earned by its stakers` : '', x.thousand ? `${two(x.thousand)} SOL from 1,000 SOL of 1 January` : '', from.length ? count(from.length, 'pool or program', 'pools and programs') : ''].filter(Boolean).join(', ')}, and its stake as land through the four seasons`;
  const tiles = [
    earned && ['Earned by its stakers', `${sol(x.earned)} SOL`, x.earned_mev >= 1 ? `${sol(x.earned_mev)} SOL of it from MEV and shared fees` : 'after commission'],
    x.thousand && ['1,000 SOL of 1 January', `${two(x.thousand)} SOL`, good ? `place ${x.place} of ${x.of}, median ${two(x.median_thousand)}` : 'with every reward left where it is'],
    grew ? ['Stake', `${fmtShort(x.stake)} SOL`, `${fmtShort(x.stake_first)} SOL on 1 January`] : x.stake_high && ['Highest stake', `${fmtShort(x.stake_high[1])} SOL`, `${when(x.stake_high[0]) ? `${when(x.stake_high[0])}, ` : ''}epoch ${x.stake_high[0]}`],
    from.length && ['Pools and programs', String(from.length), came.length ? `${came.length} of them new in ${n.year}` : was(n, 'that stake with it', 'that staked with it')],
  ];
  const url = HOME + path;
  const body = () => `<header class="top plain"><div><h1>${esc(name)} in <em>${n.year}</em></h1></div></header>
${hero(src, alt)}${actions({ url, posts: validatorPosts(x, n, name, when), src, file: `${row.slug || x.vote.slice(0, 8)}-${n.year}.jpg`, live: `/?validator=${x.vote}` })}
${field(`Find your validator, see its ${n.year}`, true)}
<div class="lead"><p>${esc(lead)}</p></div>${facts(tiles.filter(Boolean).map(([k, v, note]) => [k, esc(v), esc(note)]))}
${signs.length ? `<section><h2>What the year was special for</h2>${medals(signs)}</section>` : ''}
${came.length ? `<section><h2>Who came in ${n.year}</h2>${flags(came)}</section>` : ''}
${from.length ? `<section><h2>Who ${was(n, 'stakes', 'staked')} with ${esc(name)}${was(n, '', ` at the end of ${n.year}`)}</h2><p>${from.map((g) => link(g.href, g.name)).join(', ')}. ${link(`/validators/${x.vote}/`, `All stake of ${name}, epoch by epoch`)}.</p></section>` : `<p class="more">${link(`/validators/${x.vote}/`, `All stake of ${name}, epoch by epoch`)}</p>`}`;
  const md = () => `# ${name} in ${n.year}\n\n${lead}\n\nVote account: ${x.vote}\n${signs.length ? `\n## What the year was special for\n\n${signs.map((s) => `- ${s.title}. ${s.line}`).join('\n')}\n` : ''}${came.length ? `\n## Who came\n\n${came.map((c) => `- ${c.name}, since ${c.month || `epoch ${c.epoch}`}`).join('\n')}\n` : ''}${from.length ? `\nPools and programs with 100 SOL or more: ${from.map((g) => g.name).join(', ')}.\n` : ''}`;
  return frame({
    path, title, description, crumbs: [{ name: String(n.year), path: ROOT }, { name, path }], body, md, n, name: alt,
    card: { url: src, alt },
    json: () => ({ kind: 'year-of-validator', ...x, name, signs: signs.map((s) => ({ key: s.key, title: s.title, text: s.line })), joined: came.map(({ group, name: who, epoch, month: m }) => ({ group, name: who, epoch, month: m || null })) }),
  });
}

// ---- one pool ----------------------------------------------------------------

/** x = a row of `pools`, page = the page of the staker with its slug and name. */
export function poolYear({ x, page, n, list, ends = new Map() }) {
  const name = page.name;
  const symbol = x.symbol || page.short || name;
  const when = monthOf(ends, n);
  const signs = poolSignsOf(x, n, symbol, when);
  const earned = x.earned >= 1;
  const good = x.place && x.place <= n.pools_ranked / 2;
  const grew = x.stake_first >= 1e11 && x.stake >= 1.2 * x.stake_first;
  const path = poolPath(page);
  const src = picture(x.group, n.last_epoch);
  const lead = [
    earned ? `The holders of ${symbol} earned ${sol(x.earned)} SOL ${inYear(n)}, after the fees of the pool.` : `${name} ${was(n, 'stakes', 'staked')} ${fmtSol(x.stake)} SOL ${was(n, 'now', `at the end of ${n.year}`)}.`,
    x.thousand ? `1,000 SOL put into ${symbol} on 1 January ${was(n, 'are', 'became')} ${two(x.thousand)} SOL ${was(n, 'now', 'by the end of the year')}${good ? `, place ${x.place} of ${n.pools_ranked} large pool tokens; in the median one they ${was(n, 'are', 'became')} ${two(n.pools_median_thousand)} SOL` : ''}.` : '',
    x.validators ? `${was(n, 'The pool funds', 'At the end of the year the pool funded')} ${count(x.validators, 'validator')} with 100 SOL or more${x.joined > 0 && x.joined < x.validators ? `, ${x.joined} of them new since 1 January` : ''}.` : '',
  ].filter(Boolean).join(' ');
  const title = titled(name, `in ${n.year}${earned ? `: ${sol(x.earned)} SOL for its holders` : ''}`);
  const description = described(
    earned ? `The holders of ${symbol} earned ${sol(x.earned)} SOL ${inYear(n)}, after the fees of the pool.` : `${name} on Solana in ${n.year}: ${fmtSol(x.stake)} SOL of stake.`,
    x.thousand ? `1,000 SOL of 1 January became ${two(x.thousand)} SOL.` : '',
    x.validators ? `${was(n, 'It funds', 'At the end it funded')} ${count(x.validators, 'validator')}.` : '',
    `The year of the pool, from the chain, epoch by epoch.`,
  );
  const alt = `${name} in ${n.year} on Solana: ${[earned ? `${sol(x.earned)} SOL earned by its holders` : '', x.thousand ? `${two(x.thousand)} SOL from 1,000 SOL of 1 January` : '', x.validators ? `${count(x.validators, 'validator')} funded` : ''].filter(Boolean).join(', ')}, and its stake as land through the four seasons`;
  const tiles = [
    earned && ['Earned by its holders', `${sol(x.earned)} SOL`, 'after the fees of the pool'],
    x.thousand && ['1,000 SOL of 1 January', `${two(x.thousand)} SOL`, good ? `place ${x.place} of ${n.pools_ranked}, median ${two(n.pools_median_thousand)}` : `in ${symbol}`],
    grew ? ['Stake', `${fmtShort(x.stake)} SOL`, `${fmtShort(x.stake_first)} SOL on 1 January`] : ['Stake', `${fmtShort(x.stake)} SOL`, `epoch ${n.last_epoch}`],
    x.validators && ['Validators funded', x.validators.toLocaleString('en-US'), x.ever > x.validators ? `${x.ever.toLocaleString('en-US')} at some time in the year` : 'with 100 SOL or more'],
  ];
  const body = () => `<header class="top plain"><div><h1>${esc(name)} in <em>${n.year}</em></h1></div></header>
${hero(src, alt)}${actions({ url: HOME + path, posts: poolPosts(x, n, name, symbol, when), src, file: `${page.slug}-${n.year}.jpg`, live: `/?pool=${x.group}` })}
${field(`Find your validator, see its ${n.year}`, true)}
<div class="lead"><p>${esc(lead)}</p></div>${facts(tiles.filter(Boolean).map(([k, v, note]) => [k, esc(v), esc(note)]))}
${signs.length ? `<section><h2>What the year was special for</h2>${medals(signs)}</section>` : ''}
<p class="more">${link(`/stakers/${page.slug}/`, `Which validators ${name} stakes with, epoch by epoch`)}</p>`;
  const md = () => `# ${name} in ${n.year}\n\n${lead}\n${signs.length ? `\n## What the year was special for\n\n${signs.map((s) => `- ${s.title}. ${s.line}`).join('\n')}\n` : ''}`;
  return frame({
    path, title, description, crumbs: [{ name: String(n.year), path: ROOT }, { name, path }], body, md, n, name: alt,
    card: { url: src, alt },
    json: () => ({ kind: 'year-of-pool', year: n.year, first_epoch: n.first_epoch, last_epoch: n.last_epoch, from: n.from, to: n.to, whole: n.whole, ...x, name, median_thousand: n.pools_median_thousand ?? null, of: n.pools_ranked ?? null, signs: signs.map((s) => ({ key: s.key, title: s.title, text: s.line })) }),
  });
}

// ---- all of Solana -----------------------------------------------------------

// The programs of one owner stand together, as on the map.
const OWNER = { SF_INCENTIVE: 'SFDP_STAKE', SF_DISCRETIONARY: 'SFDP_STAKE', MAR_SELECT: 'MARINADE', BINANCE_STAKING: 'BINANCE_POOL' };
const OWNER_NAME = { SFDP_STAKE: ['Solana Foundation', '/stakers/solana-foundation/'] };
/** Who staked more at the end than on 1 January. A name whose stake of 1 January nobody has recorded is left out. */
export function growth(n, list) {
  const sums = new Map();
  for (const [group, first, last] of n.stakers || []) {
    const o = OWNER[group] || group;
    const s = sums.get(o) || [0, 0];
    sums.set(o, [s[0] + first, s[1] + last]);
  }
  return [...sums].filter(([g, [a, b]]) => !notOneStaker(g) && a >= 1e12 && b > a)
    .map(([group, [first, last]]) => { const s = stakerOf(group, list); return { group, name: OWNER_NAME[group]?.[0] || s.page?.name || s.name, href: OWNER_NAME[group]?.[1] || s.href, logo: s.logo, first, last }; })
    .sort((a, b) => (b.last - b.first) - (a.last - a.first)).slice(0, 10);
}

const SIGN_WORDS = {
  zero: ['share', '0% commission all year', 'on the rewards and on MEV, in every epoch'],
  tenth: ['stake-rank', 'Top 10% for stakers', 'by what 1,000 SOL of 1 January became, the first three among them'],
  double: ['activating', 'Stake at least doubled', 'to 10,000 SOL or more'],
  magnet: ['people', 'Three new pools or more', 'that had no stake with them on 1 January'],
  new: ['nav-pools', `New in ${YEAR}`, 'their first stake came after 1 January'],
  every: ['vote-account-age', 'Rewards in every epoch', 'not one of them without'],
};

/** `shown` = cards/2026/index.json: who has a picture, so a page. `pageOf` = group -> page of the staker. */
export function networkYear({ n, shown, list, pageOf }) {
  const has = new Set(shown.validators);
  const poolHas = new Set(shown.pools || []);
  const rows = n.rows.filter((r) => has.has(r.vote));
  const pools = n.pools.filter((p) => poolHas.has(p.group) && pageOf(p.group)).map((p) => ({ ...p, page: pageOf(p.group) }));
  const withNumbers = pools.filter((p) => p.earned >= 1 || p.thousand);
  const young = pools.filter((p) => !withNumbers.includes(p));
  const shots = withNumbers.slice(0, 6); // (the largest as pictures, all of them in the table)
  const src = picture('network', n.last_epoch);
  const kept = n.kept > 0 ? n.kept : 0;
  const M = (x) => `${(x / 1e6).toFixed(x >= 1e6 ? 1 : 2)}M`;
  // (what reached the stakers alone would not fit what 1,000 SOL became: a quarter stays with validators that take 100%)
  const all = n.earned + kept;
  const who = kept ? 'Stake' : 'Stakers';
  const lead = `${who} on Solana earned ${M(all)} SOL ${inYear(n)}${kept ? `: ${M(n.earned)} SOL reached the stakers, ${M(kept)} SOL stayed with the validators as commission` : ''}. 1,000 SOL staked on 1 January grew to ${two(n.median_thousand)} SOL with the median validator.`;
  const h1 = `${n.year} on Solana, validator by validator`;
  const title = `Solana staking rewards in ${n.year}, validator by validator | StakeMap`;
  const alt = `${n.year} on Solana: ${M(all)} SOL earned by all stake, ${two(n.median_thousand)} SOL from 1,000 SOL of 1 January, ${n.active_validators} validators, and all stake as land through the four seasons`;
  const signRow = (k) => {
    const [ic, name, line] = SIGN_WORDS[k];
    const many = rows.filter((r) => r.signs.includes(k) || (k === 'tenth' && r.signs.includes('best'))).length;
    return many ? `<li><button type="button" data-yr-sign="${k}">${ICON[ic] ? icon('x').replace('/brand/icons/x.webp', ICON[ic]) : icon(ic)}<span><b>${esc(name)}</b><small>${esc(line)}</small></span><strong>${many.toLocaleString('en-US')}</strong></button></li>` : '';
  };
  // (the same frame as table() gives, written out: with 700 rows it is most of the work on this page)
  const listOf = (text, part) => `<div class="scroll"><table class="yr-list"><caption>${esc(text)}</caption><thead><tr><th scope="col">Validator</th><th class="num" scope="col">Earned by its stakers, SOL</th><th class="num end" scope="col">1,000 SOL became</th><th class="num aside" scope="col">New pools</th></tr></thead><tbody>${part.map(line).join('')}</tbody></table></div>`;
  const line = (r) => `<tr><td><a href="${pathOf(r)}" data-yr="${r.vote}" data-s="${r.signs.join(' ')}">${esc(r.name || keyName(r.vote))}</a></td><td class="num">${r.earned >= 1 ? sol(r.earned) : '-'}</td><td class="num end">${r.thousand ? two(r.thousand) : '-'}</td><td class="num aside">${r.joined || ''}</td></tr>`;
  const caption = `What stakers earned with every validator in ${n.year}, ${range(n)}`;
  const grown = growth(n, list);
  const body = () => `<header class="top plain"><div><h1><em>${n.year}</em>${esc(h1.slice(String(n.year).length))}</h1></div></header>
<div class="lead"><p>${esc(lead)}</p></div>
${field(`Find your validator, see its ${n.year}`, true)}
${hero(src, alt)}${actions({ url: HOME + ROOT, posts: networkPosts(n, M(all)), src, file: `solana-${n.year}.jpg`, live: '/', label: `Share Solana's ${n.year}` })}
${facts([
    kept ? ['Earned by all stake', `${M(all)} SOL`, 'inflation, MEV and shared fees'] : null,
    ['Reached the stakers', `${M(n.earned)} SOL`, `${M(n.earned_mev)} SOL of it from MEV and shared fees`],
    kept ? ['Stayed with validators', `${M(kept)} SOL`, n.kept_full && n.full_commission ? `${M(n.kept_full)} SOL of it with the ${n.full_commission} that take 100%` : 'their commission'] : ['Validators', n.active_validators.toLocaleString('en-US'), `with stake in epoch ${n.last_epoch}`],
    ['1,000 SOL of 1 January', `${two(n.median_thousand)} SOL`, `median of ${n.ranked} validators`],
  ])}
<section><h2>What validators can be proud of</h2><ul class="yr-signs pick">${Object.keys(SIGN_WORDS).map(signRow).join('')}</ul></section>
<section id="validators"><h2>Every validator</h2><p class="yr-said" data-yr-said hidden></p><div class="yr-sort" role="group" aria-label="Order of the list"><button type="button" class="on" data-yr-sort="1">Earned by its stakers</button><button type="button" data-yr-sort="2">What 1,000 SOL became</button></div>${listOf(caption, rows.slice(0, FIRST_ROWS))}${rows.length > FIRST_ROWS ? `<details data-yr-rest><summary>${count(rows.length - FIRST_ROWS, 'more validator')}</summary>${listOf(`${caption}, from place ${FIRST_ROWS + 1} on`, rows.slice(FIRST_ROWS))}</details>` : ''}</section>
${pools.length ? `<section id="pools"><h2>Every pool with a token</h2><p>What the holders of the token earned together, after the fees of the pool.</p>${shots.length > 2 ? `<ul class="yr-shots">${shots.map((p) => `<li><a href="${poolPath(p.page)}"><img src="${esc(picture(p.group, n.last_epoch))}" alt="${esc(`${p.page.name} in ${n.year}`)}" width="1200" height="630" loading="lazy" decoding="async"></a></li>`).join('')}</ul>` : ''}${table(`What the tokens of stake pools brought in ${n.year}, ${range(n)}`, [{ text: 'Pool' }, { text: 'Earned by holders, SOL', num: 1 }, { text: '1,000 SOL became', num: 1 }, { text: 'Validators funded', num: 1, aside: 1 }], withNumbers.map((p) => [`<span class="who">${face(p.page.name, stakerOf(p.group, list).logo)}<a href="${poolPath(p.page)}">${esc(p.page.name)}</a></span>`, p.earned >= 1 ? sol(p.earned) : '-', p.thousand ? two(p.thousand) : '-', p.validators ? p.validators.toLocaleString('en-US') : '-']))}${young.length ? `<p class="more">The token is younger than the year, or has no price of 1 January: ${young.map((p) => link(poolPath(p.page), p.page.name)).join(', ')}.</p>` : ''}</section>` : ''}
${grown.length ? `<section><h2>Who added the most stake in ${n.year}</h2>${table(`Active stake on 1 January and in epoch ${n.last_epoch}, SOL`, [{ text: 'Staker' }, { text: '1 January', num: 1, aside: 1 }, { text: was(n, fmtDate(n.to).replace(/ \d+$/, ''), '31 December'), num: 1 }, { text: 'More', num: 1 }], grown.map((g) => [`<span class="who">${face(g.name, g.logo)}${link(g.href, g.name)}</span>`, fmtShort(g.first), fmtShort(g.last), { html: `+${fmtShort(g.last - g.first)}`, cls: 'up' }]))}</section>` : ''}`;
  const md = () => `# ${h1}\n\n${lead}\n\n## Every validator\n\n| Validator | Earned by its stakers, SOL | 1,000 SOL of 1 January became | Signs |\n|---|---:|---:|---|\n${rows.map((r) => `| [${(r.name || keyName(r.vote)).replace(/\|/g, '/')}](${HOME}${pathOf(r)}) | ${r.earned >= 1 ? sol(r.earned) : '-'} | ${r.thousand ? two(r.thousand) : '-'} | ${r.signs.map((k) => ({ best: `No. ${r.place}`, ...Object.fromEntries(Object.entries(SIGN_WORDS).map(([key, w]) => [key, w[1]])) })[k]).join(', ')} |`).join('\n')}\n${pools.length ? `\n## Every pool with a token\n\n| Pool | Earned by holders, SOL | 1,000 SOL of 1 January became |\n|---|---:|---:|\n${pools.map((p) => `| [${p.page.name}](${HOME}${poolPath(p.page)}) | ${p.earned >= 1 ? sol(p.earned) : '-'} | ${p.thousand ? two(p.thousand) : '-'} |`).join('\n')}\n` : ''}${grown.length ? `\n## Who added the most stake\n\n${grown.map((g) => `- ${g.name}: ${fmtShort(g.first)} to ${fmtShort(g.last)} SOL`).join('\n')}\n` : ''}`;
  return frame({
    path: ROOT, title, description: `${who} on Solana earned ${M(all)} SOL ${inYear(n)}. What 1,000 SOL of 1 January became with each of ${count(rows.length, 'validator')}, with a page and a picture for every one.`, crumbs: [{ name: String(n.year), path: ROOT }], body, md, n, name: alt,
    card: { url: src, alt },
    json: () => ({
      kind: 'year', year: n.year, first_epoch: n.first_epoch, last_epoch: n.last_epoch, from: n.from, to: n.to, whole: n.whole, earned: n.earned, earned_mev: n.earned_mev, kept: n.kept ?? null, median_thousand: n.median_thousand, ranked: n.ranked, active_validators: n.active_validators, signs: n.signs,
      validators: rows.map((r) => ({ vote: r.vote, name: r.name, url: HOME + pathOf(r), earned: r.earned, thousand: r.thousand, place: r.place, signs: r.signs })),
      pools: pools.map((p) => ({ group: p.group, name: p.page.name, url: HOME + poolPath(p.page), earned: p.earned, thousand: p.thousand, place: p.place, signs: p.signs })),
      added_most: grown.map(({ group, name, first, last }) => ({ group, name, first: Math.round(first / 1e9), last: Math.round(last / 1e9) })),
    }),
  });
}
