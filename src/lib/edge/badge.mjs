// /badge/<vote account or name of a staker>.svg: a small sign for the own site of
// a validator or a pool. It says how much stake there is and how many programs
// and pools it comes from, with the land of the whole record beside it, and it
// is drawn anew with every epoch. "-light" and "-dark" before ".svg" hold one
// look; without them it follows the reader's system.

import { cleanName } from '../page-texts/page-texts.mjs';
import { FUNDED, HELD, esc, fmtShort, stakerOf } from './kit.mjs';

export const BADGE = { width: 350, height: 60 };
const LOOKS = {
  light: { ground: '#ffffff', rim: '#d3dcdf', name: '#17262b', text: '#4f5b62', brand: '#0b7d72', sea: '#7fd8e2', edge: '#ffffff' },
  dark: { ground: '#141b1f', rim: '#2e393e', name: '#f3f7f8', text: '#aab6bb', brand: '#4fd0bf', sea: '#1c6f86', edge: '#cfe9f2' },
};
const LEFT = 58;
const TEXT = 198; // px for the words
const HILL = { x: 264, y: 10, w: 76, h: 40 };

/** How wide a text is, by the letters of the usual system fonts and a little more. */
function widthOf(text, size, bold = false) {
  let em = 0;
  for (const c of text) em += /[\u1100-\uffff\u{10000}-\u{10ffff}]/u.test(c) ? 1.05 : /[MW@%mw]/.test(c) ? 0.87 : /[A-Z&]/.test(c) ? 0.69 : /[iljtfrI.,:;'|!()[\] -]/.test(c) ? 0.33 : 0.57;
  return em * size * (bold ? 1.07 : 1);
}
/** The largest size at which it fits, down to `least`; then it is cut. */
function fit(text, sizes, bold) {
  const size = sizes.find((s) => widthOf(text, s, bold) <= TEXT) || sizes.at(-1);
  let out = text;
  while (out.length > 1 && widthOf(out === text ? out : `${out}...`, size, bold) > TEXT) out = out.slice(0, -1).replace(/[\s,.:;(-]+$/, '');
  return { text: out === text ? out : `${out}...`, size };
}

/** The land: the whole record in as many columns as there are pixels. */
function hill(values) {
  const n = values.length;
  const max = Math.max(...values);
  if (n < 2 || !(max > 0)) return '';
  const ys = [];
  for (let x = 0; x <= HILL.w; x += 1) {
    const t = (x / HILL.w) * (n - 1);
    const i = Math.min(n - 2, Math.floor(t));
    ys.push(HILL.h - ((values[i] + (values[i + 1] - values[i]) * (t - i)) / max) * (HILL.h - 5));
  }
  const at = (y, x) => `${HILL.x + x} ${(HILL.y + y).toFixed(1)}`;
  const line = `M${ys.map(at).join('L')}`;
  // (no stake, no land: the edge ends at the water and begins anew)
  const edge = ys.map((y, x) => (y >= HILL.h - 0.05 ? '' : `${x && ys[x - 1] < HILL.h - 0.05 ? 'L' : 'M'}${at(y, x)}`)).join('');
  return `<path fill="url(#g)" d="${line}V${HILL.y + HILL.h}H${HILL.x}Z"/><path class="e" fill="none" stroke-width="1.4" stroke-linejoin="round" d="${edge}"/><rect class="s" x="${HILL.x}" y="${HILL.y + HILL.h - 3}" width="${HILL.w}" height="3"/>`;
}

/** name, line - two lines of text; values - active stake in every epoch, oldest first; mark - data URI of the mark. */
export function badgeSvg({ name, line, values, mark, look = 'auto' }) {
  const paint = (l) => `.b{fill:${l.ground};stroke:${l.rim}}.n{fill:${l.name}}.t{fill:${l.text}}.m{fill:${l.brand}}.s{fill:${l.sea}}.e{stroke:${l.edge}}`;
  const css = look === 'auto' ? `${paint(LOOKS.light)}@media(prefers-color-scheme:dark){${paint(LOOKS.dark)}}` : paint(LOOKS[look]);
  const head = fit(name, [15.5, 14.5, 13.5, 12.5], true);
  const sub = fit(line, [12, 11.5, 11, 10.5], false);
  const { width: W, height: H } = BADGE;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${name}: ${line}, StakeMap`)}"><title>${esc(`${name}: ${line}, StakeMap`)}</title><style>${css}text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}</style><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#3bb9a9"/><stop offset="1" stop-color="#0c5f5b"/></linearGradient></defs><rect class="b" x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="11.5"/>${mark ? `<image href="${mark}" x="10" y="10" width="40" height="40"/>` : ''}<text class="m" x="${LEFT}" y="17.5" font-size="10.5" font-weight="700" letter-spacing=".2">StakeMap</text><text class="n" x="${LEFT}" y="34" font-size="${head.size}" font-weight="700">${esc(head.text)}</text><text class="t" x="${LEFT}" y="50" font-size="${sub.size}">${esc(sub.text)}</text>${hill(values)}</svg>`;
}

const NONE = 'No active stake now';
// One owner counts once. Own stake, large holders and the wallets of exchanges are no
// pools. The picture for links counts by the same two lists.
const OWNER = { SF_INCENTIVE: 'SFDP_STAKE', SF_DISCRETIONARY: 'SFDP_STAKE', MAR_SELECT: 'MARINADE', BINANCE_STAKING: 'BINANCE_POOL' };
const NO_POOL = new Set(['OTHER', 'SELF_STAKE', 'ID_STAKE', 'BOND_STAKE', 'MINOR_POOL', 'BIG_CURRENT_LOCKED', 'BIG_OLD_ONCE_LOCKED', 'ALAMEDA_OLD_STAKES', 'COINBASE', 'KRAKEN', 'UPBIT', 'OKX', 'BINANCE_STAKING', 'ROBINHOOD', 'BITHUMB', 'COINSPOT', 'GEMINI', 'UPHOLD', 'JUPITER_PERPS', 'FOUNDERS_NINE', 'FOUNDERS_THREE', 'SF_WALLETS']);

/** The words and the land of a validator: `shard` is validators/<vote>.json, `list` stakers/index.json. */
export function validatorBadge(shard, list) {
  const last = (shard.epochs || []).at(-1) || null;
  const now = shard.current || (last && last.epoch >= list.epoch - 1 ? last : null);
  const name = cleanName(shard.name) || `${shard.vote.slice(0, 8)}...${shard.vote.slice(-4)}`;
  // (a sign that stands on somebody's site is always a sign, never a broken picture)
  if (!now || !(now.active >= HELD)) return { name, line: NONE, values: [...(shard.epochs || []).map((e) => e.active || 0), 0] };
  const from = new Map();
  Object.entries(now.groups || {}).filter(([g, x]) => x[0] >= FUNDED && !NO_POOL.has(g) && !/^(LOCKED|ONCE|APP|FUND)_/.test(g)).forEach(([g]) => { const o = OWNER[g] || g; if (!from.has(o)) from.set(o, stakerOf(o, list)); });
  const [first] = from.values();
  const sol = `${fmtShort(now.active)} SOL`;
  const values = (shard.epochs || []).map((e) => e.active || 0);
  if (now !== last) values.push(now.active);
  return {
    name,
    line: from.size > 1 ? `${sol}, ${from.size} pools and programs` : first ? `${sol}, ${first.page?.short || first.name} included` : `${sol} of active stake`,
    values,
  };
}
/** The same for a staker: `parts` are its files stakers/<GROUP>.json. */
export function stakerBadge(page, parts, list) {
  const at = new Map();
  parts.forEach((p) => p.history.epochs.forEach((e, i) => at.set(e, (at.get(e) || 0) + p.history.active[i])));
  const active = parts.reduce((s, p) => s + p.active, 0);
  if (!(active >= HELD)) return { name: page.name, line: NONE, values: [...[...at].sort((a, b) => a[0] - b[0]).map((x) => x[1]), 0] };
  const held = new Map();
  parts.forEach((p) => p.validators.forEach(([vote, , sol]) => held.set(vote, (held.get(vote) || 0) + sol)));
  const n = [...held.values()].filter((x) => x >= HELD).length;
  at.set(list.epoch, active);
  return { name: page.name, line: `${fmtShort(active)} SOL with ${n.toLocaleString('en-US')} ${n === 1 ? 'validator' : 'validators'}`, values: [...at].sort((a, b) => a[0] - b[0]).map((x) => x[1]) };
}
