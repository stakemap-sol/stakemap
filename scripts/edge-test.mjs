// The pages made at the edge, checked without Cloudflare.
//   node scripts/edge-test.mjs
// 1. The rule of a move in src/lib/edge/moves.mjs is the one of the app.
// 2. A name with HTML, quotes and "$&" in it stays text everywhere.
// 3. A page without `current`, without history, without a name is still a page.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { readStakerList, usePages } from '../src/lib/edge/kit.mjs';
import { homeFacts, programsList, stakerPage, stakersList, validatorPage, validatorsList } from '../src/lib/edge/pages.mjs';
import { intoShell } from '../src/lib/edge/shell.mjs';
import PAGES from '../src/lib/page-texts/staker-pages.json' with { type: 'json' };
import PROGRAMS from '../src/lib/page-texts/delegation-programs.json' with { type: 'json' };

usePages(PAGES, PROGRAMS);
const root = new URL('../', import.meta.url);
const plain = (s) => s.replace(/\s+/g, ' ').trim();
const VOTE = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub';
const BAD = 'A<b>"x"</b> & $& $1 </script><script>alert(1)</script>';
const ts = '2026-12-27T04:21:12+00:00';
const list = readStakerList({
  epoch: 1126, ts, network: 4e17, validators: 691,
  fields: ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'],
  stakers: [['JITO_POOL', 'Jito Stake Pool', 'PERFORMANCE_POOLS', 'https://x/imgs/jito.svg', 'https://jito.network', 9e15, 416, 9e15], ['NEW_POOL', BAD, 'COMMUNITY_POOLS', '', 'javascript:alert(1)', 5e12, 2, 0], ['OTHER', 'Other', 'OTHER', '', '', 3e17, 600, 3e17]],
});
const epochs = [1120, 1121, 1122, 1123, 1124, 1125].map((epoch, i) => ({ epoch, ts: `2026-12-${String(16 + i * 2).padStart(2, '0')}T10:00:00+00:00`, active: 5e13, activating: 0, deactivating: 0, accounts: 5, stake_rank: 300, groups: { JITO_POOL: [i < 3 ? 0 : 2e13, i === 2 ? 2e13 : 0, 0], OTHER: [i < 3 ? 5e13 : 3e13, 0, 0] }, meta: null }));
const shard = { vote: VOTE, identity: 'CTwsruptUccEtZGNxBDbuusHYxkBX3P6ndrxVjSG213y', name: 'CryptoVik', name_changes: [], epochs, validator_age: 737 };
const shell = '<head><title>S</title><meta name="description" content="d" /><meta name="robots" content="noindex,nofollow" /></head><main>[[page]]</main>';

test('one rule of moves', () => {
  const app = fs.readFileSync(new URL('public/dashboard-assets/stake-dashboard.js', root), 'utf8');
  const rule = app.slice(app.indexOf('    const MOVE_HERE_MIN'), app.indexOf('    const TL_WORDS'));
  const copy = fs.readFileSync(new URL('src/lib/edge/moves.mjs', root), 'utf8');
  assert.equal(plain(copy.slice(copy.indexOf('const MOVE_HERE_MIN'))), plain(rule).replace('function cvStakeMoves(', 'export function stakeMoves('));
});

test('a validator: text, head and twins', () => {
  const p = validatorPage({ shard, list });
  const html = intoShell(shell, p);
  assert.match(html, /<title>CryptoVik: who stakes with this Solana validator/);
  assert.equal((html.match(/<title>/g) || []).length, 1);
  assert.equal((html.match(/name="description"/g) || []).length, 1);
  assert.doesNotMatch(html, /noindex/);
  assert.match(html, /Jito Stake Pool came with 20,000 SOL/);
  assert.match(html, new RegExp(`<link rel="canonical" href="https://stakemap.info/validators/${VOTE}/">`));
  assert.equal(p.json.stakers.length, 2);
  assert.match(p.md, /\| \[Jito Stake Pool\]\(https:\/\/stakemap\.info\/stakers\/jito\/\) \| 20,000 \| 40% \|/);
});

test('names stay text', () => {
  const evil = { ...shard, name: BAD, website: 'javascript:alert(1)', icon_url: '"><script>', name_changes: [{ epoch: 900, name: BAD }], current: { ...epochs[5], epoch: 1126, groups: { NEW_POOL: [2e13, 0, 0], OTHER: [3e13, 0, 0] } } };
  const html = intoShell(shell, validatorPage({ shard: evil, list }));
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.doesNotMatch(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ''), /<script/);
  const page = PAGES.find((x) => x.group === 'JITO_POOL');
  const part = { group: 'JITO_POOL', epoch: 1126, ts, active: 9e15, network: 4e17, previous: 9e15, joined: 0, left: 0, validators: [[VOTE, BAD, 9e15, 0, 0, 9e15]], history: { epochs: [1124, 1125], active: [9e15, 9e15], validators: [1, 1], ts: [ts, ts] } };
  const s = stakerPage({ page, parts: [part], list });
  assert.doesNotMatch(intoShell(shell, s), /<script>alert/);
  assert.doesNotMatch(intoShell(shell, stakersList({ list })), /<script>alert/);
  assert.doesNotMatch(intoShell(shell, validatorsList({ index: { validators: [{ vote: VOTE, name: BAD, active_lamports: 1e12 }] }, list })), /<script>alert/);
  assert.doesNotMatch(homeFacts({ list }), /<script>/);
});

test('little data is still a page', () => {
  for (const s of [{ ...shard, epochs: [] }, { ...shard, name: null }, { ...shard, epochs: epochs.slice(0, 2) }, { ...shard, epochs: [epochs[5]] }, { vote: VOTE, epochs: [], current: { ...epochs[5], epoch: 1126 } }]) {
    const p = validatorPage({ shard: s, list });
    assert.ok(p.title.length > 10 && p.description.length > 40 && p.body.includes(VOTE));
    assert.doesNotMatch(p.body + p.md, /undefined|NaN|\[object/);
    JSON.stringify(p.json);
  }
  const gone = validatorPage({ shard: { ...shard, epochs: epochs.slice(0, 3) }, list });
  assert.equal(gone.robots, 'noindex,follow');
  assert.match(gone.body, /has no active stake/);
});

test('a name found on the chain says how it is known, with a page to check it', () => {
  const found = PAGES.filter((x) => x.known);
  assert.ok(found.length >= 11);
  for (const page of found) {
    const part = { group: page.group, epoch: 1126, ts, network: 4e17, active: 12e15, previous: 12e15, validators: [[VOTE, 'One', 12e15, 0, 0, 12e15]], left: 0, keys: [['W', VOTE]], history: { epochs: [1124, 1125], ts: [ts, ts], active: [12e15, 12e15], validators: [1, 1] } };
    const p = stakerPage({ page, parts: [part], list });
    assert.ok(page.known.endsWith('.') && !/^[A-Z][a-z]+ is/.test(page.known));
    assert.ok(p.body.includes('<b>How we know:</b>') && p.md.includes('**How we know:**') && p.json.how_we_know === page.known);
    for (const [, url] of page.proofs || []) assert.ok(/^https:\/\//.test(url) && p.body.includes(`href="${url}"`) && p.md.includes(url));
    assert.doesNotMatch(p.body + p.md, /undefined|NaN|\[object/);
  }
});

test('what the programs say about a validator, in sentences', async () => {
  const { programFacts, programHeading } = await import('../src/lib/edge/programs.mjs');
  const sol = (n) => n * 1e9;
  const seat = (ahead) => ({ epoch: 1125, state: 'in', label: 'Has a seat', rank: 42, of: 312, target: sol(21527), actual: sol(24734), parts: [{ key: 'share', label: 'Equal share', lamports: sol(24734) }], issues: [], checks: [{ ok: true }], ahead });
  const file = (jito, sfdp) => ({ programs: { ...(jito ? { jito: { group: 'JITO_POOL', epochs: [jito] } } : {}), ...(sfdp ? { sfdp: { group: 'SFDP_STAKE', since_epoch: 577, epochs: [sfdp] } } : {}) } });
  const say = (f) => programFacts(f, list, 1126).map((x) => x.text).join(' ');
  assert.match(say(file(seat({ place: 42, of: 313, seats: 250 }))), /has a seat .*place 42 of 312 in the last selection\. The next selection, in epoch 1130, takes 250 validators\. By the data of epoch 1125 it stands at place 42 of 313\.$/);
  assert.match(say(file(seat({ place: 251, of: 313, seats: 250, epoch: 1140 }))), /in epoch 1140, .*place 251 of 313, 1 place short of a seat\.$/);
  assert.match(say(file(seat({ place: null, seats: 250, issues: [{ key: 'bam', label: 'x' }] }))), /does not pass the next selection, in epoch 1130, because it is not connected to BAM long enough\.$/);
  const none = { epoch: 1124, state: 'in', label: 'None', target: 0, actual: 0, parts: [], issues: [{ key: 'ineligible_version', label: 'INELIGIBLE_VERSION' }] };
  assert.match(say(file(null, none)), /^It has been in .* since epoch 577 and gets nothing from it for epoch 1124, because its client version is below the minimum\.$/);
  assert.equal(say(file({ ...seat(null), epoch: 1100 })), '', 'an old record says nothing');
  assert.equal(say(null), '');
  assert.equal(programHeading('X', programFacts(file(seat({ place: 1, of: 313, seats: 250 }), none), list, 1126)), 'Is X in SFDP and the Jito pool');
});

test('every program with its rules, its stake and the way in', () => {
  const offers = { programs: { jito: { group: 'JITO_POOL', epoch: 1125, offers: [{ key: 'share', label: 'Equal share <i>', how: 'A seat is worth $& SOL.' }, { key: 'x', label: 'No words' }] } } };
  for (const o of [offers, null, {}]) {
    const p = programsList({ list, offers: o });
    const html = intoShell(shell, p);
    assert.doesNotMatch(p.body + p.md + JSON.stringify(p.json), /undefined|NaN|\[object/);
    assert.match(html, /<link rel="canonical" href="https:\/\/stakemap.info\/delegation-programs\/">/);
    assert.match(html, /rel="alternate" type="application\/json" href="https:\/\/stakemap.info\/delegation-programs.json"/);
    assert.match(p.body, /<a href="#jito">Jito Stake Pool<\/a>/);
    assert.equal((p.body.match(/<article class="way"/g) || []).length, PROGRAMS.filter((x) => x.chooses).length);
    assert.equal(p.json.programs[0].slug, 'jito');
    assert.equal(p.json.programs.length + p.json.ended.length, PROGRAMS.length);
    assert.equal(/Equal share &lt;i&gt;/.test(p.body), o === offers);
    assert.equal(html.includes('A seat is worth $&amp; SOL.'), o === offers);
  }
  // Every text belongs to a page, and says when its rules were read.
  for (const x of PROGRAMS) {
    assert.ok(PAGES.some((q) => q.slug === x.slug), x.slug);
    assert.match(x.checked, /^\d{4}-\d\d-\d\d$/);
    assert.ok(x.apply && /^https:/.test(x.link), x.slug);
  }
});

// ---- /2026/ ----
const yearFile = (over = {}) => ({
  year: 2026, first_epoch: 904, last_epoch: 1125, epochs: 222, from: '2026-01-01T12:00:00+00:00', to: '2026-12-27T04:21:12+00:00', whole: false,
  validators: 6, active_validators: 5, earned: 17200000, earned_mev: 390000, kept: 1710000, kept_full: 900000, full_commission: 57, ranked: 489, median_thousand: 1054.33, signs: { best: 3, zero: 119, tenth: 45, double: 62, magnet: 40, new: 104, every: 489 },
  stakers_fields: ['group', 'first', 'last', 'validators_first', 'validators_last'], stakers: [['JITO_POOL', 9e15, 12e15, 300, 416], ['NEW_POOL', 0, 5e12, 0, 2], ['SF_INCENTIVE', 1e15, 3e15, 50, 60], ['SFDP_STAKE', 1e16, 1e16, 300, 310], ['OTHER', 1e16, 9e16, 9, 9]],
  pools_ranked: 40, pools_median_thousand: 1055, pools_fields: ['group', 'name', 'symbol', 'earned', 'thousand', 'place', 'stake_first', 'stake', 'validators_first', 'validators', 'joined', 'ever', 'began', 'signs'],
  pools: [['JITO_POOL', 'Jito', 'JitoSOL', 589987, 1055.18, 21, 9e15, 12e15, 300, 416, 120, 470, false, ['wide']], ['PHASE_POOL', 'Phase', '', null, null, null, 0, 5e13, 0, 86, 86, 86, 1080, ['new']]],
  fields: ['vote', 'name', 'earned', 'thousand', 'place', 'stake', 'givers', 'joined', 'signs'],
  rows: [['Hel1us11111111111111111111111111111111111111', 'Helius', 840677, 1055.86, 90, 1.6e16, 5, 0, ['zero', 'every']], [VOTE, 'CryptoVik', 8481.77, 1056.61, 69, 1.5e14, 7, 2, ['zero', 'every']], ['Pr1vate1111111111111111111111111111111111111', 'private', 9000, 1050, 400, 2e14, 1, 0, []],
    ['Pr1vate2222222222222222222222222222222222222', 'Private', 8000, null, null, 1e14, 1, 0, []], ['Ev111111111111111111111111111111111111111111', BAD, 0, null, null, 3e14, 0, 0, ['new']], ['He11us11111111111111111111111111111111111111', 'helius', 12, null, null, 1e12, 0, 0, []]],
  ...over,
});
const one = { year: 2026, epochs: 222, whole: false, vote: VOTE, name: 'CryptoVik', with_stake: 222, measured: 222, active_now: true, earned: 8481.77, earned_mev: 250.1, thousand: 1056.61, stake_first: 1.4e14, stake: 1.5e14, stake_high: [952, 2.338e14], givers: ['SFDP_STAKE', 'JITO_POOL', 'NEW_POOL'], joined: [['NEW_POOL', 1062]], began: false, place: 69, of: 489, signs: ['zero', 'every'], median_thousand: 1054.33 };
const { networkYear, pathOf, poolYear, readYear, validatorYear } = await import('../src/lib/edge/year.mjs');
const pageOf = (group) => PAGES.find((p) => p.group === group) || null;

test('the year: an address by name only where the name is of one, or of one far larger', () => {
  const n = readYear(yearFile());
  const path = Object.fromEntries(n.rows.map((r) => [r.vote.slice(0, 7), pathOf(r)]));
  assert.equal(path['Fhks5gu'], '/2026/cryptovik/');
  assert.equal(path['Hel1us1'], '/2026/helius/', 'the large one keeps its name');
  assert.equal(path['He11us1'], '/2026/He11us11111111111111111111111111111111111111/', 'the small one of the same name has its key');
  assert.match(path['Pr1vate'], /^\/2026\/Pr1vate/, 'two of one size: nobody has the name');
});

test('the year of a validator: what it is glad to show', () => {
  const n = readYear(yearFile());
  const ends = new Map([[1061, '2026-10-02T10:00:00+00:00'], [951, '2026-04-04T10:00:00+00:00']]);
  const p = validatorYear({ x: one, n, list, ends });
  const html = intoShell(shell, p);
  assert.match(html, /<title>CryptoVik in 2026: 8,482 SOL for its stakers/);
  assert.match(html, /place 69 of the 489 validators/);
  assert.match(html, /property="og:image" content="https:\/\/data\.stakemap\.info\/v1\/mainnet-beta\/cards\/2026\/Fhks5g[^"]+\.jpg\?v=1125"/);
  assert.match(html, /since October</);
  assert.match(html, /April, epoch 952/);
  assert.match(html, /119 validators can say that/);
  assert.match(p.body, /so far/);
  // the lower half has its result and no place; less stake than on 1 January is not said
  const low = validatorYear({ x: { ...one, place: 400, thousand: 1050.02, stake: 5e13 }, n, list, ends });
  assert.doesNotMatch(low.body + low.md, /place 400|median validator|on 1 January to/);
  assert.match(low.body, /1,050\.02 SOL/);
  // a validator that keeps all rewards: no zero, no "earned"
  const none = validatorYear({ x: { ...one, vote: 'Ev111111111111111111111111111111111111111111', name: BAD, earned: 0, thousand: null, place: undefined, givers: [], joined: [], signs: ['new'], began: 1000 }, n, list });
  assert.doesNotMatch(none.body, /earned 0 SOL|undefined|NaN|<script>alert/);
  assert.doesNotMatch(intoShell(shell, none).replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ''), /<script>alert/);
  // a complete year is not "so far"
  assert.doesNotMatch(validatorYear({ x: { ...one, whole: true }, n: readYear(yearFile({ whole: true })), list, ends }).body, /so far|go on until/);
});

test('the year of a pool and of the network', () => {
  const n = readYear(yearFile());
  const jito = poolYear({ x: n.pools[0], page: pageOf('JITO_POOL'), n, list });
  assert.match(jito.body, /The holders of JitoSOL earned 589,987 SOL in 2026 so far/);
  assert.match(jito.body, /funds 416 validators/);
  assert.doesNotMatch(jito.body, /place 21/, 'the lower half has no place');
  const phase = poolYear({ x: n.pools[1], page: pageOf('PHASE_POOL'), n, list });
  assert.doesNotMatch(phase.body + phase.md, /undefined|NaN|null|earned 0/);
  const shown = { validators: n.rows.slice(0, 5).map((r) => r.vote), pools: ['JITO_POOL', 'PHASE_POOL'] };
  const all = networkYear({ n, shown, list, pageOf });
  const html = intoShell(shell, all);
  assert.equal((html.match(/data-yr="/g) || []).length, 5, 'only who has a picture');
  assert.doesNotMatch(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ''), /<script>alert|undefined|NaN/);
  assert.match(all.body, /younger than the year[^<]*: <a href="\/2026\/pools\/phase/);
  assert.match(all.body, /Solana Foundation<\/a><\/span><\/td><td class="num aside">11\.00M/, 'the programs of the Foundation together');
  assert.doesNotMatch(all.body.slice(all.body.indexOf('Who added')), /data-yr|A&lt;b&gt;/, 'nobody without a stake of 1 January');
  assert.equal(all.json.validators.length, 5);
});
