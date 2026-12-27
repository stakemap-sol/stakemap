// The moves of stake as files: events/latest.json and events/by-group/<GROUP>.json,
// made with the rule of the app itself (cvStakeMoves in stake-dashboard.js), so
// the page of a validator, the page of a pool and the timeline of the network
// tell the same story. No dependencies, Node 20+.
//
//   node scripts/moves.mjs <folder with validators/*.json> <live.json> <out folder>
//
// The live file adds the current epoch: active stake does not change inside an
// epoch, so the moves ordered in the epoch that has just ended are known at once.
// 1,560 validators take about a second.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [from, liveFile, out] = process.argv.slice(2);
if (!from || !liveFile || !out) {
  console.error('usage: node scripts/moves.mjs <folder with validators/*.json> <live.json> <out folder>');
  process.exit(2);
}
const START_EPOCH = 820; // the first epoch of the open history
const LATEST_EPOCHS = 10;
const LATEST_MIN = 1000e9; // lamports, OTHER ten times as much
const app = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/dashboard-assets/stake-dashboard.js'), 'utf8');
const rule = app.slice(app.indexOf('    const MOVE_HERE_MIN'), app.indexOf('    const TL_WORDS'));
const stakeMoves = new Function(`${rule}; return cvStakeMoves;`)();

const validators = new Map();
for (const file of fs.readdirSync(from)) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}\.json$/.test(file)) continue;
  const d = JSON.parse(fs.readFileSync(path.join(from, file), 'utf8'));
  validators.set(d.vote, { vote: d.vote, name: d.name || '', epochs: d.epochs });
}
const live = JSON.parse(fs.readFileSync(liveFile, 'utf8'));
const current = live.metadata.epoch;
for (const v of live.validators) {
  const vote = v.info.vote_pubkey;
  if (!validators.has(vote)) validators.set(vote, { vote, name: '', epochs: [] });
  const d = validators.get(vote);
  d.name = v.info.name || d.name;
  d.epochs = d.epochs.filter((e) => e.epoch !== current);
  d.epochs.push({
    epoch: current,
    ts: live.metadata.timestamp_utc,
    active: v.totals.total_active_lamports,
    groups: Object.fromEntries((v.aggregations.by_group || v.aggregations.by_pool).map((g) => [g.name, [g.active_lamports, 0, 0]])),
  });
}

// Right after an epoch turns the live file is one epoch ahead of the history
// for a while. Files made then would skip an epoch, so the old ones stay.
const ready = live.validators.filter((v) => validators.get(v.info.vote_pubkey).epochs.at(-2)?.epoch === current - 1).length;
if (ready < live.validators.length / 2) {
  console.error(`the history does not hold epoch ${current - 1} yet: build it first, nothing written`);
  process.exit(1);
}

const groups = new Map();
const latest = [];
const put = (group, d, row) => {
  if (!groups.has(group)) groups.set(group, { names: {}, events: [] });
  const g = groups.get(group);
  g.names[d.vote] = d.name;
  g.events.push(row);
};
for (const d of validators.values()) {
  const epochs = d.epochs.map((e) => ({
    epoch: e.epoch,
    ts: e.ts,
    active: e.active,
    groups: Object.entries(e.groups || {}).map(([name, g]) => ({ name, active: g[0] || 0, activating: g[1] || 0, deactivating: g[2] || 0 })),
  }));
  if (!epochs.length) continue;
  const gone = epochs.at(-1).epoch < current;
  for (const m of stakeMoves(epochs, gone, epochs[0].epoch > START_EPOCH)) {
    if (m.type === 'passed') {
      put(m.name, d, [m.epoch, m.until, d.vote, 'passed', m.before, m.after, m.to]);
      put(m.to, d, [m.epoch, m.until, d.vote, 'passed', m.toBefore, m.toAfter, m.name]);
    } else put(m.name, d, [m.epoch, m.until, d.vote, m.type, m.before, m.after, null]);
    if (m.until >= current - LATEST_EPOCHS && m.change >= LATEST_MIN * (m.name === 'OTHER' ? 10 : 1)) {
      latest.push({ row: [m.epoch, m.until, d.vote, m.name, m.type, m.before, m.after, m.to || null], change: m.change, name: d.name });
    }
  }
}

const write = (file, data) => fs.writeFileSync(path.join(out, file), JSON.stringify(data));
fs.mkdirSync(path.join(out, 'by-group'), { recursive: true });
let files = 0;
for (const [group, g] of groups) {
  if (group === 'OTHER') continue;
  g.events.sort((a, b) => b[1] - a[1] || Math.abs(b[5] - b[4]) - Math.abs(a[5] - a[4]));
  write(`by-group/${group}.json`, { schema_version: 1, group, last_epoch: current - 1, names: g.names, fields: ['epoch', 'until', 'vote', 'type', 'before', 'after', 'other'], events: g.events });
  files += 1;
}
latest.sort((a, b) => b.row[1] - a.row[1] || b.change - a.change);
write('latest.json', {
  schema_version: 1,
  last_epoch: current - 1,
  names: Object.fromEntries(latest.map((x) => [x.row[2], x.name])),
  fields: ['epoch', 'until', 'vote', 'group', 'type', 'before', 'after', 'other'],
  events: latest.map((x) => x.row),
});
console.log(`${validators.size} validators, ${files} groups, ${latest.length} moves in the last ${LATEST_EPOCHS} epochs`);
