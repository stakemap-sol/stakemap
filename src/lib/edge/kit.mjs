// Small parts of the pages made at the edge: numbers, names, tables, the chart.
// Pure functions, no I/O.

import { fmtDate, fmtShare, fmtShort, fmtSol } from '../page-texts/page-texts.mjs';

export const HOME = 'https://stakemap.info';
export const DATA = 'https://data.stakemap.info/v1/mainnet-beta';
export const HELD = 1e8; // 0.1 SOL: below it a delegation does not count
export const FUNDED = 100e9; // many pools leave about 1 SOL with validators they do not fund
/**
 * The validators that hold stake now. The index of the running epoch (it says
 * `epoch`) gives a rank to them alone; the one of finished epochs keeps for
 * every validator the rank of the last epoch it was seen in.
 */
export const withStake = (index) => index.validators.filter((v) => (index.epoch ? v.stake_rank : v.last_epoch === index.last_epoch) && v.active_lamports >= HELD);
export const START_EPOCH = 820;

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);
export const share = (part, whole) => fmtShare(part, whole).replace('less than ', '<').replace('more than ', '>');
export const signed = (lamports) => `${lamports > 0 ? '+' : lamports < 0 ? '-' : ''}${fmtSol(Math.abs(lamports))}`;
// (written by hand: a locale formatter per row costs more than the whole page)
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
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

/** Name, address and logo of a staker; `list` is stakers/index.json. */
export function stakerOf(group, list) {
  const page = BY_GROUP.get(group);
  const row = list?.byGroup?.get(group);
  const stem = (row?.image || '').split('/').pop().split('?')[0].replace(/\.[a-z0-9]+$/i, '');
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
    // (the largest staker has no public name: it stands with the large holders)
    group: r[at.group], name: r[at.name], category: r[at.group] === 'LARGEST_STAKER' ? 'BIG_OLD_LOCK_STAKES' : r[at.category], image: r[at.image], url: r[at.url],
    active: r[at.active], validators: r[at.validators], previous: r[at.previous],
    funded: r[at.funded] ?? null, median: r[at.median] ?? null, // with 100 SOL or more, and the middle one of them
  }));
  return { ...raw, rows, byGroup: new Map(rows.map((r) => [r.group, r])) };
}

export const CATEGORIES = {
  DELEGATION_PROGRAMS: 'Delegation programs',
  PERFORMANCE_POOLS: 'Performance pools',
  COMMUNITY_POOLS: 'Community pools',
  PAID_STAKEPOOLS: 'Paid stake pools',
  PRIVATE_STAKEPOOLS: 'Private stake pools',
  CEX_POOL: 'Exchanges',
  DEX_POOL: 'DeFi protocols',
  MINOR_POOLS: 'Small pools',
  OWN_STAKES: 'Own stakes of validators',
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

const COLORS = {
  SFDP_STAKE: '#9945FF', SF_INCENTIVE: '#6D5DF6', SF_DISCRETIONARY: '#C58CFF', JITO_POOL: '#14C99B', MARINADE: '#0E9AA7', MAR_SELECT: '#6CCFD6', BLAZESTAKE: '#22B8FF', VAULT_POOL: '#FF6A1F',
  JPOOL_POOL: '#F7C81E', PHASE_POOL: '#5B8CFF', STKE_POOL: '#FF5C8A', JAG_POOL: '#C98A1B', DYNO_POOL: '#8C5A3C', SHINOBI_POOL: '#D64545', DEFIN_POOL: '#E055C8', FIREDANCER: '#7BC043',
  DOUBLEZERO: '#4A5FA5', EDGEVANA: '#1F5FBF', SELF_STAKE: '#9A8F3C', BOND_STAKE: '#6B8E9F', OTHER: '#8A94A6',
  COINBASE: '#0052FF', KRAKEN: '#5741D9', UPBIT: '#2456B8', OKX: '#4B5563', BINANCE_STAKING: '#C99700', BITHUMB: '#F47521', GEMINI: '#00B8D4', ROBINHOOD: '#7FB800', COINSPOT: '#F2A900', JUPITER_PERPS: '#5FA777', LARGEST_STAKER: '#C9A227',
};
const FREE = ['#FF8A4C', '#2FA37C', '#EC5F8A', '#8BC34A', '#B07AA1', '#5AA9A1', '#A3714F', '#7C6CF2', '#C2B23A'];

/**
 * Bands of stake over the epochs, the largest at the bottom.
 * layers: [{ key, name, values: number[] }], every list as long as `labels`.
 */
export function bands(title, layers, first, last) {
  const W = 1000;
  const H = 230;
  const n = layers[0]?.values.length || 0;
  if (n < 3) return '';
  const total = new Float64Array(n);
  layers.forEach((l) => l.values.forEach((v, i) => { total[i] += v; }));
  const max = Math.max(...total) || 1;
  const X = (i) => Math.round((i / (n - 1)) * W);
  const Y = (v) => Math.round(H - (v / max) * (H - 6));
  const top = new Float64Array(n);
  let free = 0;
  let paths = '';
  let keys = '';
  for (const l of layers) {
    const lo = Array.from(top, Y);
    l.values.forEach((v, i) => { top[i] += v; });
    const hi = Array.from(top, Y);
    const color = COLORS[l.key] || FREE[free++ % FREE.length];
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
    paths += `<path fill="${color}" d="M${run(hi, up)}L${run(lo, up.slice().reverse())}Z"/>`;
    if (l.name) keys += `<li><i style="background:${color}"></i>${esc(l.name)}</li>`;
  }
  return `<figure class="bands"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(title)}">${paths}</svg><figcaption><span>${esc(first)}</span><span>${esc(last)}</span></figcaption>${layers.length > 1 ? `<ul class="keys">${keys}</ul>` : ''}</figure>`;
}

/** The last epoch of every month: the text form of a chart. */
export function monthly(points) {
  const ends = new Map();
  points.filter((p) => p.ts).forEach((p) => ends.set(new Date(p.ts).toISOString().slice(0, 7), p));
  const rows = [...ends.values()];
  return rows.map((p, i) => ({ ...p, change: i ? p.active - rows[i - 1].active : null })).reverse();
}
