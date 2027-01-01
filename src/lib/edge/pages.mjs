// The pages of validators and stakers for search engines, AI assistants and
// people who come from them: HTML, JSON and Markdown from the same facts.
// Pure functions: data in, page out. Texts: ../page-texts/page-texts.mjs.

import { cleanName, listTexts, stakerTexts, validatorTexts } from '../page-texts/page-texts.mjs';
import { mayAsk, moveReason, programFacts, programHeading, withinReach } from './programs.mjs';
import { tokenYield, validatorYield, yieldHtml, yieldMd } from './yields.mjs';
import { stakeMoves } from './moves.mjs';
import { locksHere } from './unlocks.mjs';
import {
  DATA, FUNDED, HELD, HOME, START_EPOCH, allPages, bands, categoryTitle, day, esc, face, facts, fmtDate, fmtShare, fmtShort, fmtSol, link, month, monthly, pageOfSlug, programText, programTexts, setupOf, share, signed, stakerHere, stakerOf, table, withStake,
} from './kit.mjs';

const SOURCE = 'StakeMap by CryptoVik';
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const CREATOR = { '@type': 'Organization', name: 'CryptoVik', url: 'https://cryptovik.info/' };
const FIRST_ROWS = 100; // of a long table; the rest unfolds
const lamports = (l) => Math.round(l / 1e7) / 100; // SOL with two decimals, for the JSON twins

// ---- what every page has -----------------------------------------------------

function structured({ path, name, description, date, crumbs, about, files }) {
  const url = HOME + path;
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [{ name: 'StakeMap', path: '/' }, ...crumbs].map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: HOME + c.path })),
    },
    { '@context': 'https://schema.org', '@type': 'WebPage', name, description, url, dateModified: date, inLanguage: 'en', isPartOf: { '@type': 'WebSite', name: 'StakeMap', url: `${HOME}/` }, ...(about ? { about } : {}) },
    {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name,
      description,
      url,
      dateModified: date,
      temporalCoverage: '2025-07/..',
      license: LICENSE,
      isAccessibleForFree: true,
      creator: CREATOR,
      publisher: { '@type': 'Organization', name: 'StakeMap', url: `${HOME}/` },
      isPartOf: { '@type': 'Dataset', name: 'StakeMap dataset: Solana stake by pool and validator', url: 'https://github.com/stakemap-sol/Solana-Stake-Pools-Research', license: LICENSE, creator: CREATOR, description: 'Per-epoch snapshots of stake from Solana stake pools, delegation programs, exchanges, funds, apps and large holders, validator by validator.' },
      distribution: files.map(([label, contentUrl, encodingFormat]) => ({ '@type': 'DataDownload', name: label, contentUrl, encodingFormat })),
    },
  ];
}

const crumbsHtml = (crumbs) => `<nav class="crumbs" aria-label="Breadcrumb"><a href="/">StakeMap</a>${crumbs.map((c, i) => `<span aria-hidden="true">/</span>${i < crumbs.length - 1 ? link(c.path, c.name) : `<b>${esc(c.name)}</b>`}`).join('')}</nav>`;

function sourceBlock({ epoch, date, live, files }) {
  return `<section class="about"><h2>Where the numbers come from</h2><p>Straight from the Solana chain, read through RPC and matched to a public registry of pools and programs. This page shows epoch ${epoch} (${fmtDate(date)}) and is made anew every epoch; ${link(live, 'the live page')} follows the current epoch minute by minute.</p><p>Free to use under <a href="${LICENSE}" rel="license">CC BY 4.0</a>. Please name the source: <cite>Data: ${SOURCE}, as of epoch ${epoch}</cite>. The same facts: ${files
    .map(([label, href]) => link(href.replace(HOME, ''), label))
    .join(', ')}. ${link('/api/', 'All data and its description')}.</p></section>`;
}
const sourceMd = ({ epoch, url, live }) =>
  `\n---\nData: ${SOURCE}, as of epoch ${epoch} - ${url}\nLicense: CC BY 4.0. Live page: ${HOME}${live}. All data: ${HOME}/api/\n`;

/** The parts of every page, for the modules that write pages of their own. */
export const common = { structured, crumbsHtml, sourceBlock, sourceMd };

// ---- moves -------------------------------------------------------------------

const VERBS = { came: 'came with', back: 'came back with', left: 'left with', more: 'added', less: 'took back' };
/** Stake whose lockup has ended counts with the once locked ones from then on, a part of it with the part of the same name: nobody has moved it. */
const lockSide = (g) => (/^(BIG_CURRENT_LOCKED|LOCKED_\w+)$/.test(g) ? 1 : /^(BIG_OLD_ONCE_LOCKED|ONCE_\w+)$/.test(g) ? 2 : 0);
export const isUnlocked = (a, b) => lockSide(a) + lockSide(b) === 3;
/** "Jito Stake Pool added 7,532 SOL" */
export function moveText(m, list) {
  const who = stakerHere(m.name, list).name;
  if (m.type === 'passed' && isUnlocked(m.name, m.to)) return `The lockup of ${fmtSol(m.change)} SOL ended, it stayed active`;
  if (m.type === 'passed') return `${fmtSol(m.change)} SOL of ${who} passed to ${stakerHere(m.to, list).name.replace(/^Stake without/, 'stake without')} and stayed active`;
  return `${who} ${VERBS[m.type]} ${fmtSol(m.change)} SOL`;
}

/** "the Jito Stake Pool" inside a sentence. */
const inline = (g) => g.page?.inline || (g.page?.the ? `the ${g.name}` : g.name);

// ---- a validator ---------------------------------------------------------------

/**
 * shard - validators/<vote>.json; list - stakers/index.json after readStakerList;
 * duplicate - another validator with stake has the same clean name;
 * earned - yields/by-validator/<vote>.json.
 */
export function validatorPage({ shard, list, duplicate = false, programs = null, earned = null, unlocks = null, silent = null, today = new Date().toISOString().slice(0, 10) }) {
  const { vote, identity } = shard;
  const epochs = shard.epochs || [];
  const lastFinal = epochs.at(-1) || null;
  // `current` is the epoch that runs now; without it the last finished epoch
  // speaks, as long as the validator was still in it.
  const now = shard.current || (lastFinal && lastFinal.epoch >= list.epoch - 1 ? lastFinal : null);
  const epoch = now ? now.epoch : list.epoch;
  const date = now?.ts || list.ts;
  const before = [...epochs].reverse().find((e) => e.epoch === epoch - 1) || null;
  const record = now && now !== lastFinal ? [...epochs, now] : epochs;

  const groups = Object.entries(now?.groups || {}).map(([group, g]) => {
    const was = before?.groups?.[group]?.[0] || 0;
    return { group, active: g[0] || 0, activating: g[1] || 0, deactivating: g[2] || 0, change: before ? (g[0] || 0) - was : null, ...stakerHere(group, list) };
  });
  const shown = groups.filter((g) => g.active >= HELD || g.activating >= HELD).sort((a, b) => b.active - a.active);
  const named = shown.filter((g) => g.group !== 'OTHER');
  const other = shown.find((g) => g.group === 'OTHER');
  const mover = named.filter((g) => g.change !== null).sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0];
  const total = now ? now.active - (before?.active ?? now.active) : 0;
  const setup = setupOf(now?.meta);
  const active = now?.active || 0;
  // The age as the live page counts it: the epoch that runs now is in it once the validator has voted.
  const age = typeof now?.age === 'number' ? now.age : typeof shard.validator_age === 'number' ? shard.validator_age : null;

  const texts = validatorTexts({
    name: shard.name, vote, active, activating: now?.activating || 0, rank: now?.stake_rank, validators: shard.validators_count || list.validators, epoch, date,
    stakers: named.map((g) => ({ short: g.page?.short || g.name, inline: inline(g), active: g.active, ...(/^(LOCKED|ONCE)_/.test(g.group) ? { origin: true } : {}) })),
    other: other ? { active: other.active, accounts: now?.groups?.OTHER?.[3] } : null,
    previous: before?.active,
    mover: mover && Math.sign(mover.change) === Math.sign(total) && Math.abs(mover.change) >= Math.abs(total) * 0.5 ? { inline: inline(mover), delta: mover.change } : undefined,
    duplicate, silent, ...setup,
  });
  const { lead } = texts;
  const name = cleanName(shard.name) || `Validator ${vote.slice(0, 8)}...`;
  const path = `/validators/${vote}/`;
  const live = `/?validator=${vote}`;
  const files = [['this page as JSON', `${HOME}/validators/${vote}.json`, 'application/json'], ['this page as Markdown', `${HOME}/validators/${vote}.md`, 'text/markdown'], ['every epoch of this validator (JSON)', `${DATA}/validators/${vote}.json`, 'application/json']];
  if (active > 0) files.push(['stake alerts, what comes and what leaves (Atom feed)', `${DATA}/alerts/${vote}.xml`, 'application/atom+xml']);
  const crumbs = [{ name: 'Validators', path: '/validators/' }, { name, path }];

  // Moves of the whole record, newest first.
  const gone = !shard.current && lastFinal !== null && lastFinal.epoch < list.epoch - 1;
  const plain = record.map((e) => ({ epoch: e.epoch, ts: e.ts, active: e.active, groups: Object.entries(e.groups || {}).map(([k, g]) => ({ name: k, active: g[0] || 0, activating: g[1] || 0, deactivating: g[2] || 0 })) }));
  const moves = stakeMoves(plain, gone, record.length > 0 && record[0].epoch > START_EPOCH);
  const recent = moves.slice(0, 15).map((m) => ({ ...m, why: moveReason(programs, m) }));
  const moveLine = (m) => `${moveText(m, list)}${m.why ? `: ${m.why}` : ''}`;

  // The record in bands: the largest stakers of the whole time, then the rest.
  const sums = new Map();
  record.forEach((e) => Object.entries(e.groups || {}).forEach(([k, g]) => sums.set(k, (sums.get(k) || 0) + (g[0] || 0))));
  const whole = [...sums.values()].reduce((a, b) => a + b, 0) || 1;
  const big = [...sums.keys()].filter((k) => k !== 'OTHER' && sums.get(k) / whole > 0.01).sort((a, b) => sums.get(b) - sums.get(a)).slice(0, 8);
  const value = (e, k) => e.groups?.[k]?.[0] || 0;
  const layers = big.map((k) => ({ key: k, name: stakerOf(k, list).name, values: record.map((e) => value(e, k)) }));
  layers.push({ key: 'OTHER', name: big.length ? 'Everything else' : 'Stake without a known owner', values: record.map((e) => Math.max(0, e.active - big.reduce((s, k) => s + value(e, k), 0))) });
  const chart = record.length > 2 ? bands(`Stake of ${name} by staker, epoch ${record[0].epoch} to ${epoch}`, layers, `Epoch ${record[0].epoch}: ${fmtShort(record[0].active)} SOL`, `Epoch ${record.at(-1).epoch}: ${fmtShort(record.at(-1).active)} SOL`, record.map((e) => e.ts)) : '';
  const months = monthly(record);

  const rules = active || now?.activating ? programFacts(programs, list, epoch, setup.client) : [];
  const names = [...new Set((shard.name_changes || []).map((c) => String(c.name || '').trim()).filter((n) => n && n !== String(shard.name || '').trim() && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(n)))];
  const website = /^https?:\/\//i.test(shard.website || '') ? shard.website : '';
  const gain = active ? validatorYield(earned, name) : null;
  const reach = active ? withinReach(programs, list, epoch) : [];
  const ask = active ? mayAsk(programs, list, epoch) : null;
  const locks = locksHere(unlocks, { vote, name, active, today });

  const body = `${crumbsHtml(crumbs)}
<header class="top">${face(name, shard.icon_url, 'big')}<div><h1>${esc(texts.h1)}</h1><p class="keys-line">Vote account <code>${esc(vote)}</code></p><p class="keys-line">Identity <code>${esc(identity || '')}</code></p></div><a class="go" href="${esc(live)}">Open the live page</a></header>
<div class="lead">${lead.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
${active || now?.activating ? facts([
    ['Active stake', `${fmtSol(active)} SOL`, before ? `${signed(total)} since epoch ${before.epoch}` : ''],
    ['Rank by stake', now?.stake_rank ? `#${now.stake_rank}` : undefined, `of ${shard.validators_count || list.validators}`],
    ['Known stakers', `${named.length}`, other ? `and ${fmtShare(other.active, active)} without a name` : ''],
    ['Commission', setup.commission === undefined ? undefined : `${setup.commission}%`, setup.mevCommission === undefined ? '' : `${setup.mevCommission}% of MEV`],
    ['Client', setup.client ? esc(setup.client) : undefined, setup.version ? `version ${esc(setup.version)}` : ''],
    ['Vote account age', age === null ? undefined : `${shard.validator_age_is_min ? 'at least ' : ''}${age.toLocaleString('en-US')} epochs`],
  ]) : ''}
${shown.length ? `<section><h2>${esc(texts.headings.stakers)}</h2>${table(`Stake of ${name} by staker at epoch ${epoch}`, [{ text: 'Staker' }, { text: 'Active stake, SOL', num: 1 }, { text: 'Share', num: 1 }, { text: before ? `Since ${before.epoch}` : 'Change', num: 1 }], shown.map((g) => [
    { html: `<span class="who">${face(g.name, g.logo)}<span>${link(g.href, g.name)}</span></span>` },
    fmtSol(g.active), esc(share(g.active, active)), g.change === null || Math.abs(g.change) < HELD ? '0' : { html: signed(g.change), cls: g.change > 0 ? 'up' : 'down' },
  ]))}</section>` : ''}
${rules.length ? `<section><h2>${esc(programHeading(name, rules))}</h2><ul class="programs">${rules.map((r) => `<li>${face(r.name, r.logo)}<p>${esc(r.text)}${r.href ? ` ${link(r.href, `All validators of ${r.name === 'The Vault' ? r.name : `the ${r.name}`}`)}.` : ''}</p></li>`).join('')}</ul></section>` : ''}
${reach.length || ask ? `<section><h2 id="reach">How could ${esc(name)} get more stake?</h2>${reach.length ? `<ul class="programs">${reach.map((r) => `<li>${face(r.name, r.logo)}<p><b>${esc(r.sum)}.</b> ${esc(r.text)}</p></li>`).join('')}</ul>` : ''}${ask ? `<p>${ask.say(ask.list.map((x) => `<a href="${esc(x.apply)}" rel="noopener">${esc(x.name)}</a>`))}</p>` : ''}<p class="more">${reach.length ? 'Worked out by the rules of each program from its latest targets, auction or selection, as if nobody else changed anything. ' : ''}<a href="/delegation-programs/">What each program asks for</a></p></section>` : ''}
${locks ? locks.html : ''}
${yieldHtml(gain)}
${recent.length ? `<section><h2>What changed: who came to ${esc(name)} and who left</h2><ol class="moves">${recent.map((m) => `<li class="${m.type === 'passed' ? 'same' : m.up ? 'up' : 'down'}"><time datetime="${esc((m.ts || '').slice(0, 10))}">${m.now ? 'now' : esc(day(m.ts))}</time><span>${esc(moveLine(m))}<small>epoch ${m.until}, ${esc(fmtShort(m.before))} to ${esc(fmtShort(m.after))} SOL</small></span></li>`).join('')}</ol>${moves.length > recent.length ? `<p class="more"><a href="${esc(live)}">All ${moves.length} moves since epoch ${record[0].epoch} on the live page</a></p>` : ''}</section>` : ''}
${record.length > 2 ? `<section><h2>${esc(texts.headings.history)}</h2>${chart}${table(`Active stake of ${name} at the end of every month`, [{ text: 'Month' }, { text: 'Epoch', num: 1 }, { text: 'Active stake, SOL', num: 1 }, { text: 'Change', num: 1 }], months.map((p) => [esc(month(p.ts)), String(p.epoch), fmtSol(p.active), p.change === null ? '' : { html: signed(p.change), cls: p.change > 0 ? 'up' : p.change < 0 ? 'down' : '' }]), 'narrow')}</section>` : ''}
${active ? `<section><h2>How to stake with ${esc(name)}</h2><p>Choose this validator in a Solana wallet that supports native staking and check the vote account: <code>${esc(vote)}</code>.${website ? ` The validator's own site: <a href="${esc(website)}" rel="nofollow noopener">${esc(website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}</a>.` : ''}</p>${names.length ? `<p>Earlier names: ${esc(names.join(', '))}.</p>` : ''}</section>` : names.length ? `<section><h2>Earlier names</h2><p>${esc(names.join(', '))}</p></section>` : ''}
${sourceBlock({ epoch, date, live, files })}`;

  const json = {
    kind: 'validator', url: HOME + path, epoch, date, name: shard.name || null, vote_account: vote, identity: identity || null, earlier_names: names,
    active_stake_sol: lamports(active), rank: now?.stake_rank || null, validators: shard.validators_count || list.validators, change_since_previous_epoch_sol: before && now ? lamports(total) : null,
    commission_percent: setup.commission ?? null, mev_commission_percent: setup.mevCommission ?? null, client: setup.client || null, version: setup.version || null, vote_account_age_epochs: age,
    stakers: shown.map((g) => ({ name: g.name, group: g.group, url: g.href ? HOME + g.href : null, active_sol: lamports(g.active), share_percent: active ? Math.round((g.active / active) * 1e4) / 100 : 0, change_sol: g.change === null ? null : lamports(g.change) })),
    programs: rules.map((r) => r.json),
    ...(reach.length ? { within_reach: reach.map((r) => r.json) } : {}),
    ...(ask ? { may_ask: ask.list } : {}),
    ...(silent ? { does_not_vote: { last_vote_epoch: silent.epoch || null, last_vote_day: silent.day || null } } : {}),
    ...(locks ? { locked_stake: locks.json } : {}),
    ...(gain ? { yield: gain.json } : {}),
    moves: recent.map((m) => ({ date: (m.ts || '').slice(0, 10) || null, epoch: m.until, what: moveText(m, list), why: m.why || null, type: m.type, staker: stakerHere(m.name, list).name, before_sol: lamports(m.before), after_sol: lamports(m.after) })),
    history_by_month: months.map((p) => ({ month: p.ts.slice(0, 7), epoch: p.epoch, active_sol: lamports(p.active) })),
    summary: lead.join(' '), source: `${SOURCE}, ${HOME}`, license: 'CC BY 4.0', full_history: `${DATA}/validators/${vote}.json`,
  };
  const md = `# ${texts.h1}\n\n${lead.join('\n\n')}\n\n- Vote account: ${vote}\n- Identity: ${identity || '-'}\n${website ? `- Site: ${website}\n` : ''}${names.length ? `- Earlier names: ${names.join(', ')}\n` : ''}${
    shown.length ? `\n## ${texts.headings.stakers}, epoch ${epoch}\n\n| Staker | Active stake, SOL | Share | Change |\n|---|---:|---:|---:|\n${shown.map((g) => `| ${g.href ? `[${g.name}](${HOME}${g.href})` : g.name} | ${fmtSol(g.active)} | ${fmtShare(g.active, active)} | ${g.change === null ? '' : signed(g.change)} |`).join('\n')}\n` : ''
  }${rules.length ? `\n## ${programHeading(name, rules)}\n\n${rules.map((r) => `- ${r.text}`).join('\n')}\n` : ''}${reach.length || ask ? `\n## How could ${name} get more stake?\n\n${reach.map((r) => `- ${r.sum}. ${r.text}`).concat(ask ? `- ${ask.say(ask.list.map((x) => `[${x.name}](${x.apply})`))}` : []).join('\n')}\n` : ''}${locks ? locks.md : ''}${yieldMd(gain)}${recent.length ? `\n## What changed\n\n${recent.map((m) => `- ${m.now ? 'Now' : day(m.ts)} (epoch ${m.until}): ${moveLine(m)}`).join('\n')}\n` : ''}${months.length > 1 ? `\n## ${texts.headings.history}\n\n| Month | Epoch | Active stake, SOL |\n|---|---:|---:|\n${months.map((p) => `| ${month(p.ts)} | ${p.epoch} | ${fmtSol(p.active)} |`).join('\n')}\n` : ''}${sourceMd({ epoch, url: HOME + path, live })}`;

  return {
    path, title: texts.title, description: texts.description, robots: active ? '' : 'noindex,follow', date, files,
    jsonld: structured({ path, name: `Stake of ${name}`, description: texts.description, date, crumbs, about: { '@type': 'Thing', name, identifier: vote, description: 'Solana validator', ...(website ? { sameAs: website } : {}) }, files }),
    body, json, md,
  };
}

// ---- a staker: pool, program, exchange, holder ----------------------------------

/** parts - stakers/<GROUP>.json of the page: one, or several for an owner with programs; pools - yields/pools.json. */
export function stakerPage({ page, parts, list, pools = null }) {
  const { epoch, ts: date, network } = parts[0];
  // (an owner with several programs has a page of its own in the live map)
  const live = page.group || page.entity ? `/?pool=${page.group || page.entity}` : '/';
  const path = `/stakers/${page.slug}/`;
  const byVote = new Map();
  parts.forEach((p) => p.validators.forEach(([vote, name, active, activating, deactivating, was]) => {
    const r = byVote.get(vote) || { vote, name, active: 0, activating: 0, deactivating: 0, was: 0 };
    r.active += active; r.activating += activating; r.deactivating += deactivating; r.was += was;
    byVote.set(vote, r);
  }));
  const rows = [...byVote.values()].filter((r) => r.active >= HELD || r.activating >= HELD).sort((a, b) => b.active - a.active);
  const held = rows.filter((r) => r.active >= HELD);
  const active = parts.reduce((s, p) => s + p.active, 0);
  const previous = parts.reduce((s, p) => s + p.previous, 0);
  const joined = held.filter((r) => r.was < HELD);
  const left = parts.length === 1 ? parts[0].left : undefined;
  const label = (r) => cleanName(r.name) || `${r.vote.slice(0, 8)}...${r.vote.slice(-4)}`;
  // Many pools leave about 1 SOL with validators they do not fund, so the middle
  // one is taken among those with 100 SOL or more, if there are at least six.
  const from = held.filter((r) => r.active >= FUNDED);
  const some = from.length >= 6 && from.length < held.length;
  const middle = from.length >= 6 ? from : held;
  const median = middle.length ? middle[Math.floor(middle.length / 2)].active : 0;

  // (a staker that came later says since when it is there)
  const begun = parts.map((p) => [p.history.epochs[0], p.history.ts?.[0]]).filter((x) => x[1]).sort((a, b) => a[0] - b[0])[0];
  const texts = stakerTexts({ page, active, network, epoch, date, since: begun && begun[0] > START_EPOCH ? month(begun[1]) : undefined, validators: held.length, largest: held[0] ? { name: label(held[0]), active: held[0].active } : undefined, median, funded: some ? from.length : undefined, previous, joined: joined.length || undefined, left: left || undefined });
  const row = page.group ? list.byGroup.get(page.group) : null;
  const logo = stakerOf(page.group || page.groups?.[0], list).logo;

  // History: every finished epoch of the parts, then the one that runs now.
  const at = new Map();
  parts.forEach((p) => p.history.epochs.forEach((e, i) => {
    const x = at.get(e) || { epoch: e, ts: p.history.ts?.[i] || null, active: 0, validators: 0 };
    x.active += p.history.active[i]; x.validators += p.history.validators[i];
    at.set(e, x);
  }));
  at.set(epoch, { epoch, ts: date, active, validators: held.length });
  const record = [...at.values()].sort((a, b) => a.epoch - b.epoch);
  const part = (p) => new Map(p.history.epochs.map((e, i) => [e, p.history.active[i]]).concat([[epoch, p.active]]));
  const layers = parts.map((p) => { const m = part(p); return { key: p.group, name: stakerOf(p.group, list).name, values: record.map((r) => m.get(r.epoch) || 0) }; });
  const chart = record.length > 2 ? bands(`Stake of ${page.name}, epoch ${record[0].epoch} to ${epoch}`, layers, `Epoch ${record[0].epoch}: ${fmtShort(record[0].active)} SOL`, `Epoch ${epoch}: ${fmtShort(active)} SOL`, record.map((r) => r.ts)) : '';
  const months = monthly(record);
  const several = parts.length > 1;

  const files = [['this page as JSON', `${HOME}/stakers/${page.slug}.json`, 'application/json'], ['this page as Markdown', `${HOME}/stakers/${page.slug}.md`, 'text/markdown'], ['every pool in every epoch (JSON)', `${DATA}/aggregated-history.json`, 'application/json']];
  const crumbs = [{ name: 'Stakers', path: '/stakers/' }, { name: page.short || page.name, path }];
  // (type L stands for every account with a lockup that runs, its key says nothing)
  const keys = parts.flatMap((p) => p.keys || []).filter(([type]) => type !== 'L');
  const heads = [{ text: '#', num: 1, aside: 1 }, { text: 'Validator' }, { text: 'Active stake, SOL', num: 1 }, { text: 'Share', num: 1 }, { text: `Since ${epoch - 1}`, num: 1 }];
  const lines = rows.map((r, i) => {
    const d = r.active - r.was;
    return [String(i + 1), { html: link(`/validators/${r.vote}/`, label(r)) }, fmtSol(r.active), esc(share(r.active, active)), r.was < HELD ? { html: 'new', cls: 'up' } : Math.abs(d) < HELD ? '0' : { html: signed(d), cls: d > 0 ? 'up' : 'down' }];
  });
  const KIND = { W: 'Withdraw authority', S: 'Stake authority', U: 'Kept the lockup' };
  const how = programText(page.slug);
  const rules = how?.chooses ? howLines(how) : null;
  // A name that StakeMap found on the chain says how it is known, with the
  // public pages where everybody can check it.
  const proofs = page.proofs || [];
  const gain = active ? tokenYield(pools, parts.map((p) => p.group)) : null;

  const body = `${crumbsHtml(crumbs)}
<header class="top">${face(page.name, logo, 'big')}<div><h1>${esc(texts.h1)}</h1>${row ? `<p class="keys-line">${esc(categoryTitle(row.category))}${/^https?:\/\//.test(row.url) ? `, <a href="${esc(row.url)}" rel="noopener">${esc(row.url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''))}</a>` : ''}</p>` : ''}</div><a class="go" href="${esc(live)}">Open the live page</a></header>
<div class="lead">${texts.lead.map((p) => `<p>${esc(p)}</p>`).join('')}${page.known ? `<p class="known"><b>How we know:</b> ${esc(page.known)}${proofs.length ? ` See it on ${proofs.map(([at, url]) => `<a href="${esc(url)}" rel="noopener">${esc(at)}</a>`).join(' and ')}.` : ''}</p>` : ''}${page.trial ? `<p class="known"><b>Try it:</b> <code>${esc(page.trial[0])}</code> ${esc(page.trial[1])}</p>` : ''}</div>
${facts([
    ['Active stake', `${fmtSol(active)} SOL`, `${signed(active - previous)} since epoch ${epoch - 1}`],
    ['Validators', held.length.toLocaleString('en-US'), [joined.length ? `${joined.length} joined` : '', left ? `${left} left` : ''].filter(Boolean).join(', ')],
    ['Median per validator', held.length > 5 ? `${fmtSol(median)} SOL` : undefined, some ? `among ${from.length.toLocaleString('en-US')} with 100 SOL or more` : ''],
    ['Share of all stake', esc(share(active, network))],
  ])}
${several ? `<section><h2>${esc(page.parts?.[1] || `The programs of ${page.the ? 'the ' : ''}${page.name}`)}</h2>${table(`${page.parts?.[0] || 'Programs'} of ${page.name} at epoch ${epoch}`, [{ text: page.parts?.[0] || 'Program' }, { text: 'Active stake, SOL', num: 1 }, { text: 'Share', num: 1 }, { text: 'Validators', num: 1 }], parts.map((p) => { const s = stakerOf(p.group, list); return [{ html: `<span class="who">${face(s.name, s.logo)}<span>${link(s.href, s.name)}</span></span>` }, fmtSol(p.active), esc(share(p.active, active)), String(p.validators.filter((v) => v[2] >= HELD).length)]; }))}</section>` : ''}
${rules ? `<section class="how"><h2 id="how">${esc(texts.headings.rules)}</h2><p>${esc(how.chooses)}</p>${howHtml(rules, how)}<p class="more">Rules read on ${fmtDate(how.checked)}. <a href="/delegation-programs/">All programs that stake with validators, side by side</a></p></section>` : ''}
${yieldHtml(gain)}
${rows.length ? `<section><h2>${esc(texts.headings.validators)}</h2>${table(`Validators with stake from ${page.name} at epoch ${epoch}`, heads, lines.slice(0, FIRST_ROWS))}${lines.length > FIRST_ROWS ? `<details><summary>Show the other ${lines.length - FIRST_ROWS} validators</summary>${table(`Validators ${FIRST_ROWS + 1} to ${lines.length}`, heads, lines.slice(FIRST_ROWS))}</details>` : ''}</section>` : ''}
${record.length > 2 ? `<section><h2>${esc(texts.headings.history)}</h2>${chart}${table(`Active stake of ${page.name} at the end of every month`, [{ text: 'Month' }, { text: 'Epoch', num: 1, aside: several ? 0 : 1 }, { text: 'Active stake, SOL', num: 1 }, ...(several ? [] : [{ text: 'Validators', num: 1 }]), { text: 'Change', num: 1 }], months.map((p) => [esc(month(p.ts)), String(p.epoch), fmtSol(p.active), ...(several ? [] : [String(p.validators)]), p.change === null ? '' : { html: signed(p.change), cls: p.change > 0 ? 'up' : p.change < 0 ? 'down' : '' }]), 'narrow')}</section>` : ''}
${keys.length ? `<section><h2>Keys on the chain</h2><ul class="plain">${keys.slice(0, 12).map(([type, key]) => `<li>${esc(KIND[type] || 'Authority')} <code>${esc(key)}</code></li>`).join('')}</ul>${keys.length > 12 ? `<p>and ${keys.length - 12} more in the registry</p>` : ''}</section>` : ''}
${sourceBlock({ epoch, date, live, files })}`;

  const json = {
    kind: 'staker', url: HOME + path, epoch, date, name: page.name, token: page.token || null, groups: parts.map((p) => p.group), what: page.what, earlier_names: page.former || [],
    ...(page.known ? { how_we_know: page.known, proofs: proofs.map(([at, url]) => ({ at, url })), ...(page.trial ? { try_it: page.trial.join(' ') } : {}) } : {}),
    active_stake_sol: lamports(active), share_of_all_stake_percent: Math.round((active / network) * 1e4) / 100, validators: held.length, validators_from_100_sol: from.length, median_sol: lamports(median), change_since_previous_epoch_sol: lamports(active - previous), joined: joined.map((r) => ({ name: label(r), vote_account: r.vote })), left: left ?? null,
    stake_by_validator: rows.map((r) => ({ name: label(r), vote_account: r.vote, url: `${HOME}/validators/${r.vote}/`, active_sol: lamports(r.active), change_sol: lamports(r.active - r.was) })),
    history_by_month: months.map((p) => ({ month: p.ts.slice(0, 7), epoch: p.epoch, active_sol: lamports(p.active), validators: several ? null : p.validators })),
    ...(rules ? { for_validators: howJson(how) } : {}),
    ...(gain ? { yield: gain.json } : {}),
    summary: texts.lead.join(' '), source: `${SOURCE}, ${HOME}`, license: 'CC BY 4.0',
  };
  const md = `# ${texts.h1}\n\n${texts.lead.join('\n\n')}\n\n${page.known ? `**How we know:** ${page.known}${proofs.length ? ` See it on ${proofs.map(([at, url]) => `[${at}](${url})`).join(' and ')}.` : ''}\n\n` : ''}${page.trial ? `**Try it:** \`${page.trial[0]}\` ${page.trial[1]}\n\n` : ''}${rules ? `## ${texts.headings.rules}\n\n${how.chooses}\n\n${howMd(rules, how)}\n\n` : ''}${gain ? `${yieldMd(gain).trim()}\n\n` : ''}## ${texts.headings.validators}, epoch ${epoch}\n\n| # | Validator | Active stake, SOL | Share | Change |\n|---:|---|---:|---:|---:|\n${rows.map((r, i) => `| ${i + 1} | [${label(r).replace(/[|[\]]/g, ' ')}](${HOME}/validators/${r.vote}/) | ${fmtSol(r.active)} | ${fmtShare(r.active, active)} | ${r.was < HELD ? 'new' : signed(r.active - r.was)} |`).join('\n')}\n${months.length > 1 ? `\n## ${texts.headings.history}\n\n| Month | Epoch | Active stake, SOL |\n|---|---:|---:|\n${months.map((p) => `| ${month(p.ts)} | ${p.epoch} | ${fmtSol(p.active)} |`).join('\n')}\n` : ''}${sourceMd({ epoch, url: HOME + path, live })}`;

  return {
    path, title: texts.title, description: texts.description, robots: active ? '' : 'noindex,follow', date, files, ...(page.main ? { main: `/stakers/${page.main}/` } : {}),
    jsonld: structured({ path, name: `Stake of ${page.name}`, description: texts.description, date, crumbs, about: { '@type': 'Thing', name: page.name, description: page.what, ...(row?.url ? { sameAs: row.url } : {}) }, files }),
    body, json, md,
  };
}

// ---- what a program asks for, and how to get in ---------------------------------------

const OPEN = /^open/;
const howLines = (p) => [['Asks for', p.asks], [OPEN.test(p.status) ? 'How to get in' : 'Now', p.apply]].filter(([, text]) => text);
const howHtml = (lines, p) => `<dl class="how-list">${lines.map(([k, text], i) => `<div><dt>${esc(k)}</dt><dd>${esc(text)}${i === lines.length - 1 && p.link ? ` <a href="${esc(p.link)}" rel="noopener">${OPEN.test(p.status) ? 'Rules and way in' : 'Its page'}</a>` : ''}</dd></div>`).join('')}</dl>`;
const howMd = (lines, p) => `${lines.map(([k, text]) => `- ${k}: ${text}`).join('\n')}${p.link ? `\n- Rules: ${p.link}` : ''}\n- Read on: ${p.checked}`;
const howJson = (p) => ({ status: p.status, asks: p.asks || null, apply: p.apply || null, chooses: p.chooses || null, link: p.link || null, read_on: p.checked });
/** The numbers of the last epoch in words, part by part (programs/offers.json). */
const offerLines = (offers, group) => {
  const o = Object.values(offers?.programs || {}).find((x) => x.group === group);
  return o ? { epoch: o.epoch, lines: (o.offers || []).filter((x) => x.how).map((x) => [x.label, x.how]) } : null;
};

/** How many validators miss the stake of a program by something they could change (programs/reach.json). */
const nearOf = (reach, group) => {
  const x = Object.values(reach?.programs || {}).find((r) => r.group === group);
  if (!x || !(x.validators > 0)) return null;
  const n = x.validators;
  const one = x.one_change || 0;
  return { epoch: x.epoch, validators: n, with_one_change: one, text: `By the data of epoch ${x.epoch}, ${n === 1 ? 'one more validator' : `each of ${n.toLocaleString('en-US')} more validators`} would get stake here after a change of its own${one && n > 1 ? `, and ${one === n ? 'one change is enough for every one of them' : `for ${one.toLocaleString('en-US')} of them one change is enough`}` : ''}.` };
};

/** Every program and pool with published rules, side by side: where a validator can get stake. */
export function programsList({ list, offers = null, reach = null }) {
  const rows = programTexts().map((p) => {
    const page = pageOfSlug(p.slug);
    const parts = page ? (page.groups || [page.group]).map((g) => list.byGroup.get(g)).filter(Boolean) : [];
    if (!page) return null;
    return { p, page, active: parts.reduce((s, r) => s + r.active, 0), previous: parts.reduce((s, r) => s + r.previous, 0), validators: parts.length === 1 ? parts[0].validators : null, funded: parts.length === 1 ? parts[0].funded : null, median: parts.length === 1 ? parts[0].median : null, logo: stakerOf(page.group || page.groups[0], list).logo, now: offerLines(offers, page.group), near: nearOf(reach, page.group) };
  }).filter(Boolean).sort((a, b) => b.active - a.active);
  const alive = rows.filter((r) => r.p.chooses);
  const open = alive.filter((r) => OPEN.test(r.p.status));
  const ended = rows.filter((r) => !r.p.chooses);
  const sum = alive.reduce((s, r) => s + r.active, 0);
  const top = alive[0];
  const last = rows.map((r) => r.p.checked).sort().at(-1);
  const T = listTexts({ epoch: list.epoch, date: list.ts, validators: list.validators, stakers: list.rows.length, network: list.network, programs: { count: alive.length, active: sum, largest: { name: `${top.page.the ? 'the ' : ''}${top.page.name}`, active: top.active, validators: top.validators }, checked: month(last) } }).programs;
  const files = [['this page as JSON', `${HOME}/delegation-programs.json`, 'application/json'], ['this page as Markdown', `${HOME}/delegation-programs.md`, 'text/markdown'], ['what every program gives, in numbers (JSON)', `${DATA}/programs/offers.json`, 'application/json']];
  const crumbs = [{ name: 'Delegation programs', path: T.path }];
  // The middle one of those with 100 SOL or more; the average as long as the list does not hold it.
  const typical = alive.some((r) => r.median);
  const count = (r) => (typical && r.median ? r.funded : r.validators);
  const each = (r) => (typical ? r.median || (r.validators ? r.active / r.validators : 0) : r.validators ? r.active / r.validators : 0);
  const eachHead = typical ? 'Typical amount, SOL' : 'On average, SOL';
  const note = typical ? 'Many pools leave about 1 SOL with validators they do not fund, so a validator counts here from 100 SOL on, and the typical amount is that of the one in the middle. The smallest pools are counted whole.' : '';
  const word = (r) => (OPEN.test(r.p.status) ? (/small/.test(r.p.status) ? 'open, small' : 'open') : r.p.status.replace(' for new stake', ''));
  const way = (r) => `<article class="way" id="${esc(r.page.slug)}"><h3>${face(r.page.name, r.logo)}<span>${link(`/stakers/${r.page.slug}/`, r.page.name)}</span></h3><p class="keys-line">${fmtSol(r.active)} SOL${r.validators ? ` on ${r.validators.toLocaleString('en-US')} ${r.validators === 1 ? 'validator' : 'validators'}` : ''}, ${esc(share(r.active, list.network))} of all stake</p><p>${esc(r.p.chooses)}</p>${howHtml(howLines(r.p), r.p)}${r.near ? `<p class="near"><b>Within reach.</b> ${esc(r.near.text)}</p>` : ''}${
    r.now?.lines.length ? `<details><summary>What it gives now, by the numbers of epoch ${r.now.epoch}</summary><ul class="plain">${r.now.lines.map(([k, text]) => `<li><b>${esc(k)}.</b> ${esc(text)}</li>`).join('')}</ul></details>` : ''}</article>`;
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(T.h1)}</h1></div><a class="go" href="/">Open the live map</a></header><div class="lead"><p>${esc(T.lead)}</p></div>
<section><h2>Where a validator can get stake</h2>${table(`Programs and pools that stake with validators by published rules, epoch ${list.epoch}`, [{ text: 'Program or pool' }, { text: 'Active stake, SOL', num: 1 }, { text: 'Validators', num: 1 }, { text: eachHead, num: 1, aside: 1 }, { text: 'New validators', aside: 1 }], alive.map((r) => [{ html: `<span class="who">${face(r.page.name, r.logo)}<span><a href="#${esc(r.page.slug)}">${esc(r.page.name)}</a>${word(r) === 'open' ? '' : `<small class="on-phone">${esc(word(r) === 'closed' ? 'closed to new validators' : word(r))}</small>`}</span></span>` }, fmtSol(r.active), r.validators === null ? '' : count(r).toLocaleString('en-US'), each(r) ? fmtSol(each(r)) : '', esc(word(r))]))}${note ? `<p class="more">${esc(note)}</p>` : ''}</section>
<section><h2>What each one asks for and how to get in</h2>${alive.some((r) => r.near) ? '<p class="more"><a href="/validators/">Find your validator: its page says what it could change and what each change would bring</a></p>' : ''}<div class="ways">${alive.map(way).join('')}</div></section>
${ended.length ? `<section><h2>Not taking validators any more</h2><ul class="plain">${ended.map((r) => `<li><b>${link(`/stakers/${r.page.slug}/`, r.page.name)}</b>: ${esc(r.p.apply)}</li>`).join('')}</ul></section>` : ''}
${sourceBlock({ epoch: list.epoch, date: list.ts, live: '/', files })}`;
  const item = (r) => ({ name: r.page.name, slug: r.page.slug, url: `${HOME}/stakers/${r.page.slug}/`, active_stake_sol: lamports(r.active), validators: r.validators, validators_from_100_sol: r.funded, median_sol: r.median ? lamports(r.median) : null, average_sol: r.validators ? lamports(r.active / r.validators) : null, ...howJson(r.p), gives_now: r.now?.lines.length ? { epoch: r.now.epoch, parts: Object.fromEntries(r.now.lines) } : null, within_reach: r.near ? { epoch: r.near.epoch, validators: r.near.validators, with_one_change: r.near.with_one_change } : null });
  const json = { kind: 'delegation programs', url: HOME + T.path, epoch: list.epoch, date: list.ts, programs_open: open.length, active_stake_sol: lamports(sum), programs: alive.map(item), ended: ended.map(item), summary: T.lead, source: `${SOURCE}, ${HOME}`, license: 'CC BY 4.0' };
  const md = `# ${T.h1}\n\n${T.lead}\n\n| Program or pool | Active stake, SOL | Validators | ${eachHead} | New validators |\n|---|---:|---:|---:|---|\n${alive.map((r) => `| [${r.page.name}](${HOME}/stakers/${r.page.slug}/) | ${fmtSol(r.active)} | ${count(r) ?? ''} | ${each(r) ? fmtSol(each(r)) : ''} | ${word(r)} |`).join('\n')}\n\n${note ? `${note}\n\n` : ''}${alive.map((r) => `## ${r.page.name}\n\n${r.p.chooses}\n\n${howMd(howLines(r.p), r.p)}${r.near ? `\n- Within reach: ${r.near.text}` : ''}${r.now?.lines.length ? `\n- By the numbers of epoch ${r.now.epoch}:\n${r.now.lines.map(([k, text]) => `  - ${k}: ${text}`).join('\n')}` : ''}\n`).join('\n')}${ended.length ? `\n## Not taking validators any more\n\n${ended.map((r) => `- ${r.page.name}: ${r.p.apply}`).join('\n')}\n` : ''}${sourceMd({ epoch: list.epoch, url: HOME + T.path, live: '/' })}`;
  const items = { '@context': 'https://schema.org', '@type': 'ItemList', name: T.h1, numberOfItems: alive.length, itemListElement: alive.map((r, i) => ({ '@type': 'ListItem', position: i + 1, name: r.page.name, url: `${HOME}/stakers/${r.page.slug}/` })) };
  return { path: T.path, title: T.title, description: T.description, robots: '', date: list.ts, files, jsonld: [...structured({ path: T.path, name: T.h1, description: T.description, date: list.ts, crumbs, files }), items], body, json, md };
}

// ---- the lists --------------------------------------------------------------------

export function validatorsList({ index, list }) {
  const rows = withStake(index).sort((a, b) => b.active_lamports - a.active_lamports);
  const T = listTexts({ epoch: list.epoch, date: list.ts, validators: rows.length, stakers: list.rows.length, network: list.network }).validators;
  const files = [['the index of validators (JSON)', `${DATA}/validators/index.json`, 'application/json']];
  const crumbs = [{ name: 'Validators', path: T.path }];
  const label = (v) => cleanName(v.name) || `${v.vote.slice(0, 8)}...${v.vote.slice(-4)}`;
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(T.h1)}</h1></div><a class="go" href="/?tab=validators">Open the live list</a></header><div class="lead"><p>${esc(T.lead)}</p></div>
<section><h2>All validators by stake, epoch ${list.epoch}</h2>${table(`Solana validators by active stake at epoch ${list.epoch}`, [{ text: '#', num: 1 }, { text: 'Validator' }, { text: 'Active stake, SOL', num: 1 }, { text: 'Share', num: 1 }], rows.map((v, i) => [String(i + 1), { html: link(`/validators/${v.vote}/`, label(v)) }, fmtSol(v.active_lamports), esc(share(v.active_lamports, list.network))]))}</section>
${sourceBlock({ epoch: list.epoch, date: list.ts, live: '/?tab=validators', files })}`;
  return { path: T.path, title: T.title, description: T.description, robots: '', date: list.ts, files: [], jsonld: structured({ path: T.path, name: T.h1, description: T.description, date: list.ts, crumbs, files }), body };
}

export function stakersList({ list }) {
  const known = allPages().map((page) => {
    const groups = page.groups || [page.group];
    const rows = groups.map((g) => list.byGroup.get(g)).filter(Boolean);
    return { page, active: rows.reduce((s, r) => s + r.active, 0), validators: page.groups ? null : rows[0]?.validators || 0, category: rows[0]?.category || 'OTHER', logo: stakerOf(groups[0], list).logo };
  }).filter((x) => x.active > 0);
  const T = listTexts({ epoch: list.epoch, date: list.ts, validators: list.validators, stakers: known.filter((x) => x.page.group).length, network: list.network }).stakers;
  const files = [['the list of stakers (JSON)', `${DATA}/stakers/index.json`, 'application/json'], ['the registry (CSV)', 'https://data.stakemap.info/v1/registry/stakepools_list.csv', 'text/csv']];
  const crumbs = [{ name: 'Stakers', path: T.path }];
  const by = new Map();
  known.forEach((x) => { if (!by.has(x.category)) by.set(x.category, []); by.get(x.category).push(x); });
  const sections = [...by.entries()].map(([k, xs]) => [k, xs.sort((a, b) => b.active - a.active), xs.filter((x) => x.page.group).reduce((s, x) => s + x.active, 0)]).sort((a, b) => b[2] - a[2]);
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(T.h1)}</h1></div><a class="go" href="/">Open the live map</a></header><div class="lead"><p>${esc(T.lead)}</p>${programTexts().length ? '<p><a href="/delegation-programs/">What the delegation programs and pools ask validators for</a></p>' : ''}</div>
${sections.map(([k, xs, sum]) => `<section><h2>${esc(categoryTitle(k))}</h2>${table(`${categoryTitle(k)}: ${fmtSol(sum)} SOL at epoch ${list.epoch}`, [{ text: 'Name' }, { text: 'Token', aside: 1 }, { text: 'Active stake, SOL', num: 1 }, { text: 'Share of all stake', num: 1 }, { text: 'Validators', num: 1 }], xs.map((x) => [{ html: `<span class="who">${face(x.page.name, x.logo)}<span>${link(`/stakers/${x.page.slug}/`, x.page.name)}</span></span>` }, esc(x.page.token || ''), fmtSol(x.active), esc(share(x.active, list.network)), x.validators === null ? '' : String(x.validators)]))}</section>`).join('\n')}
${sourceBlock({ epoch: list.epoch, date: list.ts, live: '/', files })}`;
  return { path: T.path, title: T.title, description: T.description, robots: '', date: list.ts, files: [], jsonld: structured({ path: T.path, name: T.h1, description: T.description, date: list.ts, crumbs, files }), body };
}

// ---- the home page in words --------------------------------------------------------

/** What the map shows, as text and plain links under the app: the app itself is drawn by a script. */
export function homeFacts({ list, news = '', yields = false, idle = '' }) {
  const top = allPages()
    .filter((p) => p.group && list.byGroup.get(p.group))
    .map((p) => ({ page: p, ...list.byGroup.get(p.group) }))
    .sort((a, b) => b.active - a.active)
    .slice(0, 10);
  return `<section class="home-facts container" aria-label="The map in words"><h2>The map in words</h2><p>At epoch ${list.epoch} (${fmtDate(list.ts)}) ${list.validators.toLocaleString('en-US')} Solana validators hold ${fmtSol(list.network)} SOL of active stake. StakeMap shows who gave it to them: stake pools, delegation programs, exchanges, funds, apps and large holders, epoch by epoch since July 2025.${idle ? ` ${esc(idle)}` : ''}</p><p>The largest known stakers:</p><ol>${top
    .map((x) => `<li><a href="/stakers/${x.page.slug}/">${esc(x.page.name)}</a>, ${fmtSol(x.active)} SOL with ${x.validators.toLocaleString('en-US')} ${x.validators === 1 ? 'validator' : 'validators'}</li>`)
    .join('')}</ol>${news}<p><a href="/stakers/">All stake pools and delegation programs</a>, <a href="/validators/">all validators</a>, <a href="/delegation-programs/">where a validator can get stake</a>, ${yields ? '<a href="/yields/">what stakers earned</a>, <a href="/wallet/">where a wallet stakes</a>, ' : ''}<a href="/unlocks/">when locked stake opens</a>, <a href="/api/">the open data</a>.</p></section>`;
}
