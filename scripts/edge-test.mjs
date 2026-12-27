// The pages made at the edge, checked without Cloudflare.
//   node scripts/edge-test.mjs
// 1. The rule of a move in src/lib/edge/moves.mjs is the one of the app.
// 2. A name with HTML, quotes and "$&" in it stays text everywhere.
// 3. A page without `current`, without history, without a name is still a page.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { COLORS, bands, readStakerList, usePages } from '../src/lib/edge/kit.mjs';
import { withCard } from '../src/lib/edge/handlers.mjs';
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

test('one set of colours, and a land with its seasons', () => {
  const app = fs.readFileSync(new URL('public/dashboard-assets/stake-dashboard.js', root), 'utf8');
  const block = app.slice(app.indexOf('    const STAKER_COLORS = {'), app.indexOf('    };', app.indexOf('    const STAKER_COLORS = {')));
  const theirs = Object.fromEntries([...block.matchAll(/([A-Z0-9_]+): '(#[0-9A-Fa-f]{6})'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual({ ...COLORS }, { ...theirs, OTHER: '#8A94A6' });
  const dates = ['2026-11-27', '2026-11-29', '2026-12-01', '2026-12-03', '2027-03-02'].map((d) => `${d}T00:00:00Z`);
  const svg = bands('t', [{ key: 'JITO_POOL', name: 'Jito', values: [1, 0, 3, 4, 5] }], 'a', 'b', dates);
  assert.equal((svg.match(/class="skin"/g) || []).length, 1); // (autumn has one epoch with stake, that is no line)
  assert.match(svg, /class="edge" d="M500 \d+L750 \d+L1000 \d+"/);
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
  assert.doesNotMatch(bands('t', [{ key: 'X', name: 'x', values: [0, 0, 0] }], 'a', 'b', dates.slice(0, 3)), /NaN|undefined|Infinity|class="skin"/);
});
