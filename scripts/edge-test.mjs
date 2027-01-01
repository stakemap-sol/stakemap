// The pages made at the edge, checked without Cloudflare.
//   node scripts/edge-test.mjs
// 1. The rule of a move in src/lib/edge/moves.mjs is the one of the app.
// 2. A name with HTML, quotes and "$&" in it stays text everywhere.
// 3. A page without `current`, without history, without a name is still a page.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { COLORS, bands, pageOfSlug, readStakerList, stakerOf, usePages } from '../src/lib/edge/kit.mjs';
import { home, withCard } from '../src/lib/edge/handlers.mjs';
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

test('a link shows the picture of its page, and the one of the site without a card', () => {
  const page = () => validatorPage({ shard: { ...shard, name: BAD }, list });
  const own = intoShell(shell, withCard(page(), { epoch: 1126, validators: [VOTE], stakers: [] }, 'validators', VOTE));
  assert.equal((own.match(new RegExp(`https://data.stakemap.info/v1/mainnet-beta/cards/validators/${VOTE}.jpg\\?e=1126`, 'g')) || []).length, 2);
  assert.doesNotMatch(own, /stakemap-og/);
  assert.doesNotMatch(own, /<script>alert/);
  for (const cards of [null, {}, { epoch: 1126, validators: ['other'], stakers: [] }]) {
    assert.equal((intoShell(shell, withCard(page(), cards, 'validators', VOTE)).match(/\/og\/stakemap-og\.jpg/g) || []).length, 2);
  }
});

test('why a stake moved stands next to the move', () => {
  const programs = { programs: {}, why: { JITO_POOL: [[1122, 1122, 'came', 'got a seat <b>'], [1100, 1100, 'left', 'another one']] } };
  const p = validatorPage({ shard, list, programs });
  assert.match(p.body, /Jito Stake Pool came with 20,000 SOL: got a seat &lt;b&gt;<small>epoch 1122/);
  assert.match(p.md, /Jito Stake Pool came with 20,000 SOL: got a seat/);
  assert.equal(p.json.moves.find((m) => m.type === 'came').why, 'got a seat <b>');
  const none = validatorPage({ shard, list, programs: { programs: {}, why: { SFDP_STAKE: [] } } });
  assert.equal(none.json.moves[0].why, null);
  assert.doesNotMatch(none.body, /undefined/);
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
  const reach = { programs: { jito: { group: 'JITO_POOL', epoch: 1125, validators: 275, one_change: 134 }, sfdp: { group: 'SFDP_STAKE', epoch: 1125, validators: 1, one_change: 1 }, marinade: { group: 'MARINADE', epoch: 1126, validators: 0, one_change: 0 } } };
  for (const o of [offers, null, {}]) {
    const p = programsList({ list, offers: o, reach: o === offers ? reach : o });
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
    assert.equal(p.body.includes('By the data of epoch 1125, each of 275 more validators would get stake here after a change of its own, and for 134 of them one change is enough.'), o === offers);
    assert.equal((p.body.match(/Within reach/g) || []).length, o === offers ? 2 : 0);
    assert.equal(p.json.programs.find((x) => x.slug === 'jito').within_reach?.with_one_change, o === offers ? 134 : undefined);
  }
  // Every text belongs to a page, and says when its rules were read.
  for (const x of PROGRAMS) {
    assert.ok(PAGES.some((q) => q.slug === x.slug), x.slug);
    assert.match(x.checked, /^\d{4}-\d\d-\d\d$/);
    assert.ok(x.apply && /^https:/.test(x.link), x.slug);
  }
});

test('one set of colours, and a land with its seasons', () => {
  const app = fs.readFileSync(new URL('public/dashboard-assets/stake-dashboard.js', root), 'utf8');
  const block = app.slice(app.indexOf('    const STAKER_COLORS = {'), app.indexOf('    };', app.indexOf('    const STAKER_COLORS = {')));
  const theirs = Object.fromEntries([...block.matchAll(/([A-Z0-9_]+): '(#[0-9A-Fa-f]{6})'/g)].map((m) => [m[1], m[2]]));
  // (the app writes a family of locked stake once, for the lockup that runs and for the time after it)
  for (const k of ['INVESTORS', 'FROM_FOUNDERS', 'FOUNDATION', 'FTX_2021', 'FTX_2020', 'TDS22', 'TEAM', 'SALE_2021', 'VALIDATORS_2020', 'OTHER']) { theirs[`LOCKED_${k}`] = theirs[`ONCE_${k}`] = theirs[k]; delete theirs[k]; }
  assert.deepEqual({ ...COLORS }, { ...theirs, OTHER: '#8A94A6' });
  const dates = ['2026-11-27', '2026-11-29', '2026-12-01', '2026-12-03', '2027-03-02'].map((d) => `${d}T00:00:00Z`);
  const svg = bands('t', [{ key: 'JITO_POOL', name: 'Jito', values: [1, 0, 3, 4, 5] }], 'a', 'b', dates);
  assert.equal((svg.match(/class="skin"/g) || []).length, 1); // (autumn has one epoch with stake, that is no line)
  assert.match(svg, /class="edge" d="M500 \d+L750 \d+L1000 \d+"/);
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
  assert.doesNotMatch(bands('t', [{ key: 'X', name: 'x', values: [0, 0, 0] }], 'a', 'b', dates.slice(0, 3)), /NaN|undefined|Infinity|class="skin"/);
});

// ---- what stakers earned, and the epochs -------------------------------------------

const { common } = await import('../src/lib/edge/pages.mjs');
const { epochLength, epochPage, epochsList, newestStories } = await import('../src/lib/edge/epochs.mjs');
const { tokenYield, validatorYield, yieldsPage } = await import('../src/lib/edge/yields.mjs');
const { walletPage } = await import('../src/lib/edge/wallet.mjs');
const now = { epoch: 1125, commission: 0, mev_commission: 0, year30: 5.282, median30: 5.083, thousand: 1089.74, thousand_median: 1085.97, place: 109, ranked: 547, place_all: 11, ranked_all: 412, commission_max: 0, mev_commission_max: 0, raises: 0 };
const earned = (change = {}) => ({ vote: VOTE, commission: [[820, 0]], mev_commission: [[820, 0]], now: { ...now, ...change } });
const POOLS = { epoch: 1126, ranked: 36, ranked_all: 27, ranked_from: 10000, pools: [
  { group: 'JITO_POOL', symbol: 'JitoSOL', name: 'Jito Staked SOL', sol: 9757607, epoch: 1126, price: 1.319001324, year30: 4.976, thousand: 1082.7, place: 25, place_all: 20, fee: 4, stake_withdraw_fee: 0.1, note: null },
  { group: 'NEW_POOL', symbol: BAD, name: BAD, sol: 20000, epoch: 1126, price: 1.1, year30: null, thousand: null, place: null, place_all: null, note: `The price jumped ${BAD}` },
  { group: 'SMALL', symbol: 'tinySOL', name: 'x', sol: 12, epoch: 1126, price: 1, year30: 5, thousand: null },
] };

test('what a staker earned, in sentences', () => {
  const say = (x) => validatorYield(x, 'X')?.lines.join(' ');
  assert.match(say(earned()), /^1,000 SOL staked with X in July 2025 are 1,089\.74 SOL today, place 11 of the 412 .* 1,085\.97 SOL\. .* 5\.28% a year, .* place 109 of 547\. The median validator pays 5\.08%\. It has kept nothing for itself, .* in all 306 epochs on record\. Past rates are no promise\.$/);
  assert.match(say(earned({ commission: 5, commission_max: 5, raises: 1 })), /Its commission is 5%, and 0% of MEV\. It went up once since epoch 820, to 5% at the highest\./);
  assert.match(say(earned({ mev_commission: null, commission: 4, commission_max: 4 })), /Its commission is 4%, the same in all 306 epochs on record\./);
  const own = say(earned({ commission: 100, commission_max: 100, year30: 0, thousand: 1000 }));
  assert.match(own, /^Its commission is 100%, so every reward goes to the validator itself/);
  assert.doesNotMatch(own, /1,000 SOL|promise/);
  assert.doesNotMatch(say(earned({ year30: 14 })), /a year/); // a gift or a hole in the record is no rate
  assert.equal(say({ vote: VOTE, now: null }), undefined);
  assert.equal(validatorYield(null, 'X'), null);
  const p = validatorPage({ shard: { ...shard, current: { ...epochs[5], epoch: 1126 } }, list, earned: earned() });
  assert.match(p.body, /<h2 id="yield">What did a staker of CryptoVik earn\?<\/h2>/);
  assert.equal(p.json.yield.place_since_july_2025, 11);
  assert.match(p.md, /## What did a staker of CryptoVik earn\?/);
  assert.doesNotMatch(validatorPage({ shard, list }).body, /id="yield"/);
});

test('what the holder of a token earned', () => {
  assert.match(tokenYield(POOLS, ['JITO_POOL']).lines.join(' '), /^1,000 SOL put into JitoSOL in July 2025 are 1,082\.70 SOL today, place 20 of 27 pool tokens, before a fee for leaving\. .*4\.98% a year, place 25 of 36\. The pool keeps 4% of the rewards and takes 0\.1% when stake leaves\. One JitoSOL is worth 1\.3190 SOL/);
  assert.equal(tokenYield(POOLS, ['SFDP_STAKE']), null);
  assert.equal(tokenYield(null, ['JITO_POOL']), null);
  const page = PAGES.find((x) => x.group === 'JITO_POOL');
  const part = { group: 'JITO_POOL', epoch: 1126, ts, active: 9e15, network: 4e17, previous: 9e15, left: 0, validators: [[VOTE, 'One', 9e15, 0, 0, 9e15]], keys: [], history: { epochs: [1124, 1125], active: [9e15, 9e15], validators: [1, 1], ts: [ts, ts] } };
  assert.match(stakerPage({ page, parts: [part], list, pools: POOLS }).body, /What did a holder of JitoSOL earn\?/);
  assert.doesNotMatch(stakerPage({ page, parts: [part], list }).body, /What did a holder/);
});

test('the page of the yields', () => {
  const fields = ['vote', 'stake', 'commission', 'mev_commission', 'year30', 'thousand', 'place', 'place_all', 'commission_max', 'mev_commission_max', 'raises'];
  const row = (i) => [VOTE.slice(0, 40) + 'abcdefghijkmnopqrstuvwxyz'[i % 25] + 'ABCDEFGH'[Math.floor(i / 25)] + '12', 20000, i % 7, i % 3 ? 0 : null, i % 9 ? 5 + i / 100 : null, i < 130 ? 1090 - i / 8 : null, i + 1, i < 130 ? i + 1 : null, i % 7, 0, 0];
  const latest = { epoch: 1125, thousand_median: 1085.97, ranked: 140, ranked_all: 130, network: { 30: { median: 5.083, best_tenth: 5.373, by_stake: 5.018 } }, fields, validators: Array.from({ length: 140 }, (_, i) => row(i)) };
  const index = { validators: latest.validators.map((r, i) => ({ vote: r[0], name: i ? `V${i}` : BAD })) };
  for (const pools of [POOLS, null]) {
    const p = yieldsPage({ latest, pools, index, list }, common);
    const html = intoShell(shell, p);
    assert.doesNotMatch(p.body + p.md + JSON.stringify(p.json), /undefined|NaN|Infinity|\[object/);
    assert.doesNotMatch(html, /<script>alert/);
    assert.ok(p.title.length <= 62 && p.description.length >= 70 && p.description.length <= 160, p.description);
    assert.match(html, /<link rel="canonical" href="https:\/\/stakemap.info\/yields\/">/);
    assert.match(html, /rel="alternate" type="application\/json" href="https:\/\/stakemap.info\/yields.json"/);
    assert.equal((p.body.match(/h0/g) || []).length, 130 - latest.validators.filter((r) => r[5] && r[5] < 1074).length, 'a dot for every validator on the line');
    assert.equal(/JitoSOL/.test(p.body), pools === POOLS);
    assert.doesNotMatch(p.body, /tinySOL/); // (too small a pool for a place)
    assert.match(p.body, /<section class="cmp" id="compare" data-src="https:\/\/data.stakemap.info\/v1\/mainnet-beta\/yields\/" data-example="[^"]*" hidden>/);
    assert.equal(p.json.validators.length, 140, 'everybody can be found, with a place or without');
    if (pools) assert.deepEqual([p.json.tokens[0].group, p.json.tokens[0].validators], ['JITO_POOL', 416]);
  }
});

test('the pages of the epochs', () => {
  const story = { epoch: 1125, ended: ts, title: `Epoch 1125: the ${BAD} is down by 1.2M SOL`, text: ['Epoch 1125 of Solana ended.', `Up most: ${BAD}.`], network: { active: 4.16e17, next: 4.15e17, change: -1e15, validators: 691, median_rate: 144811 },
    groups: [{ group: 'JITO_POOL', name: 'Jito Stake Pool', before: 9e15, after: 9.1e15, change: 1e14 }], moves: [{ vote: VOTE, validator: BAD, group: 'JITO_POOL', name: 'Jito Stake Pool', type: 'more', change: 3e13, why: 'got a seat <b>' }, { vote: VOTE, validator: '', group: 'NEW_POOL', name: BAD, type: 'left', change: -2e13, why: null }] };
  const index = { epochs: [{ epoch: 1125, ended: ts, title: story.title }, { epoch: 1124, ended: ts, title: 'Epoch 1124: Marinade Stake is up by 170,000 SOL' }] };
  const p = epochPage({ story, index, list }, common);
  const html = intoShell(shell, p);
  assert.doesNotMatch(p.body + p.md + JSON.stringify(p.json), /undefined|NaN|\[object/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(p.body, /got a seat &lt;b&gt;/);
  assert.match(p.body, /href="\/epochs\/1124\/"/);
  assert.doesNotMatch(p.body, /href="\/epochs\/1126\/"/);
  assert.match(html, /rel="alternate" type="application\/atom\+xml" href="https:\/\/data.stakemap.info\/v1\/mainnet-beta\/digest\/epochs.xml"/);
  assert.ok(p.jsonld.some((x) => x['@type'] === 'Article'));
  for (const week of [null, { title: 'The week', text: ['One.', BAD] }]) {
    const all = epochsList({ index, week }, common);
    assert.doesNotMatch(intoShell(shell, all), /<script>alert|undefined|NaN/);
    assert.equal((all.body.match(/href="\/epochs\/\d+\/"/g) || []).length, 2);
  }
  assert.match(newestStories(index).html, /\/epochs\/1125\//);
  const ends = Array.from({ length: 12 }, (_, i) => ({ epoch: 1115 + i, ended: new Date(Date.UTC(2026, 11, 16, 0) + i * 26 * 36e5).toISOString() }));
  const long = epochLength(ends, Date.parse(ends[11].ended) + 36e5);
  assert.match(long.text, /^About 26 hours now, measured over the last ten epochs\. .* Epoch 1127 began on 27 December at 22:00 UTC and ends around 29 December, 00:00 UTC\.$/);
  assert.doesNotMatch(epochLength(ends, Date.parse(ends[11].ended) + 30 * 36e5).text, /ends around/); // (the data is late: no promise)
  assert.equal(epochLength(ends.slice(0, 2)), null);
  assert.equal(newestStories(null).html, '');
});

test('the auction of Marinade and a rule that begins later', async () => {
  const { programFacts } = await import('../src/lib/edge/programs.mjs');
  const say = (rec, key = 'marinade', group = 'MARINADE') => programFacts({ programs: { [key]: { group, epochs: [{ epoch: 1126, ...rec }] } } }, list, 1126)[0]?.text || '';
  assert.match(say({ state: 'applied', target: 0, actual: 0, bond: 1.97, bid: 0.0777, place: 17, of: 82, issues: [{ key: 'bond', label: 'Bond too small for stake' }], needs: { bond: 7, bid: 0.0155, stake: 3e13, cost: 0.46 } }), /its bond of 1\.97 SOL is too small, and one of 7 SOL would have won 30,000 SOL, for about 0\.46 SOL an epoch out of the bond\.$/);
  assert.match(say({ state: 'in', target: 0, actual: 4e13, bond: 25, bid: 0.02, place: 58, of: 82, issues: [{ key: 'price', label: 'Offer below the price of the auction' }], needs: { bond: 25, bid: 0.0232, stake: 8.3e13, cost: 1.92 } }), /^It was outbid .* place 58 of 82 .* A bid of 0\.0232 SOL .* It still holds 40,000 SOL/);
  assert.match(say({ state: 'in', target: 7e13, actual: 4e12, place: 11, of: 82, issues: [] }), /^It won 70,000 SOL .* It holds 4,000 SOL of the pool/);
  assert.equal(say({ state: 'out', target: 0, actual: 0, issues: [{ key: 'blacklist', label: 'On the exclusion list of the pool' }] }), '');
  const f = { state: 'in', label: 'Bonus', target: 7e13, actual: 7e13, parts: [], issues: [], checks: [] };
  assert.match(say({ ...f, coming: [{ key: 'metrics', value: 25, limit: 5, reported: 0, from: '2027-01-04' }] }, 'sfdp', 'SFDP_STAKE'), / From 4 January 2027 the program also asks for metrics in every hour of an epoch, and this validator sent none in epoch 1126\.$/);
  assert.doesNotMatch(say({ ...f, coming: [] }, 'sfdp', 'SFDP_STAKE'), /2027/);
});

test('what would bring a validator more stake', () => {
  const reach = [{ program: 'jito', name: 'Jito stake pool', group: 'JITO_POOL', epoch: 1125, lamports: 26956e9, needs: [{ key: 'bam', label: 'x', value: 0, limit: 6, rule: 'min', unit: 'epochs' }], text: 'Stay connected to BAM <b>: it would get a seat.' },
    { program: 'marinade', name: 'Marinade', group: 'MARINADE', epoch: 1126, lamports: 3e13, needs: [], text: 'Nothing to change: as things stand.' }, { program: 'old', group: 'X', epoch: 1100, lamports: 9e15, needs: [], text: 'Old.' }];
  const at = { ...shard, current: { ...epochs[5], epoch: 1126 } };
  const p = validatorPage({ shard: at, list, programs: { programs: {}, reach } });
  assert.match(p.body, /<h2 id="reach">How could CryptoVik get more stake\?<\/h2>/);
  assert.match(p.body, /<b>30,000 SOL more from [^<]+\.<\/b> Nothing to change: as things stand\..*<b>26,956 SOL more from the Jito Stake Pool\.<\/b> Stay connected to BAM &lt;b&gt;:/s);
  assert.doesNotMatch(p.body + p.md, /Old\.|undefined/);
  assert.deepEqual(p.json.within_reach.map((x) => [x.program, x.sol, x.needs.length]), [['marinade', 30000, 0], ['jito', 26956, 1]]);
  assert.doesNotMatch(validatorPage({ shard: at, list, programs: { programs: {} } }).body, /id="reach"/);
});

test('when locked stake opens, as a page and as a calendar', async () => {
  const { unlocksCalendar, unlocksPage } = await import('../src/lib/edge/unlocks.mjs');
  const day = (date, sol, accounts = 1) => ({ date, lamports: sol * 1e9, accounts, validators: 1, groups: {} });
  const days = [day('2027-01-07', 556605, 17), day('2027-01-11', 203828), day('2027-02-07', 558306, 17), day('2028-01-07', 564008)];
  const months = [['2027-01', 760433], ['2027-02', 558306], ['2028-01', 564008]].map(([month, sol]) => ({ month, lamports: sol * 1e9 }));
  const unlocks = { epoch: 1126, read_at: ts, days, months, validators: { [VOTE]: days.map((d) => [d.date, d.lamports]) } };
  const index = { validators: [{ vote: VOTE, name: BAD }] };
  const p = unlocksPage({ unlocks, index, list, today: '2026-12-28' }, common);
  const html = intoShell(shell, p);
  assert.doesNotMatch(html, /<script>alert|undefined|NaN/);
  assert.match(p.body, /1,882,747 SOL are still locked .* The next part opens on 7 January 2027: 556,605 SOL in 17 accounts\. The last one opens on 7 January 2028\./);
  assert.ok(p.title.length <= 62 && p.description.length >= 70 && p.description.length <= 160, p.description);
  assert.equal(p.json.days.length, 4);
  // (a day that has passed is no date of the calendar any more)
  const later = unlocksPage({ unlocks, index, list, today: '2027-01-08' }, common);
  assert.equal(later.json.next.date, '2027-01-11');
  assert.doesNotMatch(later.body, /7 January 2027/);
  assert.match(unlocksPage({ unlocks: { ...unlocks, days: [], months: [] }, index, list, today: '2026-12-28' }, common).body, /No stake account of Solana has a lockup/);
  const ics = unlocksCalendar(unlocks, '2026-12-28');
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 4);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n') && ics.split('\r\n').every((l) => l.length <= 75));
  assert.match(ics, /DTSTART;VALUE=DATE:20270107\r\nDTEND;VALUE=DATE:20270108/);
});


test('a sign for the own site of a validator or a pool', async () => {
  const { BADGE, badgeSvg, stakerBadge, validatorBadge } = await import('../src/lib/edge/badge.mjs');
  const current = { epoch: 1126, ts, active: 50000e9, groups: { JITO_POOL: [20000e9, 0, 0, 2], NEW_POOL: [500e9, 0, 0, 1], SELF_STAKE: [700e9, 0, 0, 1], OTHER: [29500e9, 0, 0, 9] } };
  const own = validatorBadge({ ...shard, current }, list);
  assert.equal(own.name, 'CryptoVik');
  // (own stake is no pool, a pool with 1 SOL does not fund the validator, and the programs of one owner count once)
  assert.equal(validatorBadge({ ...shard, current: { ...current, groups: { ...current.groups, SFDP_STAKE: [900e9, 0, 0, 1], SF_DISCRETIONARY: [900e9, 0, 0, 1], COINBASE: [900e9, 0, 0, 1] } } }, list).line, '50.0K SOL, 3 pools and programs');
  assert.equal(own.line, '50.0K SOL, 2 pools and programs');
  assert.equal(validatorBadge({ ...shard, current: { ...current, groups: { ...current.groups, NEW_POOL: [1e9, 0, 0, 1] } } }, list).line, '50.0K SOL, Jito included');
  assert.equal(validatorBadge({ ...shard, current: { ...current, groups: { OTHER: current.groups.OTHER } } }, list).line, '50.0K SOL of active stake');
  assert.equal(own.values.length, epochs.length + 1);
  assert.equal(validatorBadge({ ...shard, current: { ...current, active: 0 } }, list).line, 'No active stake now');
  assert.equal(validatorBadge({ ...shard, current: null, epochs: [] }, list).name, 'CryptoVik');
  const svg = badgeSvg({ ...own, mark: 'data:image/png;base64,AA==' });
  assert.match(svg, new RegExp(`^<svg xmlns="http://www.w3.org/2000/svg" width="${BADGE.width}" height="${BADGE.height}"`));
  assert.match(svg, /prefers-color-scheme:dark/);
  assert.doesNotMatch(badgeSvg({ ...own, look: 'dark' }), /prefers-color-scheme|<image/);
  // (a long name gets smaller and then ends in dots, and HTML in it stays text)
  const long = badgeSvg({ ...own, name: 'A very long name of a validator that never ends' });
  assert.match(long, /font-size="12\.5" font-weight="700">A very long [^<]*\.\.\.</);
  assert.doesNotMatch(badgeSvg({ ...own, name: BAD }), /<script|<b>/);
  assert.doesNotMatch(badgeSvg({ ...own, values: [0, 0, 5, 0] }) + badgeSvg({ ...own, values: [0] }) + badgeSvg({ ...own, values: [] }), /NaN|undefined|Infinity/);
  assert.match(badgeSvg({ ...own, line: '152.3K SOL, 11 pools and programs' }), /font-size="1[12](\.5)?">152\.3K SOL, 11 pools and programs</);
  const part = { group: 'JITO_POOL', active: 9e15, validators: [[VOTE, 'CryptoVik', 8e15, 0, 0, 0], ['b', '', 1e15, 0, 0, 0], ['c', '', 1, 0, 0, 0]], history: { epochs: [1124, 1125], active: [7e15, 8e15] } };
  const pool = stakerBadge(PAGES.find((p) => p.slug === 'jito'), [part], list);
  assert.equal(pool.line, '9.00M SOL with 2 validators');
  assert.deepEqual(pool.values, [7e15, 8e15, 9e15]);
});

test('a pool that the registry has just taken in has its page from the data alone', () => {
  const fresh = readStakerList({
    epoch: 1129, ts, network: 4e17, validators: 691, fields: ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'],
    stakers: [['FOO_SOL', BAD, 'PRIVATE_STAKEPOOLS', 'https://x/imgs/default.png', '', 2e12, 1, 1e12], ['IA_SOL', 'inshAllah SOL', 'PRIVATE_STAKEPOOLS', 'https://x/imgs/default.png', '', 2e13, 1, 1e13], ['OTHER', 'OTHER', 'OTHER', '', '', 3e17, 600, 3e17], ['GONE_SOL', 'Gone', 'PRIVATE_STAKEPOOLS', '', '', 5e6, 0, 5e6]],
  });
  assert.equal(stakerOf('FOO_SOL', fresh).href, '/stakers/foo-sol/');
  assert.equal(stakerOf('FOO_SOL', fresh).logo, null); // the plain picture says nothing, the initials do
  assert.equal(stakerOf('IA_SOL', fresh).logo, '/pool-logos/96/iasol.webp');
  assert.equal(stakerOf('OTHER', fresh).href, null);
  assert.equal(stakerOf('GONE_SOL', fresh).href, null);
  const page = stakerPage({ page: pageOfSlug('foo-sol'), list: fresh, parts: [{ group: 'FOO_SOL', epoch: 1129, ts, network: 4e17, active: 2e12, previous: 1e12, left: [], keys: [], validators: [[VOTE, 'CryptoVik', 2e12, 0, 0, 1e12]], history: { epochs: [1127, 1128], ts: [ts, ts], active: [1e12, 1e12], validators: [1, 1] } }] });
  assert.match(plain(page.body), /is a stake pool on Solana\./);
  assert.doesNotMatch(page.body, /<script>alert|undefined|NaN/);
  assert.match(plain(stakersList({ list: fresh }).body), /href="\/stakers\/foo-sol\/"/);
  const small = pageOfSlug('small-stake-pools');
  assert.equal(small.group, 'MINOR_POOL');
});

test('programs that publish their rules only: who stakes, and where a validator may ask', () => {
  const rules = (group, over, prog = {}) => ({ group, name: group, source: 'https://x.io', basis: 'rules', ...prog, epochs: [{ epoch: 1126, state: 'out', label: 'Meets the rules that can be measured', target: null, actual: 0, parts: [], issues: [], checks: [{ key: 'epochs', label: 'Epochs with stake', value: 300, limit: 100, rule: 'min', unit: 'epochs', ok: true }], ...over }] });
  const programs = {
    stke: rules('STKE_POOL', { state: 'in', label: 'In the pool', actual: 13397e9, since: 910, next: 13397e9, checks: [] }),
    phase: rules('PHASE_POOL', {}, { apply: 'https://phase.cc/apply' }),
    dyno: rules('DYNO_POOL', { checks: [{ key: 'commission', label: 'Commission', value: 8, limit: 5, rule: 'max', unit: '%', ok: false, soft: true }] }, { apply: 'https://www.dynosol.io' }),
    firedancer: rules('FIREDANCER', { issues: [{ key: 'client', label: 'Does not run Firedancer' }] }, { apply: 'https://delegation.firedancer.io' }),
    select: rules('MAR_SELECT', { label: 'By invitation', checks: undefined }),
  };
  const at = { ...shard, current: { ...epochs[5], epoch: 1126 } };
  const p = validatorPage({ shard: at, list, programs: { programs } });
  assert.match(p.md, /stakes 13,397 SOL with it, since epoch 910\./);
  assert.match(p.body, /It can ask for stake at <a href="https:\/\/phase\.cc\/apply" rel="noopener">[^<]+<\/a>: it meets every rule there that can be measured, and the team decides about the rest\./);
  assert.deepEqual(p.json.may_ask.map((x) => x.program), ['phase']);
  assert.doesNotMatch(p.body + p.md + JSON.stringify(p.json), /undefined|NaN|Target 0/);
  assert.equal(p.json.programs.find((x) => x.group === 'STKE_POOL').target_sol, null);
  assert.equal(validatorPage({ shard: at, list, programs: { programs: { select: programs.select } } }).json.may_ask, undefined);
});

test('an address of the app carries the head of the page it belongs to', async () => {
  const kept = globalThis.fetch;
  const raw = { epoch: 1126, ts, network: 4e17, validators: 691, fields: ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'], stakers: [['JITO_POOL', 'Jito Stake Pool', 'PERFORMANCE_POOLS', 'https://x/imgs/jito.svg', '', 9e15, 416, 9e15]] };
  const jito = { group: 'JITO_POOL', epoch: 1126, ts, network: 4e17, active: 9e15, previous: 9e15, left: 0, joined: 0, keys: [], validators: [[VOTE, 'CryptoVik', 9e15, 0, 0, 9e15]], history: { epochs: [1125], ts: [ts], active: [9e15], validators: [1] } };
  const files = { [`validators/${VOTE}.json`]: { ...shard, current: { ...epochs[5], epoch: 1126 } }, 'stakers/index.json': raw, 'stakers/JITO_POOL.json': jito, 'validators/index.json': { last_epoch: 1126, epoch: 1126, validators: [{ vote: VOTE, identity: shard.identity, name: 'CryptoVik', stake_rank: 1, active_lamports: 5e13, last_epoch: 1126 }] } };
  let slow = 0;
  globalThis.fetch = async (url) => { const f = files[String(url).split('/v1/mainnet-beta/')[1]]; if (slow) await new Promise((done) => { setTimeout(done, slow); }); return f ? new Response(JSON.stringify(f)) : new Response('', { status: 404 }); };
  const app = '<head><title>App</title><meta name="description" content="d"><link rel="canonical" href="https://stakemap.info/"><meta property="og:url" content="https://stakemap.info/"><meta property="og:title" content="App"></head><main></main>';
  const ask = async (q) => (await home({ request: new Request(`https://stakemap.info/${q}`), env: { ASSETS: { fetch: async (r) => new Response(new URL(r.url).pathname.startsWith('/shell') ? shell : app, { headers: { 'content-type': 'text/html' } }) } }, waitUntil() {} })).text();
  const main = (html) => [html.match(/rel="canonical" href="([^"]*)/)[1], html.match(/og:url" content="([^"]*)/)[1], (html.match(/<title>/g) || []).length, (html.match(/rel="canonical"/g) || []).length];
  try {
    const page = `https://stakemap.info/validators/${VOTE}/`;
    assert.deepEqual(main(await ask(`?validator=${VOTE}&epoch=1100&view=table`)), [page, page, 1, 1]);
    assert.match(await ask(`?validator=${VOTE}`), /<title>CryptoVik: /);
    assert.deepEqual(main(await ask(`?validator=${shard.identity}`)), [page, page, 1, 1]); // the identity leads to the vote account
    assert.deepEqual(main(await ask('?pool=JITO_POOL')).slice(0, 2), ['https://stakemap.info/stakers/jito/', 'https://stakemap.info/stakers/jito/']);
    for (const q of ['', '?view=map', '?pool=NOPE', '?validator=x', '?validator=11111111111111111111111111111111']) assert.deepEqual(main(await ask(q)), ['https://stakemap.info/', 'https://stakemap.info/', 1, 1], q);
    slow = 500; // (two files, one after another: the visitor does not wait for the head)
    const t0 = Date.now();
    assert.equal(main(await ask(`?validator=${shard.identity}`))[2], 1);
    assert.ok(Date.now() - t0 < 2200);
  } finally { globalThis.fetch = kept; }
});

// ---- /2026/ ----
const yearFile = (over = {}) => ({
  year: 2026, first_epoch: 904, last_epoch: 1125, epochs: 222, from: '2026-01-01T12:00:00+00:00', to: '2026-12-27T04:21:12+00:00', whole: false,
  validators: 6, active_validators: 5, earned: 17200000, earned_mev: 390000, kept: 1710000, kept_full: 900000, full_commission: 57, ranked: 489, median_thousand: 1054.33, signs: { best: 3, zero: 119, tenth: 45, double: 62, magnet: 40, new: 104, every: 489 },
  stakers_fields: ['group', 'first', 'last', 'validators_first', 'validators_last'], stakers: [['JITO_POOL', 9e15, 12e15, 300, 416], ['NEW_POOL', 0, 5e12, 0, 2], ['SF_INCENTIVE', 1e15, 3e15, 50, 60], ['SFDP_STAKE', 1e16, 1e16, 300, 310], ['ONCE_FTX_2021', 1e15, 6e15, 5, 9], ['OTHER', 1e16, 9e16, 9, 9]],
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

test('the year when it is over: its last epoch ends on the first day of the next one', () => {
  const n = readYear(yearFile({ whole: true, last_epoch: 1130, epochs: 227, to: '2027-01-01T12:50:12+00:00' }));
  const ends = new Map([[999, '2026-07-11T00:00:00+00:00'], [1061, '2026-10-18T00:00:00+00:00'], [1069, '2026-10-26T00:00:00+00:00']]);
  const x = { ...one, whole: true, epochs: 227 };
  const shown = { validators: n.rows.slice(0, 5).map((r) => r.vote), pools: ['JITO_POOL', 'PHASE_POOL'] };
  const pages = [
    ...[x, { ...x, signs: ['magnet'], joined: [['NEW_POOL', 1062], ['JITO_POOL', 1070]] }, { ...x, signs: ['double'], stake: 9e14 }, { ...x, signs: ['new'], began: 1000 }, { ...x, signs: [] }, { ...x, earned: 0, thousand: null, place: undefined }].map((v) => validatorYear({ x: v, n, list, ends })),
    ...[{}, { signs: [] }, { signs: ['double'] }, { earned: 0, thousand: null }].map((o) => poolYear({ x: { ...n.pools[0], ...o }, page: pageOf('JITO_POOL'), n, list })), networkYear({ n, shown, list, pageOf }),
  ];
  for (const p of pages) {
    const said = `${p.title} ${p.description} ${p.body.replace(/data-yr-say="([^"]*)"/g, '>$1<').replace(/<[^>]+>/g, ' ')} ${p.md}`;
    assert.doesNotMatch(said, /2027|so far|\bnow\b|this year|go on until|undefined|NaN/, p.path);
  }
  assert.match(pages[0].body, /epochs 904 to 1130, the whole year/);
  assert.match(pages.at(-1).body, /<th[^>]*>31 December<\/th>/);
  // and the same words speak of today as long as it runs
  assert.match(validatorYear({ x: { ...one, signs: ['double'], stake: 9e14 }, n: readYear(yearFile()), list, ends }).body, /900\.0K SOL of stake now, and|1 January to 27 December 2026/);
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
  assert.deepEqual(all.json.added_most.map((g) => g.group), ['JITO_POOL', 'SFDP_STAKE'], 'a lockup that ended is no new stake');
  assert.equal(all.json.validators.length, 5);
});

test('the page of a wallet: the address never comes to the server', async () => {
  const wallets = { ts, now: { epoch: 1127, wallets: 448751, lamports: 4.169e17, sizes: [[1, 288626, 4.168e17], [1000, 9414, 4.016e17]], idle: { lamports: 4.156e16, accounts: 241991, wallets: 136824 } } };
  for (const yields of [null, { network: { 30: { median: 5.086 } } }]) {
    const p = walletPage({ wallets, yields }, common);
    assert.doesNotMatch(p.body + p.md + JSON.stringify(p.json), /undefined|NaN|\[object/);
    assert.match(p.body, /448,751/);
    assert.equal(/5\.09%/.test(p.body), Boolean(yields));
    assert.doesNotMatch(p.body, /<form[^>]*\baction=/); // (without the script nothing is sent)
    assert.doesNotMatch(p.body, /<input[^>]*\bname=/);
    assert.match(p.body, /41\.6M SOL/);
  }
  // SOL without a validator: what the data has, and nothing about what it has not
  const section = (idle) => { const p = walletPage({ wallets: { ts, now: { ...wallets.now, idle } } }, common); return [p.body.split('<section id="idle">')[1]?.split('</section>')[0] || '', p.json, p.md, p.body]; };
  const [plain, plainJson, plainMd] = section(wallets.now.idle);
  assert.match(plain, /416\.9M SOL is staked\. Another 41\.6M SOL lies in 241,991 stake accounts of 136,824 wallets/);
  assert.match(plain, /So 90\.9% of all SOL in stake accounts is at work/);
  assert.doesNotMatch(plain, /never|taken back|lock/);
  assert.deepEqual(plainJson.idle, { sol: 41560000, accounts: 241991, wallets: 136824 });
  assert.match(plainMd, /## How much SOL is staked, and how much lies idle\?\n\n416\.9M SOL is staked/);
  const [full, fullJson, , fullBody] = section({ ...wallets.now.idle, never: { lamports: 3.72e16, accounts: 20596 }, locked: { lamports: 3e16, accounts: 100 }, large: [[10000, 114, 3.66e16], [1000000, 18, 3e16]] });
  assert.match(full, /37\.2M SOL of it has never been given to a validator, 4\.4M was taken back and left there\. Most of it belongs to few: 114 accounts with 10,000 SOL or more hold 36\.6M\. 30\.0M is under a lock that still holds\./);
  const widths = [...full.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1]));
  assert.equal(widths.length, 3);
  assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 0.05);
  assert.equal(fullJson.idle.taken_back_sol, 4360000);
  assert.doesNotMatch(fullBody, /undefined|NaN/);
  assert.equal(section(undefined)[0], '');
  assert.equal(section(undefined)[1].idle, undefined);
  const { wallet } = await import('../src/lib/edge/handlers.mjs');
  const key = '9vL28oEG95zcqAe2DRdA5nmv6jLiRbh8jj9Qbd9gxrH';
  const r = await wallet({ request: new Request(`https://stakemap.info/wallet/${key}`), env: {}, waitUntil() {} });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/wallet/#${key}`);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  // (the counter hears which page is open: no address, no searched words, no words of a post)
  const layout = fs.readFileSync(new URL('src/layouts/Layout.astro', root), 'utf8');
  const told = new Function(`return ${layout.match(/transformRequest:(function\(p\)\{.*?return p\})/)[1]}`)();
  assert.deepEqual(told({ n: 'pageview', u: `https://stakemap.info/wallet/#${key}` }), { n: 'pageview', u: 'https://stakemap.info/wallet/' });
  assert.equal(told({ u: `https://stakemap.info/?tab=validators&search=${key}&epoch=1122` }).u, 'https://stakemap.info/?tab=validators&epoch=1122');
  assert.equal(told({ u: 'https://stakemap.info/2026/', p: { url: 'https://x.com/intent/post?text=My%20words' } }).p.url, 'https://x.com/intent/post');
});

test('locked stake on the page of its validator: how much, which day, what it is of the whole', async () => {
  const { locksHere } = await import('../src/lib/edge/unlocks.mjs');
  const unlocks = { by_group: {
    LOCKED_FTX_2021: { [VOTE]: [['2026-12-07', 9e13], ['2027-01-07', 2e14], ['2027-02-07', 3e14]], other: [['2027-01-07', 5e14]] },
    LOCKED_OTHER: { [VOTE]: [['2027-01-07', 1e14], ['2027-03-01', 5e10]] },
  } };
  const x = locksHere(unlocks, { vote: VOTE, name: BAD, active: 3e15, today: '2027-01-01' });
  assert.deepEqual(x.json, { locked_sol: 600000, next: { date: '2027-01-07', sol: 300000 }, days: [{ date: '2027-01-07', sol: 300000 }, { date: '2027-02-07', sol: 300000 }] });
  assert.match(x.html, /600,000 SOL with .* are under a lockup, 20% of its stake\. The next part opens on 7 January 2027: 300,000 SOL, 10% of its stake\./);
  assert.match(x.md, /\| 7 February 2027 \| 300,000 \| 10% \|/);
  assert.doesNotMatch(x.html, /<script|undefined|NaN/);
  assert.equal(locksHere(unlocks, { vote: 'nobody', name: 'N', active: 1e15, today: '2027-01-01' }), null);
  assert.equal(locksHere(null, { vote: VOTE, name: 'N', active: 1e15, today: '2027-01-01' }), null);
  assert.equal(locksHere(unlocks, { vote: VOTE, name: 'N', active: 1e15, today: '2027-02-08' }), null);
  // (the words on where it comes from are the same in the app)
  const app = fs.readFileSync(new URL('public/dashboard-assets/stake-dashboard.js', root), 'utf8');
  for (const words of ['Sold to FTX and Alameda in 2021, it does not belong to them any more. Of what opened in 2025 and 2026, 93% left within a week.', 'Sold to Alameda in 2020, it lies with the estate of FTX, which took back every part before by the day after.']) {
    assert.ok(app.includes(words) && fs.readFileSync(new URL('src/lib/edge/unlocks.mjs', root), 'utf8').includes(words), words);
  }
});

test('a validator that does not vote says since when, and only after a whole epoch', async () => {
  const { silentOf } = await import('../src/lib/edge/handlers.mjs');
  const { validatorTexts } = await import('../src/lib/page-texts/page-texts.mjs');
  const now = Date.parse('2027-01-01T18:00:00Z');
  const file = { epoch: 1131, ts: '2027-01-01T17:58:00Z', validators: { a: [1100, 2.2e13, '2026-11-29'], b: [0, 3e13, null], c: [1131, 1e12, '2027-01-01'], d: [1130, 1e12, '2026-12-31'], e: [730, 9e11, null] } };
  assert.deepEqual(silentOf(file, 'a', now), { epoch: 1100, day: '2026-11-29' });
  assert.deepEqual(silentOf(file, 'b', now), { epoch: 0, day: null });
  for (const vote of ['c', 'd', 'nobody']) assert.equal(silentOf(file, vote, now), null);
  assert.equal(silentOf({ ...file, ts: '2027-01-01T16:30:00Z' }, 'a', now), null, 'an old file says nothing');
  assert.equal(silentOf(null, 'a', now), null);
  const say = (silent) => validatorTexts({ name: 'Node', vote: VOTE, active: 2.2e13, activating: 0, rank: 600, validators: 694, epoch: 1131, date: ts, stakers: [{ short: 'Jito', active: 2e13 }], other: null, silent });
  assert.equal(say(silentOf(file, 'a', now)).lead[1], 'It has not voted since 29 November 2026, so the stake here earns nothing.');
  assert.match(say(silentOf(file, 'a', now)).description, /^Node has 22,000 SOL of stake at epoch 1131\. It has not voted since 29 November 2026, so the stake here earns nothing\./);
  assert.equal(say(silentOf(file, 'b', now)).lead[1], 'It has not voted yet, so the stake here earns nothing.');
  assert.equal(say(silentOf(file, 'e', now)).lead[1], 'It has not voted for more than a year, so the stake here earns nothing.');
  assert.doesNotMatch(say(null).lead.join(' '), /voted/);
});

test('people stake through an app, and a part of the locked stake is nobody who stakes', async () => {
  const { validatorTexts } = await import('../src/lib/page-texts/page-texts.mjs');
  const say = (stakers) => validatorTexts({ name: 'Node', vote: VOTE, active: 1e16, activating: 0, rank: 6, validators: 694, epoch: 1131, date: ts, stakers, other: null }).lead[1];
  assert.equal(say([{ short: 'Ledger', inline: 'people who stake in the Ledger app', active: 9.9e15 }]), 'Its stake comes from people who stake in the Ledger app: 9,900,000 SOL, 99%.');
  assert.equal(say([{ short: 'Jito', active: 9.9e15 }]), 'The largest known staker is Jito (9,900,000 SOL, 99%).');
  assert.equal(say([{ short: 'Sold, 2021 (locked)', active: 9e15, origin: true }]), 'The largest part with a known origin is Sold, 2021 (locked) (9,000,000 SOL, 90%).');
  assert.match(say([{ short: 'Sold, 2021 (locked)', active: 5e15, origin: true }, { short: 'Jito', active: 4e15 }]), /^The largest parts with a known origin are Sold, 2021 \(locked\) .* and Jito /);
  // (the names of 1.01.2027: every one of them has its page, its colour here and in the app, and a sign)
  const app = fs.readFileSync(new URL('public/dashboard-assets/stake-dashboard.js', root), 'utf8');
  for (const group of ['APP_LEDGER', 'APP_EVERSTAKE', 'APP_TANGEM', 'APP_SOLFLARE', 'APP_SOLANA_MOBILE', 'APP_TRUST_WALLET', 'APP_PHANTOM', 'APP_BITGET', 'FUND_BITWISE', 'FUND_FIDELITY', 'FUND_GRAYSCALE', 'UPHOLD', 'SF_WALLETS']) {
    const page = PAGES.find((p) => p.group === group);
    assert.ok(page && page.known && page.proofs.every(([, url]) => url.startsWith('https://')), group);
    assert.ok(COLORS[group] && app.includes(`${group}: '${COLORS[group]}'`), `${group}: its colour`);
  }
  for (const sign of ['ledger', 'everstake', 'tangem', 'solflare', 'solana_mobile', 'trust_wallet', 'phantom_wallet', 'bitget_wallet', 'bitwise', 'fidelity', 'grayscale', 'uphold', 'sfdp']) for (const size of [96, 256]) assert.ok(fs.existsSync(new URL(`public/pool-logos/${size}/${sign}.webp`, root)), sign);
});

