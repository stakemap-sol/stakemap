// The small files behind the pages of validators and stakers (src/lib/edge):
//   validators/<vote>.json     the history file with `current`, the epoch that runs now
//   validators/index.json      the index with the stake and the rank of the current epoch
//   stakers/<GROUP>.json       one pool, program or holder: its validators and its history
//   stakers/index.json         all of them on one line each
// Made from files that exist already, once per epoch right after it turns:
// active stake does not change inside an epoch. No dependencies, Node 20+.
//
//   node scripts/page-data.mjs <folder with validators/*.json and index.json> <live.json> <aggregated-history.json> <out folder>

import fs from 'node:fs';
import path from 'node:path';
import { cleanName } from '../src/lib/page-texts/page-texts.mjs';

const [from, liveFile, historyFile, out] = process.argv.slice(2);
if (!out) {
  console.error('usage: node scripts/page-data.mjs <validators folder> <live.json> <aggregated-history.json> <out folder>');
  process.exit(2);
}
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, x) => fs.writeFileSync(path.join(out, f), JSON.stringify(x));
const HELD = 1e8; // 0.1 SOL
const live = read(liveFile);
const history = read(historyFile).epochs;
const { epoch, timestamp_utc: ts } = live.metadata;
const ranked = [...live.validators].sort((a, b) => b.totals.total_active_lamports - a.totals.total_active_lamports);
const network = ranked.reduce((s, v) => s + v.totals.total_active_lamports, 0);

// Validators whose readable names are the same need the key in their titles as well.
// One with stake keeps its plain title when only former validators share its name.
const index = read(path.join(from, 'index.json'));
const readable = (name) => (cleanName(name) || '').toLowerCase();
const count = (names) => names.map(readable).filter(Boolean).reduce((m, n) => m.set(n, (m.get(n) || 0) + 1), new Map());
const listed = new Map(index.validators.map((r) => [r.vote, r.name]));
// A validator that changed its identity has no name on the chain until it publishes one again: the last known one speaks.
const nameOf = (v) => v.info.name || listed.get(v.info.vote_pubkey) || null;
const said = count(ranked.map(nameOf));
const ever = count(index.validators.map((r) => r.name));

const rankOf = new Map(ranked.map((v, i) => [v.info.vote_pubkey, i + 1]));
const liveOf = new Map(ranked.map((v) => [v.info.vote_pubkey, v]));
const files = new Map(fs.readdirSync(from).filter((f) => /^[1-9A-HJ-NP-Za-km-z]{32,44}\.json$/.test(f)).map((f) => [f.slice(0, -5), f]));
const before = new Map(); // group -> vote -> active stake one epoch ago
// Right after an epoch turns the live file is one epoch ahead of the history for
// a while. A comparison made then would tell that everybody has just arrived.
const lastOf = (vote) => files.has(vote) ? read(path.join(from, files.get(vote))).epochs.at(-1)?.epoch : null;
if (ranked.slice(0, 100).filter((v) => lastOf(v.info.vote_pubkey) === epoch - 1).length < 50) {
  console.error(`the history does not hold epoch ${epoch - 1} yet: build it first, nothing written`);
  process.exit(1);
}

fs.mkdirSync(path.join(out, 'validators'), { recursive: true });
fs.mkdirSync(path.join(out, 'stakers'), { recursive: true });
for (const vote of new Set([...files.keys(), ...liveOf.keys()])) {
  const v = liveOf.get(vote);
  const d = files.has(vote) ? read(path.join(from, files.get(vote))) : { schema_version: 1, cluster: 'mainnet-beta', vote, identity: v.info.identity_pubkey, name: v.info.name, aliases: [], name_changes: [], identity_changes: [], first_epoch: epoch, last_epoch: epoch, epochs_count: 0, epochs: [] };
  const last = d.epochs.at(-1);
  if (last && last.epoch === epoch - 1) for (const [g, a] of Object.entries(last.groups || {})) if (a[0] > 0) before.set(g, (before.get(g) || new Map()).set(vote, a[0]));
  d.same_name = ((v ? said : ever).get(readable(v ? nameOf(v) : d.name)) || 0) > 1;
  if (v) {
    const m = v.meta || null;
    d.identity = v.info.identity_pubkey;
    d.name = v.info.name || d.name;
    d.icon_url = v.info.icon_url || null;
    d.website = v.info.website || null;
    d.details = v.info.details || null;
    d.validators_count = ranked.length;
    d.current = {
      epoch, ts,
      active: v.totals.total_active_lamports, activating: v.totals.total_activating_lamports, deactivating: v.totals.total_deactivating_lamports,
      accounts: v.totals.total_stake_accounts, stake_rank: rankOf.get(vote),
      // the age of the vote account with this epoch in it, as the app counts it
      age: typeof m?.validator_age === 'number' ? m.validator_age + (m.epoch_credits > 0 ? 1 : 0) : null,
      groups: Object.fromEntries(v.aggregations.by_group.map((g) => [g.name, [g.active_lamports, g.activating_lamports, g.deactivating_lamports, g.count]])),
      // the compact form of meta that the history rows have
      meta: m && { commission: m.commission, commission_bps: m.commission_bps, client: m.client, version: m.version, delinquent: m.delinquent, jito: !!m.jito, bam: m.jito?.running_bam === true, mev_bps: m.jito?.mev_commission_bps ?? null, pf_bps: m.jito?.priority_fee_commission_bps ?? null },
    };
  }
  write(`validators/${vote}.json`, d);
}

const known = new Set(index.validators.map((r) => r.vote));
for (const v of ranked) if (!known.has(v.info.vote_pubkey)) index.validators.push({ vote: v.info.vote_pubkey, identity: v.info.identity_pubkey, name: v.info.name, first_epoch: epoch, last_epoch: epoch });
// A validator that is gone keeps the stake of its last epoch (the app shows it) and has no rank.
for (const r of index.validators) {
  if (liveOf.has(r.vote)) r.active_lamports = liveOf.get(r.vote).totals.total_active_lamports || 0;
  r.stake_rank = rankOf.get(r.vote) || null;
}
write('validators/index.json', { ...index, epoch, ts });

const now = new Map(); // group -> [[vote, name, active, activating, deactivating], ...]
for (const v of ranked) for (const g of v.aggregations.by_group) if (g.active_lamports + g.activating_lamports + g.deactivating_lamports > 0) now.set(g.name, [...(now.get(g.name) || []), [v.info.vote_pubkey, nameOf(v) || '', g.active_lamports, g.activating_lamports, g.deactivating_lamports]]);
const line = [];
for (const [group, rows] of now) {
  const defs = live.pool_definitions.filter((d) => d.group === group);
  const def = defs[0] || {};
  const was = before.get(group) || new Map();
  const list = rows.map((r) => [...r, was.get(r[0]) || 0]).sort((a, b) => b[2] - a[2]);
  const active = list.reduce((s, r) => s + r[2], 0);
  const previous = [...was.values()].reduce((s, x) => s + x, 0);
  const held = new Map(list.map((r) => [r[0], r[2]]));
  const past = history.filter((e) => e.pool_stats[group]?.active_lamports);
  if (group !== 'OTHER') {
    write(`stakers/${group}.json`, {
      schema_version: 1, group, epoch, ts, active, network, previous,
      joined: list.filter((r) => r[2] >= HELD && r[5] < HELD).length,
      left: [...was].filter(([vote, x]) => x >= HELD && (held.get(vote) || 0) < HELD).length,
      validators: list,
      keys: defs.map((d) => [d.type, d.public_key, d.short_name]),
      history: { epochs: past.map((e) => e.epoch), ts: past.map((e) => e.snapshot_timestamp_utc), active: past.map((e) => e.pool_stats[group].active_lamports), validators: past.map((e) => e.pool_stats[group].validator_count) },
    });
  }
  line.push([group, def.long_name || def.short_name || group, def.category || 'OTHER', def.image || '', def.url || '', active, list.filter((r) => r[2] >= HELD).length, previous]);
}
line.sort((a, b) => b[5] - a[5]);
write('stakers/index.json', { schema_version: 1, epoch, ts, network, validators: ranked.length, fields: ['group', 'name', 'category', 'image', 'url', 'active', 'validators', 'previous'], stakers: line });
console.log(`${rankOf.size} validators with stake, ${files.size} files, ${line.length} stakers, epoch ${epoch}`);
