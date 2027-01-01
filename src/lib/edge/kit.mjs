// Small parts of the pages made at the edge: numbers, names, tables, the chart.
// Pure functions, no I/O.

import { MONTHS, fmtDate, fmtShare, fmtShort, fmtSol } from '../page-texts/page-texts.mjs';

export const HOME = 'https://stakemap.info';
export const DATA = 'https://data.stakemap.info/v1/mainnet-beta';
export const HELD = 1e8; // 0.1 SOL: below it a delegation does not count
export const FUNDED = 100e9; // many pools leave about 1 SOL with validators they do not fund
/**
 * The validators that hold stake now. The index of the running epoch (it says
 * `epoch`) gives a rank to them alone; the one of finished epochs keeps for
 * every validator the rank of the last epoch it was seen in.
 */
export const withStake = (index) => index.validators.filter((v) => (index.epoch ? v.stake_rank : v.last_epoch === index.last_epoch) && v.active_lamports > 0);
export const START_EPOCH = 820;

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
export const share = (part, whole) => fmtShare(part, whole).replace('less than ', '<').replace('more than ', '>');
export const signed = (lamports) => `${lamports > 0 ? '+' : lamports < 0 ? '-' : ''}${fmtSol(Math.abs(lamports))}`;
export const day = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`; };
export const month = (iso) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
export { fmtDate, fmtShare, fmtShort, fmtSol };

// ---- stakers -------------------------------------------------------------

// src/lib/page-texts/staker-pages.json comes in from outside: the builder of
// Cloudflare Pages and Node want the import of a JSON file written differently.
let PAGES = [];
let PROGRAMS = [];
let BY_GROUP = new Map();
let BY_SLUG = new Map();
export function usePages(pages, programs = PROGRAMS) {
  PAGES = pages;
  PROGRAMS = programs; // delegation-programs.json: what every program asks for
  BY_GROUP = new Map(pages.filter((p) => p.group).map((p) => [p.group, p]));
  BY_SLUG = new Map(pages.map((p) => [p.slug, p]));
}
export const pageOfSlug = (slug) => BY_SLUG.get(slug) || null;
export const allPages = () => PAGES;
export const programTexts = () => PROGRAMS;
export const programText = (slug) => PROGRAMS.find((p) => p.slug === slug) || null;

// A pool that the registry has and nobody has written about yet still has its
// page: name, numbers and past come from the data, the address from its group.
const NO_PAGE = new Set(['OTHER']);
const WHAT = {
  DELEGATION_PROGRAMS: 'a program that delegates stake to Solana validators', CEX_POOL: 'an exchange that stakes SOL', DEX_POOL: 'a DeFi protocol that stakes SOL',
  THROUGH_AN_APP: 'an app through which people stake SOL', FUNDS_AND_COMPANIES: 'a fund or company that stakes SOL',
  OWN_STAKES: 'stake that comes from validators themselves', BIG_OLD_LOCK_STAKES: 'a large holder of staked SOL',
};
// A part of the locked stake says where it came from, not whose it is today: nobody "stakes" there.
function lockWords({ group, name }) {
  const state = /^(LOCKED|ONCE)_/.exec(group)?.[1];
  if (!state) return {};
  const own = String(name || group).replace(/ \((once locked|locked)\)$/, '');
  const how = state === 'ONCE' ? 'that was locked once and is still staked, on' : 'under a lockup that still runs, staked on';
  return { what: state === 'ONCE' ? 'SOL that was locked once and is still staked' : 'staked SOL under a lockup that still runs',
    says: '{sol} SOL of it is on {n} validators', describe: `${own}: {sol} SOL ${how} {n} Solana validators`,
    ...(/_FTX_/.test(group) ? { note: 'It does not belong to them any more.' } : {}) };
}
function pagesOf(rows) {
  rows.forEach((r) => {
    const slug = String(r.group).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!slug || BY_GROUP.has(r.group) || BY_SLUG.has(slug) || NO_PAGE.has(r.group) || !(r.active >= 1e9) || PAGES.some((p) => p.groups?.includes(r.group))) return;
    const page = { group: r.group, slug, name: r.name || r.group, what: WHAT[r.category] || 'a stake pool on Solana', ...lockWords(r), byData: true };
    PAGES = [...PAGES, page];
    BY_GROUP.set(r.group, page);
    BY_SLUG.set(slug, page);
  });
}
// Signs that are drawn while the registry still names a plain picture.
const SIGNS = { IA_SOL: 'iasol', PHASE_YIELD: 'yield', FUSE_SOL: 'fusesol', HYLO_SOL_PLUS: 'hylosol_plus' };

/** Names under which stake can grow although nobody staked more: the rest, many small ones together, and stake whose lockup ended, which only goes from one name to another. */
export const notOneStaker = (group) => /^(?:OTHER|SELF_STAKE|MINOR_POOL|(?:ONCE|LOCKED)_.+)$/.test(group);
/** Name, address and logo of a staker; `list` is stakers/index.json. */
export function stakerOf(group, list) {
  const page = BY_GROUP.get(group);
  const row = list?.byGroup?.get(group);
  const file = (row?.image || '').split('/').pop().split('?')[0].replace(/\.[a-z0-9]+$/i, '');
  const stem = row && SIGNS[group] ? SIGNS[group] : file === 'default' ? '' : file;
  return {
    group,
    page: page || null,
    name: group === 'OTHER' ? 'Stake without a known owner' : page?.name || row?.name || group,
    href: page ? `/stakers/${page.slug}/` : null,
    logo: stem ? `/pool-logos/96/${stem}.webp` : null,
    category: row?.category || 'OTHER',
  };
}

/** The same on the page of ONE validator: its own stake is "Self-stake" there, not "Self-stake of validators". */
export function stakerHere(group, list) {
  const s = stakerOf(group, list);
  return group === 'SELF_STAKE' && s.page?.short ? { ...s, name: s.page.short } : s;
}

export function readStakerList(raw) {
  const at = Object.fromEntries(raw.fields.map((f, i) => [f, i]));
  const rows = raw.stakers.map((r) => ({
    // (the stake of the founders stands with the large holders)
    group: r[at.group], name: r[at.name], category: /^FOUNDERS_/.test(r[at.group]) ? 'BIG_OLD_LOCK_STAKES' : r[at.category], image: r[at.image], url: r[at.url],
    active: r[at.active], validators: r[at.validators], previous: r[at.previous],
    funded: r[at.funded] ?? null, median: r[at.median] ?? null, // with 100 SOL or more, and the middle one of them
  }));
  pagesOf(rows);
  return { ...raw, rows, byGroup: new Map(rows.map((r) => [r.group, r])) };
}

export const CATEGORIES = {
  DELEGATION_PROGRAMS: 'Delegation programs',
  PERFORMANCE_POOLS: 'Performance pools',
  COMMUNITY_POOLS: 'Community pools',
  PAID_STAKEPOOLS: 'Paid stake pools',
  PRIVATE_STAKEPOOLS: 'Private stake pools',
  CEX_POOL: 'Exchanges',
  THROUGH_AN_APP: 'Through an app',
  FUNDS_AND_COMPANIES: 'Funds and companies',
  DEX_POOL: 'DeFi protocols',
  MINOR_POOLS: 'Small pools',
  OWN_STAKES: 'Self-stake',
  BIG_OLD_LOCK_STAKES: 'Large holders',
};
export const categoryTitle = (key) => CATEGORIES[key] || String(key || 'Other').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

// ---- validators ------------------------------------------------------------

const CLIENTS = {
  agave: 'Agave', agavebam: 'Jito BAM', jitobam: 'Jito BAM', jitolabs: 'Jito', jito: 'Jito', harmonicagave: 'Harmonic Agave', harmonicfiredancer: 'Harmonic Firedancer',
  firedancer: 'Firedancer', firebam: 'Firedancer BAM', frankendancer: 'Frankendancer', rakurai: 'Rakurai', raiku: 'Raiku', sig: 'Sig', paladin: 'Paladin', agavepaladin: 'Paladin', mithril: 'Mithril',
};
export function setupOf(meta) {
  if (!meta) return {};
  const client = typeof meta.client === 'string' && !/^unknown/i.test(meta.client) ? CLIENTS[meta.client.toLowerCase().replace(/[^a-z0-9]/g, '')] || meta.client : null;
  const version = typeof meta.version === 'string' && meta.version.toLowerCase() !== 'unknown' ? meta.version : null;
  const bps = typeof meta.commission_bps === 'number' ? meta.commission_bps : typeof meta.commission === 'number' ? meta.commission * 100 : null;
  return { client, version, commission: bps === null ? undefined : bps / 100, mevCommission: meta.jito && typeof meta.mev_bps === 'number' ? meta.mev_bps / 100 : undefined };
}

// ---- parts of a page -------------------------------------------------------

const initials = (name) => {
  const words = String(name).split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || words[0]?.[1] || '')).toUpperCase();
};
export const face = (name, src, cls = '') =>
  `<span class="face ${cls}" aria-hidden="true">${esc(initials(name))}${src ? `<img src="${esc(src)}" alt="" width="36" height="36" loading="lazy" decoding="async" onerror="this.remove()">` : ''}</span>`;
export const link = (href, text) => (href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text));

/** rows: arrays of cells; a cell is text (escaped by the caller) or { html, cls }. */
export function table(caption, heads, rows, cls = '') {
  // (on a phone the columns that step aside leave this one at the edge)
  const end = heads.findLastIndex((h) => !h.aside);
  const cell = (tag, c, i) => {
    const x = typeof c === 'object' && c ? c : { html: c };
    const k = [x.cls, heads[i]?.num ? 'num' : '', heads[i]?.aside ? 'aside' : '', i === end && end < heads.length - 1 ? 'end' : ''].filter(Boolean).join(' ');
    return `<${tag}${k ? ` class="${k}"` : ''}${tag === 'th' ? ' scope="col"' : ''}>${x.html}</${tag}>`;
  };
  return `<div class="scroll"><table class="${cls}"><caption>${esc(caption)}</caption><thead><tr>${heads.map((h, i) => cell('th', { html: esc(h.text) }, i)).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c, i) => cell('td', c, i)).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}
export const facts = (items) =>
  `<dl class="facts">${items.filter((x) => x && x[1] !== undefined && x[1] !== null && x[1] !== '').map(([k, v, note]) => `<div><dt>${esc(k)}</dt><dd>${v}${note ? `<small>${note}</small>` : ''}</dd></div>`).join('')}</dl>`;

// ---- the chart -------------------------------------------------------------

// (the colours of the app, STAKER_COLORS in stake-dashboard.js: scripts/edge-test.mjs compares the two)
export const COLORS = {
  COINBASE: '#0052FF', KRAKEN: '#5741D9', UPBIT: '#2456B8', OKX: '#4B5563', BINANCE_STAKING: '#C99700', BITHUMB: '#F47521', GEMINI: '#00B8D4', ROBINHOOD: '#A6D400', COINSPOT: '#F2A900', UPHOLD: '#63C29B',
  SF_WALLETS: '#B84FD0', APP_LEDGER: '#F08A4B', APP_EVERSTAKE: '#3D6BE0', APP_TANGEM: '#7FA3C7', APP_SOLFLARE: '#E9D03A', APP_SOLANA_MOBILE: '#2E9E92', APP_TRUST_WALLET: '#3350E8', APP_PHANTOM: '#9886E5', APP_BITGET: '#12B5C4',
  FUND_BITWISE: '#3E8E74', FUND_FIDELITY: '#86A84F', FUND_GRAYSCALE: '#8A76C0',
  JUPITER_PERPS: '#2BA8D9', FOUNDERS_NINE: '#C9A227', FOUNDERS_THREE: '#E6CB73',
  SFDP_STAKE: '#9945FF', SF_INCENTIVE: '#6D5DF6', SF_DISCRETIONARY: '#C58CFF', JITO_POOL: '#14C99B', MARINADE: '#0E9AA7', MAR_SELECT: '#6CCFD6', BLAZESTAKE: '#22B8FF',
  VAULT_POOL: '#FF6A1F', JPOOL_POOL: '#F7C81E', PHASE_POOL: '#5B8CFF', STKE_POOL: '#F08FC0', JAG_POOL: '#C27A12', DYNO_POOL: '#8C5A3C', SHINOBI_POOL: '#E2AE62',
  DEFIN_POOL: '#E055C8', FIREDANCER: '#8AD3C4', DOUBLEZERO: '#4A5FA5', EDGEVANA: '#1F5FBF', SELF_STAKE: '#9A8F3C', BOND_STAKE: '#6B8E9F', BINANCE_POOL: '#F0B90B',
  JUPITER_POOL: '#6FDDC2', BIG_CURRENT_LOCKED: '#5D7183', BIG_OLD_ONCE_LOCKED: '#A9B7C2',
  // (locked stake by where it comes from: the same colour while the lockup runs and after it)
  LOCKED_INVESTORS: '#1A9A8B', ONCE_INVESTORS: '#1A9A8B', LOCKED_FROM_FOUNDERS: '#D4AF37', ONCE_FROM_FOUNDERS: '#D4AF37', LOCKED_FOUNDATION: '#8B6FE8', ONCE_FOUNDATION: '#8B6FE8', LOCKED_FTX_2021: '#2F7FC4', ONCE_FTX_2021: '#2F7FC4', LOCKED_FTX_2020: '#7DBFEA', ONCE_FTX_2020: '#7DBFEA', LOCKED_TDS22: '#D98FB5', ONCE_TDS22: '#D98FB5', LOCKED_TEAM: '#6FB0BC', ONCE_TEAM: '#6FB0BC', LOCKED_SALE_2021: '#C98F6B', ONCE_SALE_2021: '#C98F6B', LOCKED_VALIDATORS_2020: '#8FB36A', ONCE_VALIDATORS_2020: '#8FB36A', LOCKED_OTHER: '#93A0AB', ONCE_OTHER: '#93A0AB',
  DFDVSOL_POOL: '#DE8B4E', SANCTUM_POOL: '#F28B7D', PHANTOM_POOL: '#AB9FF2',
  BYBIT_POOL: '#F79A3E', HELIUS_POOL: '#FF7A45', MEXC_POOL: '#3355CC', BITGET_POOL: '#3FD0D8', DRIFT_POOL: '#5FA4DB', GATE_SOL: '#3078DB', FORWARD_SOL: '#4D5663',
  HYLO_SOL: '#6C7A89', AXIOM_SOL: '#224199', BULK_SOL: '#5B6B7A', PRISMA_SOL: '#2C5CCA', RAKURAI_SOL: '#3095DB', RAIKU_SOL: '#7B6FD6', SAVE_SOL: '#DB6730', SFSOL_LST: '#254A94',
  THETA_SOL: '#926E48', CORVUS_SOL: '#5A5F73', BONK_POOL: '#DBC530', BACKPACK_POOL: '#CF7F78', CRYPTO_COM_POOL: '#1F3C88', JAPAN_SOL: '#EFA6B4', HANABI_POOL: '#2FB79C',
  LANTERN_POOL: '#D8B630', SHARK_POOL: '#2CB3A8', SOLAYER_POOL: '#1F8C7A', STARKE_POOL: '#26AF9D', STAR_POOL: '#D277A6', STRONGHOLD_POOL: '#A9C22F', ZIPPY_STAKE: '#2BB2C1',
  ADRA_POOL: '#2CA7C8', DAO_POOL: '#DBAA30', EVERSOL_STAKE: '#304EDB', LAINE_POOL: '#6D7785', LAYER33_POOL: '#4A4F5A', LIDO_POOL: '#30B1DB', MANGO_SOL: '#DBAE30',
  MARGINFI_POOL: '#B4C24A', PICO_POOL: '#D9A72C', SOCEAN_POOL: '#E58BB0', ID_STAKE: '#C98F2B', MINOR_POOL: '#9AA3AF', ALAMEDA_MAIN: '#7A8794', ALAMEDA_PLUS: '#98A3AD',
  OTHER: '#8A94A6',
};
const FREE = ['#FF8A4C', '#2FA37C', '#EC5F8A', '#8BC34A', '#B07AA1', '#5AA9A1', '#A3714F', '#7C6CF2', '#C2B23A'];

// What lies on the land: snow, blossom, grass and leaves by the month of the epoch.
const SKIN = ['#f3f8fb', '#a5d477', '#74bb63', '#e3b15f'];
const seasonAt = (iso) => (iso ? Math.floor(((new Date(iso).getUTCMonth() + 1) % 12) / 3) : -1);

/**
 * Stake as land, as in the app: a layer for every staker, the largest at the
 * bottom, the season of every epoch on top, water below.
 * layers: [{ key, name, values: number[] }], dates: the end of every epoch.
 */
export function bands(title, layers, first, last, dates = []) {
  const W = 1000;
  const H = 230;
  const n = layers[0]?.values.length || 0;
  if (n < 3) return '';
  const total = new Float64Array(n);
  layers.forEach((l) => l.values.forEach((v, i) => { total[i] += v; }));
  const max = Math.max(...total) || 1;
  const X = (i) => Math.round((i / (n - 1)) * W);
  const Y = (v) => Math.round(H - (v / max) * (H - 14));
  const top = new Float64Array(n);
  let free = 0;
  let paths = '';
  let keys = '';
  // Points on a straight level line are left out: the page stays small.
  const run = (ys, order) => {
    let d = '';
    order.forEach((i, k) => {
      const p = order[k - 1];
      const q = order[k + 1];
      if (p !== undefined && q !== undefined && ys[p] === ys[i] && ys[q] === ys[i]) return;
      d += `${d ? 'L' : ''}${X(i)} ${ys[i]}`;
    });
    return d;
  };
  const up = [...Array(n).keys()];
  for (const l of layers) {
    const lo = Array.from(top, Y);
    l.values.forEach((v, i) => { top[i] += v; });
    const hi = Array.from(top, Y);
    const color = COLORS[l.key] || FREE[free++ % FREE.length];
    paths += `<path fill="${color}" d="M${run(hi, up)}L${run(lo, up.slice().reverse())}Z"/>`;
    if (l.name) keys += `<li><i style="background:${color}"></i>${esc(l.name)}</li>`;
  }
  // One stroke for the edge, then one per season on it.
  const crown = Array.from(top, Y);
  const line = (from, to) => {
    // (no stake, no land: the line ends at the water and begins anew)
    const parts = [[]];
    for (let i = from; i <= to; i += 1) (top[i] > 0 ? parts.at(-1) : parts[parts.push([]) - 1]).push(i);
    return parts.map((p) => p.filter((i) => top[i] > 0)).filter((p) => p.length > 1).map((p) => `M${run(crown, p)}`).join('');
  };
  let skin = '';
  for (let from = 0; from < n - 1; ) {
    let to = from;
    while (to < n - 1 && seasonAt(dates[to]) === seasonAt(dates[from])) to += 1;
    const d = line(from, to);
    if (d) skin += `<path class="skin${layers.length > 1 ? ' thin' : ''}" style="stroke:${SKIN[Math.max(0, seasonAt(dates[from]))]}" d="${d}"/>`;
    from = to;
  }
  if (dates.length) paths += `<path class="edge" d="${line(0, n - 1)}"/>${skin}<rect class="sea" y="${H - 5}" width="${W}" height="5"/>`;
  return `<figure class="bands"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(title)}">${paths}</svg><figcaption><span>${esc(first)}</span><span>${esc(last)}</span></figcaption>${layers.length > 1 ? `<ul class="keys">${keys}</ul>` : ''}</figure>`;
}

/** The last epoch of every month: the text form of a chart. */
export function monthly(points) {
  const ends = new Map();
  points.filter((p) => p.ts).forEach((p) => ends.set(new Date(p.ts).toISOString().slice(0, 7), p));
  const rows = [...ends.values()];
  return rows.map((p, i) => ({ ...p, change: i ? p.active - rows[i - 1].active : null })).reverse();
}
