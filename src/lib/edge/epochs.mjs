// /epochs/ and /epochs/<n>/: what changed in the stake of Solana in an epoch and
// why, for search engines, AI assistants and people who read. The story is
// written by the server when the epoch is over (digest/ of the data API); these
// pages give it an address, its tables and its neighbours.

import { cleanName } from '../page-texts/page-texts.mjs';
import { DATA, HOME, day, esc, face, facts, fmtDate, fmtShort, fmtSol, link, signed, stakerHere, table } from './kit.mjs';

const BRAND = ' | StakeMap';
const FEED = `${DATA}/digest/epochs.xml`;
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
/** "Epoch 1125: the Solana Foundation is down by 1.2M SOL" without its number. */
const rest = (title) => { const t = title.replace(/^[^:]{3,40}: /, ''); return t[0].toUpperCase() + t.slice(1); };
const key = (vote) => `${vote.slice(0, 8)}...${vote.slice(-4)}`;
const CAME = { came: 'new', back: 'came back', more: 'more' };
const LEFT = { left: 'all of it', less: 'a part', gone: 'all of it' };

function about(epoch, date, files) {
  return `<section class="about"><h2>Where the numbers come from</h2><p>Straight from the Solana chain, read through RPC in every epoch and matched to a public registry of pools and programs. The reasons come from the rules and the records of the programs themselves. This page was written when the epoch was over and does not change any more.</p><p>Free to use under <a href="${LICENSE}" rel="license">CC BY 4.0</a>. Please name the source: <cite>Data: StakeMap by CryptoVik, epoch ${epoch} (${fmtDate(date)})</cite>. The same facts: ${files.map(([label, href]) => link(href.replace(HOME, ''), label)).join(', ')}. ${link('/api/', 'All data and its description')}.</p></section>`;
}

// (a search result shows about 165 characters: the longest ending that fits)
const fit = (text, ...ends) => { const end = ends.find((x) => text.length + x.length + 1 <= 165); return `${text}${end || ''}.`; };

/** One epoch: story - digest/<n>.json, index - digest/index.json. */
export function epochPage({ story, index, list }, { structured, crumbsHtml, sourceMd }) {
  const { epoch, ended: date, network } = story;
  const path = `/epochs/${epoch}/`;
  const all = index?.epochs || [];
  const near = (n) => all.find((e) => e.epoch === n);
  const files = [['this page as JSON', `${HOME}/epochs/${epoch}.json`, 'application/json'], ['this page as Markdown', `${HOME}/epochs/${epoch}.md`, 'text/markdown'], ['the feed of all epochs (Atom)', FEED, 'application/atom+xml']];
  const crumbs = [{ name: 'Epochs', path: '/epochs/' }, { name: `Epoch ${epoch}`, path }];
  const title = `Solana epoch ${epoch}: what changed in stake${BRAND}`;
  const head = rest(story.title);
  const description = fit(`Epoch ${epoch} of Solana, ended ${day(date)}: ${head}. ${fmtShort(network.active)} SOL staked with ${network.validators} validators`, ', every large move with its reason', ', every move with its reason', ', and why');
  const [first, ...more] = story.text;
  const who = (m) => cleanName(m.validator) || key(m.vote);
  const staker = (g) => stakerHere(g.group, list);
  const came = story.moves.filter((m) => m.change > 0);
  const left = story.moves.filter((m) => m.change < 0);
  const lines = (moves, words) => moves.map((m) => { const s = staker(m); return [{ html: link(`/validators/${m.vote}/`, who(m)) }, { html: `<span class="who">${face(s.name, s.logo)}<span>${link(s.href, s.name)}</span></span>` }, { html: signed(m.change), cls: m.change > 0 ? 'up' : 'down' }, esc(m.why || words[m.type] || '')]; });
  const heads = [{ text: 'Validator' }, { text: 'From' }, { text: 'Stake, SOL', num: 1 }, { text: 'Why', aside: 1 }];
  const rate = typeof network.median_rate === 'number' && network.median_rate > 0 ? `${(network.median_rate / 1e7).toFixed(4)}%` : undefined;
  const pager = `<nav class="pager" aria-label="Other epochs">${near(epoch - 1) ? link(`/epochs/${epoch - 1}/`, `Epoch ${epoch - 1}`) : '<span></span>'}${link('/epochs/', 'All epochs')}${near(epoch + 1) ? link(`/epochs/${epoch + 1}/`, `Epoch ${epoch + 1}`) : '<span></span>'}</nav>`;
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><p class="keys-line">Epoch ${epoch} of Solana, ended ${fmtDate(date)}</p><h1>${esc(head)}</h1></div><a class="go" href="/?epoch=${epoch}">Open this epoch on the map</a></header>
<div class="lead"><p>${esc(first)}</p></div><ul class="story">${more.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
${facts([['Active stake', `${fmtShort(network.active)} SOL`, `in epoch ${epoch}`], ['From the next epoch', `${signed(network.change).replace(/^([+-]?)(.*)$/, (_, s) => s + fmtShort(Math.abs(network.change)))} SOL`, `${fmtShort(network.next)} SOL in epoch ${epoch + 1}`], ['Validators', `${network.validators}`, 'with stake'], ['Median earned', rate, 'in this epoch, MEV included']])}
${story.groups?.length ? `<section><h2>Who staked more and who took stake back</h2>${table(`Stake by staker, epoch ${epoch} and what was ordered in it`, [{ text: 'Staker' }, { text: `Epoch ${epoch}, SOL`, num: 1, aside: 1 }, { text: `From epoch ${epoch + 1}, SOL`, num: 1 }, { text: 'Change', num: 1 }], [...story.groups].sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).map((g) => { const s = staker(g); return [{ html: `<span class="who">${face(s.name, s.logo)}<span>${link(s.href, s.name)}</span></span>` }, fmtSol(g.before), fmtSol(g.after), { html: signed(g.change), cls: g.change > 0 ? 'up' : 'down' }]; }))}</section>` : ''}
${came.length ? `<section><h2>Validators that got stake</h2>${table(`The largest arrivals ordered in epoch ${epoch}`, heads, lines(came, CAME))}</section>` : ''}
${left.length ? `<section><h2>Validators that lost stake</h2>${table(`The largest withdrawals ordered in epoch ${epoch}`, heads, lines(left, LEFT))}</section>` : ''}
${pager}
${about(epoch, date, files)}`;
  const json = { kind: 'epoch', url: HOME + path, epoch, date, title: story.title, story: story.text, active_stake_sol: Math.round(network.active / 1e9), next_epoch_stake_sol: Math.round(network.next / 1e9), validators: network.validators,
    stakers: (story.groups || []).map((g) => ({ name: staker(g).name, group: g.group, change_sol: Math.round(g.change / 1e9) })), moves: story.moves.map((m) => ({ validator: who(m), vote_account: m.vote, staker: staker(m).name, change_sol: Math.round(m.change / 1e9), why: m.why || null })),
    full: `${DATA}/digest/${epoch}.json`, source: `StakeMap by CryptoVik, ${HOME}`, license: 'CC BY 4.0' };
  const md = `# ${story.title}\n\n${first}\n\n${more.map((t) => `- ${t}`).join('\n')}\n\n## The largest moves\n\n| Validator | From | Stake, SOL | Why |\n|---|---|---:|---|\n${story.moves.map((m) => `| [${who(m).replace(/[|[\]]/g, ' ')}](${HOME}/validators/${m.vote}/) | ${staker(m).name} | ${signed(m.change)} | ${m.why || ''} |`).join('\n')}\n${sourceMd({ epoch, url: HOME + path, live: `/?epoch=${epoch}` })}`;
  return { path, title, description, robots: '', date, files, jsonld: [...structured({ path, name: story.title, description, date, crumbs, files }), { '@context': 'https://schema.org', '@type': 'Article', headline: story.title.slice(0, 110), datePublished: date, dateModified: date, inLanguage: 'en', url: HOME + path, author: { '@type': 'Organization', name: 'CryptoVik', url: 'https://cryptovik.info/' }, publisher: { '@type': 'Organization', name: 'StakeMap', url: `${HOME}/` } }], body, json, md };
}

const LENGTH = 'How long is a Solana epoch?';
const NUMBERS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const clock = (ms) => { const d = new Date(ms); return { day: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }), time: `${d.toISOString().slice(11, 16)} UTC` }; };
/** How long an epoch takes, by the ends of the last ten, and when the one that runs began and will end. */
export function epochLength(epochs, now = Date.now()) {
  const all = epochs.filter((e) => Date.parse(e.ended) > 0).sort((a, b) => b.epoch - a.epoch).slice(0, 11);
  const n = all.length > 1 ? all[0].epoch - all[all.length - 1].epoch : 0;
  if (n < 3) return null;
  const from = Date.parse(all[0].ended);
  const ms = (from - Date.parse(all[all.length - 1].ended)) / n;
  const hours = Math.round(ms / 36e5);
  if (!(hours > 0 && hours < 100)) return null;
  const began = clock(Math.round(from / 6e4) * 6e4);
  const end = Math.round((from + ms) / 6e5) * 6e5;
  const ends = clock(end);
  const text = `About ${hours} hours now, measured over the last ${NUMBERS[n] || n} epochs. Until August 2026 it was about two days: the slots have become shorter since. Epoch ${all[0].epoch + 1} began on ${began.day} at ${began.time}${end > now ? ` and ends around ${ends.day}, ${ends.time}` : ''}.`;
  return { hours, exact: Math.round(ms / 36e4) / 10, running: all[0].epoch + 1, began: new Date(from).toISOString(), ends: new Date(end).toISOString(), text };
}

/** All of them, the newest first; week - digest/week.json. */
export function epochsList({ index, week = null, now = Date.now() }, { structured, crumbsHtml, sourceMd }) {
  const all = [...index.epochs].sort((a, b) => b.epoch - a.epoch);
  const top = all[0];
  const path = '/epochs/';
  const h1 = 'Solana stake, epoch by epoch';
  const title = `${h1}${BRAND}`;
  const newest = `epoch ${top.epoch}, ended ${day(top.ended)}: ${rest(top.title)}`;
  const long = epochLength(index.epochs, now);
  const opens = long ? `A Solana epoch takes about ${long.hours} hours now. ` : '';
  const description = [`${opens}Who staked more, who took stake back and why, a page for every epoch. The newest: ${newest}.`, `${opens}Who staked more, who took stake back and why, a page for every epoch, the newest is epoch ${top.epoch}.`].find((x) => x.length <= 165) || `${opens}Who staked more on Solana, who took stake back and why, a page for every epoch.`;
  const files = [['this page as Markdown', `${HOME}/epochs.md`, 'text/markdown'], ['the feed of all epochs (Atom)', FEED, 'application/atom+xml'], ['the list as JSON', `${DATA}/digest/index.json`, 'application/json']];
  const crumbs = [{ name: 'Epochs', path }];
  const lead = 'When an epoch of Solana is over, StakeMap writes down who staked more, who took stake back and why: the pools, the delegation programs, the exchanges and the large holders, validator by validator.';
  const row = (e) => `<li><a href="/epochs/${e.epoch}/"><time datetime="${esc((e.ended || '').slice(0, 10))}">Epoch ${e.epoch}<small>${esc(day(e.ended))}</small></time><span>${esc(rest(e.title))}</span></a></li>`;
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(h1)}</h1></div><a class="go" href="/?tab=timeline">Open the live timeline</a></header><div class="lead"><p>${esc(lead)}</p><p><a href="${FEED}">The feed</a> brings every new one to a reader, to Slack or to Discord.</p></div>
${long ? `<section><h2>${LENGTH}</h2><p>${esc(long.text)}</p></section>` : ''}
${week ? `<section><h2>${esc(week.title)}</h2><ul class="story">${week.text.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}
<section><h2>Every epoch</h2><ol class="epochs">${all.map(row).join('')}</ol></section>
${about(top.epoch, top.ended, files)}`;
  const md = `# ${h1}\n\n${lead}\n\n${long ? `## ${LENGTH}\n\n${long.text}\n\n` : ''}${week ? `## ${week.title}\n\n${week.text.map((t) => `- ${t}`).join('\n')}\n\n` : ''}## Every epoch\n\n${all.map((e) => `- [Epoch ${e.epoch}](${HOME}/epochs/${e.epoch}/), ${day(e.ended)}: ${rest(e.title)}`).join('\n')}\n${sourceMd({ epoch: top.epoch, url: HOME + path, live: '/?tab=timeline' })}`;
  return { path, title, description, robots: '', date: top.ended, files, jsonld: structured({ path, name: h1, description, date: top.ended, crumbs, files }), body, json: { kind: 'epochs', url: HOME + path, ...(long ? { epoch_hours: long.exact, running_epoch: { epoch: long.running, began: long.began, expected_end: long.ends } } : {}), epochs: all.map((e) => ({ ...e, url: `${HOME}/epochs/${e.epoch}/` })) }, md };
}

/** The newest stories as links under the app, with the feed for its head. */
export function newestStories(index) {
  const all = [...(index?.epochs || [])].sort((a, b) => b.epoch - a.epoch).slice(0, 3);
  return all.length ? { html: `<p>What changed last: ${all.map((e) => `<a href="/epochs/${e.epoch}/">${esc(e.title)}</a>`).join(', ')}. <a href="/epochs/">All epochs</a></p>`, head: `<link rel="alternate" type="application/atom+xml" href="${FEED}" title="Solana stake, epoch by epoch">` } : { html: '', head: '' };
}
