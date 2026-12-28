// What a staker really earned, for the pages for search: the page /yields/ with
// every validator and every pool token side by side, and the sentences about it
// on the page of a validator and of a pool. The numbers come ready from the data
// API (yields/, described in DATA_API.md); nothing is estimated here.

import { cleanName } from '../page-texts/page-texts.mjs';
import { DATA, HOME, day, esc, face, facts, fmtDate, link, pageOfSlug, allPages, stakerHere, table } from './kit.mjs';

const BRAND = ' | StakeMap';
const FIRST_ROWS = 100;
const SINCE = 'July 2025';
export const pct = (v) => `${v.toFixed(2)}%`;
// (one formatter for all rows: a new one for every number takes most of the time of the page)
const TWO = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const two = (v) => TWO.format(v);
const bps = (v) => `${Number((v / 100).toFixed(2))}%`;
const fee = (v) => `${Number(v.toFixed(2))}%`;
/** A gift to a pool or a week without votes makes no rate of a year. */
const real = (rate, median) => typeof rate === 'number' && rate >= 0 && !(median && rate > median * 2.2);
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const NO_PROMISE = 'Past rates are no promise.';
const OWN = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub'; // the validator behind StakeMap, named as such where it stands

/** The yield of one validator in sentences: `y` is yields/by-validator/<vote>.json. */
export function validatorYield(y, name) {
  const n = y?.now;
  if (!n) return null;
  const lines = [];
  // A validator that serves only its owner keeps every reward: no rate for others.
  const own = n.commission >= 100 && !n.raises;
  if (n.thousand && !own) lines.push(`1,000 SOL staked with ${name} in ${SINCE} are ${two(n.thousand)} SOL today${n.place_all ? `, place ${n.place_all} of the ${n.ranked_all} validators that had stake in every epoch since then` : ''}. With the median validator they are ${two(n.thousand_median)} SOL.`);
  if (real(n.year30, n.median30) && !own) lines.push(`At the pace of the last 30 epochs its stakers earn ${pct(n.year30)} a year, rewards and MEV after every commission${n.place ? `, place ${n.place} of ${n.ranked}` : ''}. The median validator pays ${pct(n.median30)}.`);
  const rates = lines.length > 0;
  const mev = typeof n.mev_commission === 'number';
  const since = Math.min(y.commission?.[0]?.[0] ?? n.epoch, y.mev_commission?.[0]?.[0] ?? n.epoch);
  const epochs = n.epoch - since + 1;
  const now = `${n.commission}%${mev ? `, and ${bps(n.mev_commission)} of MEV` : ''}`;
  const steady = !n.raises && n.commission_max === n.commission && (!mev || n.mev_commission_max === n.mev_commission);
  if (own) lines.push('Its commission is 100%, so every reward goes to the validator itself, as is usual for a validator that serves only its owner.');
  else if (typeof n.commission === 'number') {
    if (steady && epochs > 1) lines.push(n.commission === 0 && mev && n.mev_commission === 0 ? `It has kept nothing for itself, neither of the rewards nor of MEV, in all ${epochs} epochs on record.` : `Its commission is ${now}, the same in all ${epochs} epochs on record.`);
    else lines.push(`Its commission is ${now}.${n.raises ? ` It went up ${times(n.raises)} since epoch ${since}, to ${n.commission_max}% at the highest.` : n.commission_max > n.commission ? ` At the highest it was ${n.commission_max}% since epoch ${since}.` : ''}`);
  }
  return {
    heading: `What did a staker of ${name} earn?`, lines: rates ? [...lines, NO_PROMISE] : lines,
    json: { epoch: n.epoch, year_percent_30_epochs: n.year30 ?? null, median_year_percent: n.median30 ?? null, place: n.place ?? null, places: n.ranked ?? null, thousand_sol_since_july_2025: n.thousand ?? null, median_thousand_sol: n.thousand_median ?? null, place_since_july_2025: n.place_all ?? null, places_since_july_2025: n.ranked_all ?? null, commission_percent: n.commission ?? null, highest_commission_percent: n.commission_max ?? null, times_commission_raised: n.raises ?? null, source: `${DATA}/yields/by-validator/${y.vote}.json` },
  };
}

/** The same for the token of a pool: `pools` is yields/pools.json. */
export function tokenYield(pools, groups) {
  const p = pools?.pools?.find((x) => groups.includes(x.group));
  if (!p || !p.price) return null;
  const token = (p.symbol || p.name || '').trim();
  if (!token) return null;
  const lines = [];
  const rates = p.thousand || real(p.year30, pools.median30);
  if (p.thousand) lines.push(`1,000 SOL put into ${token} in ${SINCE} are ${two(p.thousand)} SOL today${p.place_all ? `, place ${p.place_all} of ${pools.ranked_all} pool tokens` : ''}, before a fee for leaving.${pools.thousand_median ? ` With the median validator they are ${two(pools.thousand_median)} SOL.` : ''}`);
  if (real(p.year30, pools.median30)) lines.push(`At the pace of the last 30 epochs one ${token} grows by ${pct(p.year30)} a year${p.place ? `, place ${p.place} of ${pools.ranked}` : ''}.`);
  else if (p.note) lines.push(p.note);
  const out = p.stake_withdraw_fee;
  const takes = [typeof p.fee === 'number' ? (p.fee > 0 ? `The pool keeps ${fee(p.fee)} of the rewards` : 'The pool keeps nothing of the rewards') : '', typeof out === 'number' ? (out > 0 ? `${typeof p.fee === 'number' ? 'takes' : 'The pool takes'} ${fee(out)} when stake leaves` : '') : ''].filter(Boolean);
  if (takes.length) lines.push(`${takes.join(' and ')}.`);
  lines.push(`One ${token} is worth ${p.price.toFixed(4)} SOL in the pool at epoch ${p.epoch}.`);
  return {
    heading: `What did a holder of ${token} earn?`, lines: rates ? [...lines, NO_PROMISE] : lines,
    json: { epoch: p.epoch, token, mint: p.mint || null, price_sol: p.price, year_percent_30_epochs: p.year30 ?? null, place: p.place ?? null, places: pools.ranked ?? null, thousand_sol_since_july_2025: p.thousand ?? null, place_since_july_2025: p.place_all ?? null, places_since_july_2025: pools.ranked_all ?? null, fee_percent: p.fee ?? null, stake_withdraw_fee_percent: out ?? null, note: p.note || null, source: `${DATA}/yields/pools.json` },
  };
}
// (what was earned in one paragraph, what is kept in another)
const RATE = /^(1,000 SOL|At the pace)/;
const paragraphs = (x) => [x.lines.filter((l) => RATE.test(l)), x.lines.filter((l) => !RATE.test(l))].filter((p) => p.length).map((p) => p.join(' '));
export const yieldHtml = (x) => (x ? `<section class="earned"><h2 id="yield">${esc(x.heading)}</h2>${paragraphs(x).map((l) => `<p>${esc(l)}</p>`).join('')}<p class="more"><a href="/yields/">All validators and pool tokens side by side</a></p></section>` : '');
export const yieldMd = (x) => (x ? `\n## ${x.heading}\n\n${paragraphs(x).join('\n\n')}\n\nAll validators and pool tokens side by side: ${HOME}/yields/\n` : '');

// ---- every validator as a dot -------------------------------------------------------

/**
 * What 1,000 SOL have become, a dot for every validator and under the line the
 * tokens of the pools. The dots stand in columns, so the shape shows how many
 * there are; their colour is the highest commission of the whole time.
 */
function field({ dots, tokens, middle }) {
  const sorted = dots.map((d) => d.value).sort((a, b) => a - b);
  const lo = Math.floor(sorted[Math.floor(sorted.length * 0.017)]);
  const hi = Math.ceil(Math.max(sorted.at(-1), ...tokens.map((t) => t.value)) + 0.2);
  const n = Math.max(60, Math.min(110, Math.round((hi - lo) / 0.25)));
  const at = (v) => ((v - lo) / (hi - lo)) * 100;
  const columns = Array.from({ length: n }, () => []);
  dots.filter((d) => d.value >= lo).forEach((d) => columns[Math.min(n - 1, Math.floor(((d.value - lo) / (hi - lo)) * n))].push(d.kind));
  const rows = Math.max(...columns.map((c) => c.length));
  const paths = ['', '', ''];
  columns.forEach((c, x) => c.sort().forEach((kind, y) => { paths[kind] += `M${Math.round(((x + 0.5) / n) * 1000)} ${rows - y - 0.5}h0`; }));
  // Tokens that would cover each other stand one below the other: on a wide page and on a phone.
  const place = (width, size) => {
    const ends = [];
    return tokens.map((t) => { const x = (Math.max(0, at(t.value)) / 100) * width; let r = ends.findIndex((e) => e <= x); if (r < 0) r = ends.push(0) - 1; ends[r] = x + size; return r; });
  };
  tokens.sort((a, b) => a.value - b.value);
  const wide = place(900, 32);
  const phone = place(320, 27);
  const ticks = [];
  for (let v = Math.ceil((lo + 1) / 5) * 5; v < hi - 0.5; v += 5) ticks.push(v);
  const left = sorted.filter((v) => v < lo).length;
  const away = tokens.filter((t) => t.value < lo).map((t) => t.token);
  return `<figure class="field" style="--rows:${rows};--wide:${Math.max(-1, ...wide) + 1};--phone:${Math.max(-1, ...phone) + 1}">
<div class="dots"><svg viewBox="0 0 1000 ${rows}" preserveAspectRatio="none" role="img" aria-label="What 1,000 SOL staked in ${SINCE} are today, a dot for each of ${dots.length} validators"><path class="k0" d="${paths[0]}"/><path class="k1" d="${paths[1]}"/><path class="k2" d="${paths[2]}"/></svg><i class="mid" style="left:${at(middle).toFixed(2)}%"><b>median ${two(middle)}</b></i></div>
<div class="axis" aria-hidden="true">${ticks.map((v) => `<span style="left:${at(v).toFixed(2)}%">${v.toLocaleString('en-US')}</span>`).join('')}</div>
<ul class="tokens">${tokens.map((t, i) => `<li${at(t.value) < 18 ? ' class="start"' : at(t.value) > 82 ? ' class="end"' : ''} style="left:${Math.max(0, at(t.value)).toFixed(2)}%;--w:${wide[i]};--p:${phone[i]}"><a href="${esc(t.href || '#tokens')}" data-say="${esc(`${t.token} ${two(t.value)}`)}" aria-label="${esc(`${t.token}, ${two(t.value)} SOL`)}">${face(t.token, t.logo)}</a></li>`).join('')}</ul>
<figcaption><ul class="keys"><li><i class="k0"></i>0% commission</li><li><i class="k1"></i>up to 5%</li><li><i class="k2"></i>more than 5%</li></ul><p>SOL today for 1,000 SOL staked in ${SINCE}. A dot is a validator, its colour the highest commission since then${tokens.length ? '; under the line are the tokens of the pools' : ''}.${left || away.length ? ` ${[left ? `${left} ${left === 1 ? 'validator' : 'validators'}` : '', away.join(', ')].filter(Boolean).join(' and ')} ${left + away.length === 1 ? 'lies' : 'lie'} further to the left.` : ''}</p></figcaption></figure>`;
}

// ---- the page -------------------------------------------------------------------------

/**
 * latest - yields/latest.json, pools - yields/pools.json, index - validators/index.json;
 * structured, crumbsHtml, sourceBlock, sourceMd are the parts every page has (pages.mjs).
 */
export function yieldsPage({ latest, pools, index, list }, { structured, crumbsHtml, sourceMd }) {
  const { epoch } = latest;
  const names = new Map(index.validators.map((v) => [v.vote, v.name]));
  const net = latest.network['30'];
  const rows = latest.validators.map((r) => Object.fromEntries(latest.fields.map((f, i) => [f, r[i]])));
  const label = (r) => cleanName(names.get(r.vote)) || `${r.vote.slice(0, 8)}...${r.vote.slice(-4)}`;
  const long = rows.filter((r) => r.place_all).sort((a, b) => a.place_all - b.place_all);
  const short = rows.filter((r) => !r.place_all && r.place && real(r.year30, net.median)).sort((a, b) => a.place - b.place);
  const tokens = (pools?.pools || []).filter((p) => p.sol >= pools.ranked_from && (p.thousand || real(p.year30, net.median))).map((p) => ({ ...p, token: (p.symbol || p.name || '').trim(), ...stakerHere(p.group, list) })).filter((p) => p.token)
    .sort((a, b) => (b.thousand || 0) - (a.thousand || 0) || (b.year30 || 0) - (a.year30 || 0));
  const old = tokens.filter((t) => t.place_all);
  const date = latest.ended || list.ts;
  const path = '/yields/';
  const big = [...old].sort((a, b) => b.sol - a.sol).slice(0, 3);
  const said = big.map((t, i) => `${i === big.length - 1 && i ? 'and ' : ''}${two(t.thousand)} in ${t.token}`).join(', ').replace(/, and/, ' and');
  const lead = [
    `At the pace of the last 30 epochs the median Solana validator pays its stakers ${pct(net.median)} a year, with rewards and MEV counted after every commission, and the best tenth starts at ${pct(net.best_tenth)}. Measured on the chain by epoch ${epoch}, for ${rows.length} validators${tokens.length ? ` and ${tokens.length} pool tokens` : ''}.`,
    `1,000 SOL staked in ${SINCE} are ${two(latest.thousand_median)} SOL today with the median validator.${said ? ` In the three largest pool tokens they became ${said}, before a fee for leaving.` : ''} ${NO_PROMISE}`,
  ];
  const title = `Solana staking APY, measured on the chain${BRAND}`;
  const h1 = 'What SOL stakers really earned';
  const description = `The median Solana validator pays ${pct(net.median)} a year. What 1,000 SOL of ${SINCE} are today with ${long.length} validators${old.length ? ` and ${old.length} pool tokens` : ''}, measured by epoch ${epoch}.`;
  const files = [['this page as JSON', `${HOME}/yields.json`, 'application/json'], ['this page as Markdown', `${HOME}/yields.md`, 'text/markdown'], ['every validator (JSON)', `${DATA}/yields/latest.json`, 'application/json'], ['every pool token (JSON)', `${DATA}/yields/pools.json`, 'application/json']];
  const crumbs = [{ name: 'Yields', path }];
  const kind = (r) => (r.commission_max === 0 ? 0 : r.commission_max <= 5 ? 1 : 2);
  const commission = (r) => `${r.commission}%${typeof r.mev_commission === 'number' ? ` / ${bps(r.mev_commission)}` : ''}`;
  const highest = (r) => `${r.commission_max}%`;
  const heads = [{ text: '#', num: 1 }, { text: 'Validator' }, { text: '1,000 SOL are now', num: 1 }, { text: 'A year, 30 epochs', num: 1 }, { text: 'Commission / MEV', num: 1, aside: 1 }, { text: 'Highest', num: 1, aside: 1 }];
  const line = (r) => [String(r.place_all), { html: link(`/validators/${r.vote}/`, label(r)) }, two(r.thousand), real(r.year30, net.median) ? pct(r.year30) : { html: '-', cls: 'quiet' }, commission(r), highest(r)];
  const younger = short.slice(0, 50);
  const placed = new Set([...long, ...short].map((r) => r.vote));
  const others = rows.filter((r) => !placed.has(r.vote)); // (too small or too young for a place: found by name all the same)
  const example = [...big.map((t) => t.href?.split('/')[2]), names.has(OWN) ? OWN : ''].filter(Boolean).join(',');
  const body = () => `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(h1)}</h1></div><a class="go" href="/?tab=validators">Open the live list</a></header><div class="lead">${lead.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
${facts([['Median validator', `${pct(net.median)}`, 'a year, at the pace of 30 epochs'], ['Best tenth', `from ${pct(net.best_tenth)}`, 'a year'], [`1,000 SOL of ${SINCE}`, two(latest.thousand_median), 'SOL with the median validator'], ['Measured', `${rows.length}`, `validators${tokens.length ? ` and ${tokens.length} pool tokens` : ''}`]])}
<section><h2>What 1,000 SOL of ${SINCE} are today</h2>${field({ dots: long.map((r) => ({ value: r.thousand, kind: kind(r) })), tokens: old.map((t) => ({ value: t.thousand, token: t.token, href: t.href, logo: t.logo })), middle: latest.thousand_median })}</section>
<section class="cmp" id="compare" data-src="${DATA}/yields/" data-example="${esc(example)}" hidden><h2>Compare up to four</h2><div class="cmp-find"><input type="search" placeholder="Find a validator or a pool token" aria-label="Find a validator or a pool token to compare" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="cmp-list" autocomplete="off" autocapitalize="off" spellcheck="false"><ul id="cmp-list" role="listbox" hidden></ul></div><p class="cmp-note" aria-live="polite"></p><ol class="cmp-picked"></ol><div class="cmp-out"></div></section>
${tokens.length ? `<section><h2 id="tokens">Which liquid staking token earned most</h2>${table(`Tokens of stake pools with 10,000 SOL or more, epoch ${pools?.epoch || epoch}`, [{ text: '#', num: 1 }, { text: 'Token' }, { text: '1,000 SOL are now', num: 1 }, { text: 'A year, 30 epochs', num: 1 }, { text: 'Kept by the pool', num: 1, aside: 1 }, { text: 'To leave', num: 1, aside: 1 }], tokens.map((t) => [t.place_all ? String(t.place_all) : '', { html: `<span class="who">${face(t.token, t.logo)}<span>${link(t.href, t.token)}<small>${esc(t.name === t.token ? '' : t.name)}</small></span></span>` }, t.thousand ? two(t.thousand) : { html: 'younger', cls: 'quiet' }, real(t.year30, net.median) ? pct(t.year30) : { html: '-', cls: 'quiet' }, typeof t.fee === 'number' ? fee(t.fee) : '', typeof t.stake_withdraw_fee === 'number' ? fee(t.stake_withdraw_fee) : '']))}</section>` : ''}
<section><h2 id="validators">Which validators paid their stakers most</h2>${table(`Validators with stake in every epoch since ${SINCE}, epoch ${epoch}`, heads, long.slice(0, FIRST_ROWS).map(line))}${long.length > FIRST_ROWS ? `<details><summary>Show the other ${long.length - FIRST_ROWS} validators</summary>${table(`Validators ${FIRST_ROWS + 1} to ${long.length}`, heads, long.slice(FIRST_ROWS).map(line))}</details>` : ''}${younger.length ? `<details><summary>Validators that came later, by the rate of the last 30 epochs</summary>${table(`The best ${younger.length} of those that came after ${SINCE}, among all ${latest.ranked} with 10,000 SOL or more`, [{ text: 'Place', num: 1 }, { text: 'Validator' }, { text: 'A year, 30 epochs', num: 1 }, { text: 'Commission / MEV', num: 1, aside: 1 }, { text: 'Highest', num: 1, aside: 1 }], younger.map((r) => [String(r.place), { html: link(`/validators/${r.vote}/`, label(r)) }, pct(r.year30), commission(r), highest(r)]))}</details>` : ''}</section>
<section class="about"><h2>How this is measured</h2><p>Nothing here is a rate that somebody names. For a validator it is what arrived in the stake accounts in every epoch: the inflation reward after commission, the MEV tips after commission and after the part that stays with Jito, and the priority fees that a validator shares. For a token it is the price in the account of its pool, the SOL of the pool divided by its tokens, after the fee of the pool.</p><p>The amounts were compared with untouched stake in our own snapshots of the chain: in 98 percent of 119,117 cases, one validator in one epoch each, the two agree to 0.001 percent. On an exchange a token can cost more or less than its pool gives for it.</p><p>Anybody can check a line: <a href="https://github.com/stakemap-sol/Solana-Stake-Pools-Research/tree/main/tools" rel="noopener">two small tools</a> in the open repository work it out again for one validator or one token. The method in full stands in <a href="https://github.com/stakemap-sol/Solana-Stake-Pools-Research/blob/main/DATA_API.md#yields" rel="noopener">the description of the data</a>.</p><p>Free to use under <a href="https://creativecommons.org/licenses/by/4.0/" rel="license">CC BY 4.0</a>. Please name the source: <cite>Data: StakeMap by CryptoVik, as of epoch ${epoch}</cite>. The same facts: ${files.map(([l, href]) => link(href.replace(HOME, ''), l)).join(', ')}.</p></section>
<script src="/dashboard-assets/compare.js" defer></script>`;
  // (only the form that was asked for is made: every one of them has a line per validator)
  const json = () => ({
    kind: 'yields', url: HOME + path, epoch, date, network: { median_year_percent: net.median, best_tenth_year_percent: net.best_tenth, by_stake_year_percent: net.by_stake, median_thousand_sol: latest.thousand_median },
    tokens: tokens.map((t) => ({ token: t.token, name: t.name, group: t.group, url: t.href ? HOME + t.href : null, logo: t.logo || null, validators: list.byGroup.get(t.group)?.validators ?? null, thousand_sol_since_july_2025: t.thousand ?? null, place: t.place_all ?? null, year_percent_30_epochs: t.year30 ?? null, fee_percent: t.fee ?? null, stake_withdraw_fee_percent: t.stake_withdraw_fee ?? null })),
    validators: [...long, ...short, ...others].map((r) => ({ name: label(r), vote_account: r.vote, stake_sol: r.stake, thousand_sol_since_july_2025: r.thousand ?? null, place: r.place_all ?? null, year_percent_30_epochs: r.year30 ?? null, commission_percent: r.commission, mev_commission_percent: typeof r.mev_commission === 'number' ? r.mev_commission / 100 : null, highest_commission_percent: r.commission_max, highest_mev_commission_percent: typeof r.mev_commission_max === 'number' ? r.mev_commission_max / 100 : null, times_commission_raised: r.raises })),
    summary: lead.join(' '), source: `StakeMap by CryptoVik, ${HOME}`, license: 'CC BY 4.0',
  });
  const md = () => `# ${h1}\n\n${lead.join('\n\n')}\n\n${tokens.length ? `## Which liquid staking token earned most\n\n| # | Token | 1,000 SOL of ${SINCE} are now | A year, 30 epochs | Kept by the pool |\n|---:|---|---:|---:|---:|\n${tokens.map((t) => `| ${t.place_all || ''} | ${t.href ? `[${t.token}](${HOME}${t.href})` : t.token} | ${t.thousand ? two(t.thousand) : 'younger'} | ${real(t.year30, net.median) ? pct(t.year30) : ''} | ${typeof t.fee === 'number' ? fee(t.fee) : ''} |`).join('\n')}\n\n` : ''}## Which validators paid their stakers most\n\n| # | Validator | 1,000 SOL of ${SINCE} are now | A year, 30 epochs | Commission / MEV | Highest |\n|---:|---|---:|---:|---:|---:|\n${long.slice(0, FIRST_ROWS).map((r) => `| ${r.place_all} | [${label(r).replace(/[|[\]]/g, ' ')}](${HOME}/validators/${r.vote}/) | ${two(r.thousand)} | ${real(r.year30, net.median) ? pct(r.year30) : ''} | ${commission(r)} | ${highest(r)} |`).join('\n')}\n\nAll ${rows.length} validators: ${DATA}/yields/latest.json\n${sourceMd({ epoch, url: HOME + path, live: '/?tab=validators' })}`;
  const items = { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Liquid staking tokens by what 1,000 SOL became', numberOfItems: old.length, itemListElement: old.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.token, ...(t.href ? { url: HOME + t.href } : {}) })) };
  return { path, title, description, robots: '', date, files, jsonld: [...structured({ path, name: h1, description, date, crumbs, files }), items], get body() { return body(); }, get json() { return json(); }, get md() { return md(); } };
}
