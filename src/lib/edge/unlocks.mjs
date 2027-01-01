// /unlocks/: when the locked stake of Solana opens, month by month and day by
// day, with the validators it lies with, and the same as a calendar to
// subscribe to (/unlocks.ics). Read from every stake account of the network
// (unlocks.json of the data API), not from announcements.

import { MONTHS, cleanName } from '../page-texts/page-texts.mjs';
import { DATA, HOME, esc, facts, fmtDate, fmtShort, fmtSol, link, share, table } from './kit.mjs';

const BRAND = ' | StakeMap';
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const dayWords = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const monthWords = (iso) => { const [y, m] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
const count = (n, one) => `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`;
const REST = 'On its date a lockup only ends: the SOL stays staked until its owner decides otherwise.';

/** Dates that have passed since the file was read are history. */
const ahead = (u, today) => u.days.filter((d) => d.date >= today);

export function unlocksPage({ unlocks, index, list, today }, { structured, crumbsHtml, sourceMd }) {
  const days = ahead(unlocks, today);
  const months = unlocks.months.map((m) => ({ ...m, days: days.filter((d) => d.date.startsWith(m.month)) })).filter((m) => m.days.length);
  const names = new Map(index.validators.map((v) => [v.vote, v.name]));
  const sum = days.reduce((s, d) => s + d.lamports, 0);
  const next = days[0];
  const last = days.at(-1);
  const { epoch, read_at: date } = unlocks;
  const path = '/unlocks/';
  const h1 = 'Solana unlock calendar';
  const title = `${h1}: locked stake by date${BRAND}`;
  const holders = Object.entries(unlocks.validators).map(([vote, dates]) => { const left = dates.filter(([d]) => d >= today); return { vote, name: cleanName(names.get(vote)) || `${vote.slice(0, 8)}...${vote.slice(-4)}`, lamports: left.reduce((s, [, l]) => s + l, 0), next: left[0] }; }).filter((h) => h.lamports > 0).sort((a, b) => b.lamports - a.lamports);
  const lead = next
    ? [`${fmtSol(sum)} SOL are still locked in stake accounts with ${count(holders.length, 'validator')}, ${share(sum, list.network)} of all stake on Solana (epoch ${epoch}, ${fmtDate(date)}). The next part opens on ${dayWords(next.date)}: ${fmtSol(next.lamports)} SOL in ${count(next.accounts, 'account')}. The last one opens on ${dayWords(last.date)}.`, `${REST} The owners of these accounts are not public.`]
    : ['No stake account of Solana has a lockup with a date ahead of it.'];
  const description = next ? `${fmtShort(sum)} SOL are still locked in Solana stake accounts. The next ${fmtShort(next.lamports)} SOL open on ${dayWords(next.date)}. Every date and amount until ${monthWords(last.date)}, read from the chain.` : 'When the locked stake of Solana opens, read from every stake account of the network and not from announcements. No date is ahead right now.';
  const files = [['this page as JSON', `${HOME}/unlocks.json`, 'application/json'], ['this page as Markdown', `${HOME}/unlocks.md`, 'text/markdown'], ['a calendar to subscribe to (iCalendar)', `${HOME}/unlocks.ics`, 'text/calendar'], ['the same with every validator (JSON)', `${DATA}/unlocks.json`, 'application/json']];
  const crumbs = [{ name: 'Unlocks', path }];
  const top = Math.max(1, ...months.map((m) => m.lamports));
  const years = new Map();
  days.forEach((d) => years.set(d.date.slice(0, 4), (years.get(d.date.slice(0, 4)) || 0) + d.lamports));
  // A bar for every month, the days of the month stacked in it.
  const chart = months.length > 1 ? `<figure class="unlock"><div style="--n:${months.length}">${months.map((m) => `<a href="#m${m.month}" style="--h:${(m.lamports / top).toFixed(3)}" aria-label="${esc(`${monthWords(m.month)}: ${fmtSol(m.lamports)} SOL`)}"><b>${esc(fmtShort(m.lamports))}</b><i>${m.days.map((d) => `<u style="flex-grow:${Math.max(1, Math.round(d.lamports / 1e12))}"></u>`).join('')}</i><small>${MONTHS[Number(m.month.slice(5)) - 1].slice(0, 3)}${m === months[0] || m.month.endsWith('-01') ? `<br>${m.month.slice(0, 4)}` : ''}</small></a>`).join('')}</div><figcaption>SOL whose lockup ends in the month, one block for every day.</figcaption></figure>` : '';
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(h1)}</h1></div><a class="go" href="/?pool=BIG_CURRENT_LOCKED">Open it on the map</a></header><div class="lead">${lead.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
${next ? facts([['Still locked', `${fmtShort(sum)} SOL`, `${esc(share(sum, list.network))} of all stake`], ['Next', `${fmtShort(next.lamports)} SOL`, esc(dayWords(next.date))], ...[...years].slice(0, 2).map(([y, l]) => [`In ${y}`, `${fmtShort(l)} SOL`, count(days.filter((d) => d.date.startsWith(y)).length, 'date')])]) : ''}
${chart ? `<section><h2>The unlock schedule, month by month</h2>${chart}<p class="more"><a href="webcal://stakemap.info/unlocks.ics">Add these dates to your calendar</a>, it follows every change.</p></section>` : ''}
${days.length ? `<section><h2>Every date</h2>${table(`Lockups of stake accounts that end from ${dayWords(next.date)} on`, [{ text: 'Date' }, { text: 'SOL', num: 1 }, { text: 'Of all stake', num: 1, aside: 1 }, { text: 'Accounts', num: 1 }, { text: 'Validators', num: 1, aside: 1 }], days.map((d, i) => [{ html: `<span${i === 0 || days[i - 1].date.slice(0, 7) !== d.date.slice(0, 7) ? ` id="m${d.date.slice(0, 7)}"` : ''}>${esc(dayWords(d.date))}</span>` }, fmtSol(d.lamports), esc(share(d.lamports, list.network)), String(d.accounts), String(d.validators)]))}</section>
<section><h2>Which validators hold the locked stake</h2>${table(`Validators with locked stake, epoch ${epoch}`, [{ text: 'Validator' }, { text: 'Still locked, SOL', num: 1 }, { text: 'Next date', num: 1 }], holders.map((h) => [{ html: link(`/validators/${h.vote}/`, h.name) }, fmtSol(h.lamports), esc(dayWords(h.next[0]))]))}</section>` : ''}
<section class="about"><h2>Where the dates come from</h2><p>A stake account on Solana can carry a lockup: until its date nobody can withdraw the SOL, but it can be staked and earns like any other stake. These are the lockups of all stake accounts of the network, read from the chain at epoch ${epoch} (${fmtDate(date)}) and read again every day. No announcement is used, and nothing here says that anybody will sell.</p><p>Free to use under <a href="${LICENSE}" rel="license">CC BY 4.0</a>. Please name the source: <cite>Data: StakeMap by CryptoVik, as of epoch ${epoch}</cite>. The same facts: ${files.map(([l, href]) => link(href.replace(HOME, ''), l)).join(', ')}.</p></section>`;
  const sol = (l) => Math.round(l / 1e9);
  const json = { kind: 'unlocks', url: HOME + path, epoch, date, still_locked_sol: sol(sum), next: next ? { date: next.date, sol: sol(next.lamports), accounts: next.accounts } : null, days: days.map((d) => ({ date: d.date, sol: sol(d.lamports), accounts: d.accounts, validators: d.validators })), validators: holders.map((h) => ({ name: h.name, vote_account: h.vote, sol: sol(h.lamports), next: h.next[0] })), summary: lead.join(' '), calendar: `${HOME}/unlocks.ics`, source: `StakeMap by CryptoVik, ${HOME}`, license: 'CC BY 4.0' };
  const md = `# ${h1}\n\n${lead.join('\n\n')}\n\n| Date | SOL | Accounts |\n|---|---:|---:|\n${days.map((d) => `| ${dayWords(d.date)} | ${fmtSol(d.lamports)} | ${d.accounts} |`).join('\n')}\n\n## Which validators hold the locked stake\n\n${holders.map((h) => `- [${h.name.replace(/[|[\]]/g, ' ')}](${HOME}/validators/${h.vote}/): ${fmtSol(h.lamports)} SOL, next on ${dayWords(h.next[0])}`).join('\n')}\n\nCalendar: ${HOME}/unlocks.ics\n${sourceMd({ epoch, url: HOME + path, live: '/?pool=BIG_CURRENT_LOCKED' })}`;
  return { path, title, description, robots: '', date, files, jsonld: structured({ path, name: h1, description, date, crumbs, files }), body, json, md };
}

// (where such a stake comes from and what became of it before: the same words as on the live page, RM_LOCK_WORDS of the app)
const FROM = {
  LOCKED_FTX_2021: 'Sold to FTX and Alameda in 2021, it does not belong to them any more. Of what opened in 2025 and 2026, 93% left within a week.',
  LOCKED_FTX_2020: 'Sold to Alameda in 2020, it lies with the estate of FTX, which took back every part before by the day after.',
};
/** The stake of one validator that is under a lockup, for its own page: how much, the days on which it opens, what the next one is. */
export function locksHere(unlocks, { vote, name, active, today }) {
  const rows = Object.entries(unlocks?.by_group || {}).flatMap(([group, by]) => (by[vote] || []).map(([date, lamports]) => ({ group, date, lamports }))).filter((d) => d.date >= today && d.lamports >= 1e11);
  if (!rows.length || !(active > 0)) return null;
  const days = new Map();
  rows.sort((a, b) => a.date.localeCompare(b.date) || b.lamports - a.lamports).forEach((d) => { const x = days.get(d.date) || { date: d.date, lamports: 0, groups: [] }; x.lamports += d.lamports; x.groups.push(d.group); days.set(d.date, x); });
  const list = [...days.values()], next = list[0], last = list.at(-1), sum = rows.reduce((s, d) => s + d.lamports, 0);
  const from = FROM[next.groups[0]] || '';
  const text = `${fmtSol(sum)} SOL with ${name} are under a lockup, ${share(sum, active)} of its stake. ${list.length > 1 ? `The next part opens on ${dayWords(next.date)}: ${fmtSol(next.lamports)} SOL, ${share(next.lamports, active)} of its stake.` : `It opens on ${dayWords(next.date)}.`} From then on its owner can take it, nothing leaves by itself.${from ? ` ${from}` : ''}${list.length > 2 ? ` The last part opens in ${monthWords(last.date)}.` : ''}`;
  const title = `When does the locked stake with ${name} open?`;
  const first = list.slice(0, 6);
  const sol = (l) => Math.round(l / 1e9);
  return {
    html: `<section><h2 id="unlocks">${esc(title)}</h2><p>${esc(text)}</p>${list.length > 1 ? table(`The next days on which locked stake with ${name} opens`, [{ text: 'Date' }, { text: 'SOL', num: 1 }, { text: 'Of its stake', num: 1 }], first.map((d) => [esc(dayWords(d.date)), fmtSol(d.lamports), esc(share(d.lamports, active))])) : ''}<p class="more"><a href="/unlocks/">Every date of all locked stake on Solana</a>.</p></section>`,
    md: `\n## ${title}\n\n${text}\n${list.length > 1 ? `\n| Date | SOL | Of its stake |\n|---|---:|---:|\n${first.map((d) => `| ${dayWords(d.date)} | ${fmtSol(d.lamports)} | ${share(d.lamports, active)} |`).join('\n')}\n` : ''}`,
    json: { locked_sol: sol(sum), next: { date: next.date, sol: sol(next.lamports) }, days: list.map((d) => ({ date: d.date, sol: sol(d.lamports) })) },
  };
}

/** The dates as a calendar: one entry for a day, the same address for the same date. */
export function unlocksCalendar(unlocks, today) {
  const stamp = unlocks.read_at.replace(/[-:]/g, '').replace(/\.\d+/, '');
  const plus = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 864e5).toISOString().slice(0, 10).replace(/-/g, '');
  // (a line of a calendar holds 75 bytes, the rest goes on in the next one)
  const fold = (line) => { let out = ''; for (let i = 0; i < line.length; i += 73) out += `${i ? '\r\n ' : ''}${line.slice(i, i + 73)}`; return out; };
  const text = (s) => s.replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StakeMap by CryptoVik//Solana unlock calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Solana unlock calendar', 'REFRESH-INTERVAL;VALUE=DURATION:P1D', 'X-PUBLISHED-TTL:P1D',
    ...ahead(unlocks, today).flatMap((d) => ['BEGIN:VEVENT', `UID:${d.date}@stakemap.info`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d.date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${plus(d.date)}`, `SUMMARY:${text(`Solana: ${fmtShort(d.lamports)} SOL of locked stake open`)}`, `DESCRIPTION:${text(`${fmtSol(d.lamports)} SOL in ${count(d.accounts, 'stake account')} with ${count(d.validators, 'validator')}. ${REST} Data: StakeMap by CryptoVik`)}`, 'URL:https://stakemap.info/unlocks/', 'TRANSP:TRANSPARENT', 'END:VEVENT']),
    'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
