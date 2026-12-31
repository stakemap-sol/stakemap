// StakeMap for assistants (/mcp), checked without Cloudflare and without the network.
//   node scripts/mcp-test.mjs
// 1. Both ways to speak the protocol: every message for itself (2026-07-28) and with `initialize` (before).
// 2. Every tool answers with its source, also when half of the files is not there.
// 3. Names stay data, wrong questions get an answer in words.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { usePages } from '../src/lib/edge/kit.mjs';
import { LEGACY, MODERN, mcp, tools } from '../src/lib/edge/mcp.mjs';
import PAGES from '../src/lib/page-texts/staker-pages.json' with { type: 'json' };
import PROGRAMS from '../src/lib/page-texts/delegation-programs.json' with { type: 'json' };

usePages(PAGES, PROGRAMS);
const VOTE = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub';
const NODE = 'CTwsruptUccEtZGNxBDbuusHYxkBX3P6ndrxVjSG213y';
const OTHER = '9QU2QSxhb24FUX3Tu2FpczXjpK3VYrvRudywSZaM29mF';
const EVIL = 'Two | bars\n## and a heading';
const ts = '2026-12-27T04:21:12+00:00';
const epochs = [1124, 1125].map((epoch, i) => ({ epoch, ts: `2026-12-2${6 + i}T10:00:00+00:00`, active: 5e13, activating: 0, deactivating: 0, stake_rank: 341, groups: { JITO_POOL: [2e13, 0, 0], OTHER: [3e13, 0, 0] } }));
const MUST = {
  'validators/index.json': { validators: [
    { vote: VOTE, identity: NODE, name: 'CryptoVik', aliases: [{ name: 'Old Name' }], former_identities: [], last_epoch: 1125, active_lamports: 5e13, stake_rank: 341 },
    { vote: OTHER, identity: 'x', name: EVIL, last_epoch: 1125, active_lamports: 9e13, stake_rank: 200 },
  ] },
  'stakers/index.json': { epoch: 1126, ts, network: 4e17, validators: 691,
    fields: ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'],
    stakers: [['JITO_POOL', 'Jito Stake Pool', 'PERFORMANCE_POOLS', 'https://x/imgs/jito.svg', 'https://jito.network', 9e15, 416, 9e15], ['OTHER', 'Other', 'OTHER', '', '', 2e17, 640, 2e17]] },
  [`validators/${VOTE}.json`]: { vote: VOTE, identity: NODE, name: 'CryptoVik', name_changes: [], epochs, validator_age: 737 },
  'stakers/JITO_POOL.json': { group: 'JITO_POOL', epoch: 1126, ts, active: 9e15, network: 4e17, previous: 9e15, joined: 0, left: 0, validators: Array.from({ length: 40 }, (_, i) => [`${VOTE.slice(0, 40)}${String.fromCharCode(65 + (i >> 4))}${String.fromCharCode(97 + (i % 16))}`, `V${i}`, 9e15 / 40, 0, 0, 9e15 / 40]), history: { epochs: [1124, 1125], ts: [ts, ts], active: [9e15, 9e15], validators: [416, 416] } },
  'events/latest.json': { last_epoch: 1125, names: { [VOTE]: 'CryptoVik', [OTHER]: EVIL }, fields: ['epoch', 'until', 'vote', 'group', 'type', 'before', 'after', 'other', 'why'],
    events: [[1123, 1125, VOTE, 'JITO_POOL', 'more', 1e13, 2e13, null, 'filled up to the equal share'], [1125, 1125, OTHER, 'JITO_POOL', 'left', 2e13, 0, null, null], [1125, 1125, OTHER, 'JITO_POOL', 'passed', 2e13, 1e13, 'OTHER', null]] },
  'digest/latest.json': { title: 'Epoch 1125: a quiet one', text: ['Nothing much.'] },
  'digest/week.json': { title: 'The week', text: ['A quiet one.'] },
  'unlocks.json': { days: [{ date: '2020-01-01', lamports: 1e12, accounts: 1 }, { date: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), lamports: 7e12, accounts: 2 }] },
  'yields/latest.json': { epoch: 1125, ranked_from: 10000, ranked_all: 412, thousand_median: 1085.97, network: { 30: { median: 5.08, best_tenth: 5.37 } },
    fields: ['vote', 'stake', 'commission', 'mev_commission', 'year30', 'year90', 'thousand', 'place', 'commission_max', 'mev_commission_max'],
    validators: [[VOTE, 50000, 0, 0, 5.28, 5.2, 1089.7, 109, 0, 0], [OTHER, 90000, 5, 1000, 4.9, null, null, 300, 5, 1000]] },
};
const MORE = {
  'programs/offers.json': { programs: { jito: { group: 'JITO_POOL', epoch: 1125, offers: [{ key: 'share', label: 'Equal share', how: 'A seat is worth 24,734 SOL.' }] } } },
  'programs/reach.json': { programs: { marinade: { name: 'Marinade', epoch: 1126, validators: 1, one_change: 1 }, jito: { name: 'Jito stake pool', epoch: 1125, validators: 1, one_change: 1 } }, fields: ['vote', 'program', 'lamports', 'needs', 'text'],
    rows: [[VOTE, 'marinade', 3e13, ['bond'], 'Fund a bond of 7 SOL.'], [OTHER, 'jito', 2.7e13, ['bam'], 'Stay connected to BAM.']] },
  [`programs/by-validator/${VOTE}.json`]: { vote: VOTE, reach: [{ program: 'marinade', name: 'Marinade', group: 'MARINADE', epoch: 1126, lamports: 3e13, needs: [], text: 'Fund a bond of 7 SOL.' }], testnet: { good: 10, of: 10, needed: 5, outlook: { label: 'Ready' } }, programs: {
    jito: { name: 'Jito stake pool', group: 'JITO_POOL', epochs: [{ epoch: 1125, state: 'in', label: 'Has a seat', rank: 42, of: 312, target: 2e13, actual: 2e13, parts: [{ key: 'share', label: 'Equal share', lamports: 2e13 }], issues: [], checks: [{ label: 'Commission', rule: 'max', value: 0, limit: 5, unit: '%', ok: true }] }] },
    marinade: { name: 'Marinade', group: 'MARINADE', epochs: [{ epoch: 1126, state: 'no', label: 'Bond too small', target: 0, actual: 0, parts: [], issues: [{ key: 'bond', label: 'Bond too small for stake', value: 1.97, limit: 7 }], needs: { bid: 0.0155, bond: 7, stake: 3e13, cost: 0.46 }, coming: [{ key: 'x', label: 'Votes in time', from: '2027-01-04', value: 90, limit: 99, rule: 'min' }], checks: [] }] } } },
  [`alerts/${VOTE}.json`]: { alerts: [{ open: true, title: 'A warning', text: 'Look at it.' }, { open: false, title: 'An old one', text: 'Over.' }] },
  [`yields/by-validator/${VOTE}.json`]: { now: { year30: 5.28, median30: 5.08, place: 109, ranked: 547, thousand: 1089.7, thousand_median: 1085.97, place_all: 11, ranked_all: 412 } },
  'yields/pools.json': { pools: [{ group: 'JITO_POOL', symbol: 'JitoSOL', year30: 5.1, thousand: 1080, sol_withdraw_fee: 0.1 }] },
};
let files = {};
globalThis.fetch = async (url) => {
  const path = String(url).replace('https://data.stakemap.info/v1/mainnet-beta/', '');
  if (files === null) return new Response('down', { status: 503 });
  return files[path] ? Response.json(files[path]) : new Response('', { status: 404 });
};
console.error = () => {};

const META = 'io.modelcontextprotocol/';
let id = 0;
async function send(body, headers = {}, method = 'POST') {
  const r = await mcp({ request: new Request('https://stakemap.info/mcp', { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) }) });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, json: /json/.test(r.headers.get('content-type') || '') ? JSON.parse(text) : null };
}
const old = (method, params, headers) => send({ jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) }, headers);
const now = (method, params = {}, headers = {}, about = {}) => send(
  { jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: { [`${META}protocolVersion`]: MODERN, [`${META}clientCapabilities`]: {}, ...about } } },
  { 'MCP-Protocol-Version': MODERN, 'Mcp-Method': method, ...(params.name ? { 'Mcp-Name': params.name } : {}), ...headers },
);
const ask = async (name, args = {}) => (await old('tools/call', { name, arguments: args })).json.result;
const say = async (name, args) => (await ask(name, args)).content[0].text;

test('as before: initialize, then the tools', async () => {
  for (const version of LEGACY) assert.equal((await old('initialize', { protocolVersion: version, capabilities: {} })).json.result.protocolVersion, version);
  const hello = (await old('initialize', { protocolVersion: '1999-01-01' })).json.result;
  assert.equal(hello.protocolVersion, LEGACY[0]);
  assert.equal(hello.serverInfo.name, 'stakemap');
  assert.equal((await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.deepEqual((await old('ping')).json.result, {});
  assert.equal((await old('tools/list', {}, { 'MCP-Protocol-Version': '2025-06-18' })).json.result.tools.length, tools().length);
  assert.equal((await old('no/such')).json.error.code, -32601);
  const two = await send([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/x' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]);
  assert.deepEqual(two.json.map((x) => x.id), [1, 2]);
});

test('since 2026-07-28: every message says its version', async () => {
  const about = (await now('server/discover')).json.result;
  assert.equal(about.resultType, 'complete');
  assert.deepEqual(about.supportedVersions, [MODERN, ...LEGACY]);
  assert.equal(about._meta[`${META}serverInfo`].name, 'stakemap');
  const list = (await now('tools/list')).json.result;
  assert.ok(list.ttlMs > 0 && list.cacheScope === 'public');
  for (const [r, status, code] of [
    [await now('ping'), 404, -32601],
    [await now('initialize'), 404, -32601],
    [await now('tools/list', {}, { 'Mcp-Method': 'ping' }), 400, -32020],
    [await now('tools/list', {}, { 'MCP-Protocol-Version': '2025-11-25' }), 400, -32020],
    [await now('tools/list', {}, { 'MCP-Protocol-Version': '2030-01-01' }, { [`${META}protocolVersion`]: '2030-01-01' }), 400, -32022],
    [await now('tools/list', {}, {}, { [`${META}clientCapabilities`]: undefined }), 400, -32602],
    [await now('tools/call', { name: 'network' }, { 'Mcp-Name': 'other' }), 400, -32020],
    [await old('tools/list', {}, { 'MCP-Protocol-Version': MODERN }), 400, -32602],
  ]) assert.deepEqual([r.status, r.json.error.code], [status, code]);
  files = MUST;
  const r = await now('tools/call', { name: 'network' }, { 'Mcp-Name': `=?base64?${btoa('network')}?=` });
  assert.equal(r.json.result.isError, false);
});

test('one address, one method, open to every page', async () => {
  for (const method of ['GET', 'DELETE']) {
    const r = await send(null, {}, method);
    assert.equal(r.status, 405);
    assert.match(r.headers.get('allow'), /POST/);
  }
  const r = await send(null, {}, 'OPTIONS');
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal((await send('{')).json.error.code, -32700);
  assert.equal((await send('[]')).status, 400);
  assert.equal((await send({ jsonrpc: '1.0', id: 1, method: 'ping' })).status, 400);
  assert.equal((await send(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${'y'.repeat(70000)}"}}`)).status, 413);
});

test('the tools: read only, one way to call each', () => {
  assert.equal(new Set(tools().map((t) => t.name)).size, tools().length);
  for (const t of tools()) {
    assert.ok(t.annotations.readOnlyHint && !t.annotations.destructiveHint && t.title && t.description.length > 60);
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.doesNotMatch(JSON.stringify(t), /[\u2010-\u2027\u2190-\u21ff]/);
  }
});

const ALL = [['validator', { validator: 'cryptovik' }], ['validator', { validator: VOTE }], ['validator', { validator: NODE }], ['validator', { validator: 'old name' }], ['staker', { name: 'jitosol' }], ['staker', { name: 'Jito', validators: 3 }],
  ['stake_within_reach', { validator: 'CryptoVik' }], ['delegation_programs', {}], ['delegation_programs', { program: 'jito' }], ['stake_moves', {}], ['stake_moves', { validator: 'CryptoVik' }], ['stake_moves', { staker: 'jito', direction: 'out', limit: 1 }],
  ['what_changed', {}], ['what_changed', { period: 'week' }], ['yields', {}], ['yields', { validators: ['CryptoVik', OTHER] }], ['network', {}], ['unlocks', {}], ['unlocks', { days: 1 }]];

test('every answer has its source, with all files and with the most needed ones', async () => {
  for (const have of [{ ...MUST, ...MORE }, MUST]) {
    files = have;
    for (const [name, args] of ALL) {
      if (have === MUST && name === 'stake_within_reach') continue; // says that it is not published yet, see below
      const r = await ask(name, args);
      const text = r.content[0].text;
      assert.equal(r.isError, false, `${name} ${JSON.stringify(args)}: ${text}`);
      assert.match(text, /StakeMap/, name);
      assert.match(text, /https:\/\/stakemap\.info/, name);
      assert.doesNotMatch(text, /undefined|NaN|\[object|null/, `${name} ${JSON.stringify(args)}`);
    }
  }
});

test('what the answers say', async () => {
  files = { ...MUST, ...MORE };
  const v = await say('validator', { validator: 'CryptoVik' });
  assert.match(v, /## What moves or is at risk now\n\n- A warning\. Look at it\.\n/);
  assert.doesNotMatch(v, /An old one/);
  // (the page itself says what is within reach and what a staker earned, once)
  assert.equal((v.match(/Fund a bond of 7 SOL\./g) || []).length, 1);
  assert.match(v, /## How could CryptoVik get more stake\?/);
  assert.match(v, /1,000 SOL staked with CryptoVik in July 2025 are 1,089\.70 SOL today, place 11 of the 412 validators/);
  assert.match(await say('yields', { validators: ['CryptoVik'] }), new RegExp(`https://stakemap\\.info/yields/\\?compare=${VOTE}`));
  const s = await say('delegation_status', { validator: 'CryptoVik' });
  assert.match(s, /## Marinade, epoch 1126: Bond too small/);
  assert.match(s, /In the way: Bond too small for stake \(1\.97, asked for 7\)/);
  assert.match(s, /## Stake within reach\n\n- Marinade, 30,000 SOL more\. Fund a bond of 7 SOL\./);
  assert.match(await say('stake_within_reach', { program: 'jito' }), /epoch 1125: 1 validators, 1 of them[\s\S]*\| Two\s+bars ## and a heading \| \w+ \| Jito stake pool \| 27,000 \| Stay connected to BAM\. \|/);
  assert.match(await say('stake_within_reach', { program: 'nothing' }), /There are: Marinade, Jito stake pool\./);
  assert.match(s, /begins on 2027-01-04: Votes in time/);
  assert.match(await say('delegation_programs', { program: 'jito' }), /A seat is worth 24,734 SOL\./);
  assert.match(await say('staker', { name: 'Jito', validators: 3 }), /\(37 smaller validators are not listed here/);
  const moves = await say('stake_moves', { staker: 'jito' });
  assert.match(moves, /passed to stake without a known owner, still active/);
  assert.match(moves, /filled up to the equal share/);
  assert.match(await say('unlocks', {}), /7,000 SOL are staked and locked\. In the next 60 days 7,000 SOL open\./);
  assert.match(await say('delegation_status', { validator: OTHER }), /No delegation program says anything/);
  assert.match(await say('stake_within_reach', { validator: OTHER }), /No change that is in its own hands/);
  files = MUST;
  for (const args of [{ validator: OTHER }, {}]) assert.match(await say('stake_within_reach', args), /not published yet/);
});

test('search and fetch in the shape that research modes read', async () => {
  files = { ...MUST, ...MORE };
  const r = await ask('search', { query: 'CryptoVik' });
  assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
  assert.deepEqual(r.structuredContent.results.map((x) => x.id), [VOTE]);
  assert.deepEqual((await ask('search', { query: 'nobody at all' })).structuredContent, { results: [] });
  for (const id of [VOTE, 'jito']) {
    const page = (await ask('fetch', { id })).structuredContent;
    assert.ok(page.id === id && page.title && page.text.length > 200 && page.url.startsWith('https://stakemap.info/'));
  }
});

test('a wallet: where it stakes, what leaves, what lies idle', async () => {
  const mark = crypto.createHash('sha256').update(NODE).digest('hex');
  const put = (rows, idle) => { files = { ...MUST, ...MORE, 'wallets/votes-1125.json': { epoch: 1125, votes: [OTHER, VOTE] }, [`wallets/${mark.slice(0, 3)}.json`]: { epoch: 1125, votes_file: 'votes-1125.json', wallets: rows ? { [mark.slice(3, 19)]: rows } : {}, idle: idle ? { [mark.slice(3, 19)]: idle } : {} } }; };
  put([[1, 100e9, 50e9], [0, 30e9, 0, 30e9, 12e9]], [75e9, 2]);
  const text = await say('wallet', { address: `the wallet ${NODE} please` });
  assert.match(text, /180 SOL with 2 validators at the end of epoch 1125\./);
  assert.match(text, /\| CryptoVik \| Fhks\w+ \| 150 \| active, 50 begin with the next epoch \| 5\.28% \| 0% \| 0% \|/);
  assert.match(text, /\| 30 \| active, 30 leave with the next epoch, 12 still locked \| 4\.90% \| 5% \| 10% \|/);
  assert.match(text, /- 75 SOL lie in 2 stake accounts of this wallet without a validator/);
  put(null, [70e9, 1]);
  assert.match(await say('wallet', { address: NODE }), /^Nothing of the wallet \w+ is staked now\. 70 SOL lie in 1 stake account of/);
  put(null, null);
  assert.match(await say('wallet', { address: NODE }), /has no native stake/);
  assert.match(await say('wallet', { address: 'mine' }), /no address of a Solana wallet/);
  files = MUST;
  assert.match(await say('wallet', { address: NODE }), /not published yet/);
});

test('the year: a validator, a pool, the network', async () => {
  const head = { year: 2026, first_epoch: 904, last_epoch: 1125, from: '2026-01-01T03:59:00+00:00', to: '2026-12-27T04:21:00+00:00', whole: false };
  files = { ...MUST, 'year/2026.json': { ...head, earned: 17155150, kept: 6092302, kept_full: 5457587, full_commission: 114, median_thousand: 1054.33, signs: { zero: 119, new: 177 },
    stakers: [['OTHER', 1e17, 2e17, 9, 9], ['JITO_POOL', 9e15, 9.7e15, 331, 300], ['KRAKEN', 7e15, 6e15, 2, 2]], pools_ranked: 44, pools_median_thousand: 1053.75,
    pools_fields: ['group', 'name', 'symbol', 'earned', 'thousand', 'place', 'stake_first', 'stake', 'validators_first', 'validators', 'joined', 'ever', 'began', 'signs'],
    pools: [['JITO_POOL', 'Jito Stake Pool', 'JitoSOL', 560394.97, 1052.77, 25, 14.2e15, 9.7e15, 331, 300, 122, 539, false, ['wide']]] },
  [`year/2026/${VOTE}.json`]: { ...head, vote: VOTE, name: 'CryptoVik', active_now: true, earned: 8482.1, earned_mev: 120.5, thousand: 1056.61, place: 69, of: 489, median_thousand: 1054.33, stake_first: 1.2e14, stake: 1.5e14, stake_high: [1100, 1.9e14],
    commission_max: 0, mev_commission_max: 0, givers: ['JITO_POOL'], joined: [['JITO_POOL', 1090]], signs: ['zero', 'every'] } };
  const mine = await say('year', { validator: 'CryptoVik' });
  assert.match(mine, /Its stakers earned 8,482\.10 SOL/);
  assert.match(mine, /1,056\.61 SOL now, place 69 of 489 validators; the median validator made 1,054\.33/);
  assert.match(mine, /Came in 2026: Jito[^\n]*\(epoch 1090\)/);
  assert.match(mine, /- 0% commission and 0% MEV commission in every epoch\n- rewards in every epoch/);
  assert.match(mine, new RegExp(`cards/2026/${VOTE}\\.jpg`));
  const pool = await say('year', { pool: 'JitoSOL' });
  assert.match(pool, /The holders of JitoSOL earned 560,394\.97 SOL/);
  assert.match(pool, /place 25 of 44 pools; the median pool made 1,053\.75/);
  assert.match(pool, /It funds 300 validators with 100 SOL or more, 122 of them not when the year opened; 539 at any time/);
  assert.match(pool, /cards\/2026\/JITO_POOL\.jpg/);
  const all = await say('year', {});
  assert.match(all, /All stake earned about 23\.2M SOL: 17\.2M reached the stakers, 6\.1M stayed with the validators/);
  assert.match(all, /114 validators that take 100%/);
  assert.match(all, /\| JitoSOL \| Jito[^|]* \| 560,394\.97 \| 1,052\.77 \| 300 \|/);
  assert.doesNotMatch(all, /Kraken/i); // who staked less is not listed
  assert.match(await say('year', { validator: OTHER }), /had no stake in the part of 2026/);
  // when the year is over it is told as what it was
  const end = { last_epoch: 1130, to: '2027-01-01T12:50:12+00:00', whole: true };
  files = { ...files, 'year/2026.json': { ...files['year/2026.json'], ...end }, [`year/2026/${VOTE}.json`]: { ...files[`year/2026/${VOTE}.json`], ...end } };
  for (const words of [await say('year', { validator: 'CryptoVik' }), await say('year', { pool: 'JitoSOL' }), await say('year', {})]) {
    assert.match(words, /Epochs 904 to 1130, from 2026-01-01 to 2027-01-01, the whole year\./);
    assert.doesNotMatch(words, /\bnow\b|goes on|It funds|undefined|NaN/);
  }
  files = MUST;
  assert.match(await say('year', {}), /not published yet/);
});

test('names stay data', async () => {
  files = { ...MUST, ...MORE };
  for (const text of [await say('stake_moves', {}), await say('yields', {}), await say('validator', { validator: 'zz | \n # x' })]) {
    assert.doesNotMatch(text, /\n## and a heading/);
    for (const line of text.split('\n').filter((l) => l.startsWith('| Two'))) assert.doesNotMatch(line, /Two \| bars/);
  }
});

test('a wrong question gets an answer in words, a missing file an apology', async () => {
  files = { ...MUST, ...MORE };
  for (const [name, args, words] of [
    ['validator', {}, /"validator" is missing/], ['validator', { validator: 5 }, /must be a text/], ['validator', { name: 'x' }, /"validator" is missing/],
    ['network', { x: 1 }, /There is no argument "x"/], ['unlocks', { days: 0 }, /whole number from 1/], ['stake_moves', { direction: 'up' }, /must be one of: all, in, out/],
    ['yields', { validators: Array(11).fill('a') }, /at most 10 names/],
  ]) {
    const r = await ask(name, args);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, words);
  }
  assert.match(await say('validator', { validator: 'nobody' }), /No validator is called "nobody"/);
  assert.match(await say('staker', { name: 'nobody' }), /Nobody called "nobody"/);
  assert.match(await say('what_changed', { period: '900' }), /There is no story of epoch 900/);
  assert.equal((await old('tools/call', { name: 'no_such' })).json.error.code, -32602);
  files = null;
  for (const name of ['network', 'stake_moves', 'yields', 'what_changed', 'unlocks', 'delegation_programs']) {
    const r = await ask(name);
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /not available right now/);
  }
});

test('questions that a person can pick', async () => {
  const { prompts } = (await old('prompts/list')).json.result;
  for (const p of prompts) {
    const args = Object.fromEntries((p.arguments || []).map((a) => [a.name, 'CryptoVik']));
    const r = (await old('prompts/get', { name: p.name, arguments: args })).json.result;
    assert.match(r.messages[0].content.text, /StakeMap/);
    if (p.arguments) assert.match(r.messages[0].content.text, /CryptoVik/);
  }
  assert.equal((await old('prompts/get', { name: 'more_stake' })).json.error.code, -32602);
});
