// Texts of the static pages of StakeMap: titles, descriptions, headings and
// first paragraphs for validators and stakers (pools, programs, holders).
//
// Pure functions, no imports, no I/O: the Astro build, the Markdown and JSON
// twins of a page and the app can all use the same words.
//
// Rules behind the texts:
//  - the first sentence holds the number, the epoch and the date, because
//    search engines and AI assistants quote exactly that;
//  - every number comes from the caller, nothing is written by hand;
//  - keyboard characters only in our own words. The on-chain name of a
//    validator is data and is shown as it is in the H1;
//  - a promise in a name ("0% fee, top APY") stays out of our titles: the
//    page describes a validator, it does not advertise it.

const LAMPORTS = 1_000_000_000;
const BRAND = ' | StakeMap';
const TITLE_MAX = 62;
const DESC_MAX = 160;
const NAME_MAX = 40;

const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PICTOGRAPH = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{So}|[\u200d\u2206\ufe0e\ufe0f\u20e3\u{1F3FB}-\u{1F3FF}])+/gu;

// Words that sell instead of naming.
const PROMO =
  /(\d+([.,]\d+)?\s*%|\b(no|low|zero|all)\s+fees?\b|\bfees?\b|\bmev\b|\bapy\b|\bcommission\b|\brewards?\b|\bkickback\b|\bhigh tps\b|\bjito[\s-]?bam\b|\bbam\b|\bibrl\b|\breliable\b|\bperformant\b|\btop returns\b|\bgenesis validator\b|\bstaking champions\b|\bstake with us\b|\b(re|un)delegate\b|\bunstake\b)/i;

/** "9QU2QSxhb24F...M29mF" for a key that stands in place of a name. */
export function shortKey(key) {
  return key.length > 16 ? `${key.slice(0, 8)}...${key.slice(-4)}` : key;
}

const tidy = (s) =>
  s
    .replace(/[\u00a0\s]+/g, ' ')
    .replace(/^[\s\-+&,.:;/|=!*~]+(?=\S)/, '')
    .replace(/[\s\-+&,:;/|=!*~(\[]+$/, '')
    .trim();

const hasWord = (s) => /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(s) || /^\p{L}$/u.test(s);

/** Cut a phrase where the selling starts: "Nordic Staking 0% fee top APY". */
function cutPromo(s) {
  const m = s.match(
    /(\s|^|\()[+&(=]*\s*((\d+([.,]\d+)?\s*%)|(no|low|zero|best|top|high|all)\s+(fees?|apy|mev|api)\b|(lst|jito)\s+(\d|mev|all)|mev\b|fees?\b|performant\b|reliable\b)/i,
  );
  const plus = s.search(/\+\s*mev\b/i);
  let at = m ? m.index : -1;
  if (plus >= 0 && (at < 0 || plus < at)) at = plus;
  if (at < 0) return s;
  const head = s.slice(0, at);
  // "El Matador de Fees" is a name, not an offer.
  return /\b(a|an|and|by|de|for|of|the|with)\s*$/i.test(head) ? s : head;
}

/**
 * A readable name for titles and sentences.
 * Returns null when the validator has no usable name.
 */
export function cleanName(raw) {
  if (!raw) return null;
  // (the same 700 names on every page with a list: each is worked out once)
  if (!CLEAN.has(raw)) {
    if (CLEAN.size > 4000) CLEAN.clear();
    CLEAN.set(raw, cleaned(raw));
  }
  return CLEAN.get(raw);
}
const CLEAN = new Map();

function cleaned(raw) {
  const flat = raw
    .replace(/\\[nrt]/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u00a0\u221e\s]+/g, ' ')
    .trim();
  if (!flat || BASE58_KEY.test(flat)) return null;

  // Bars split a name from its slogans ("algo|stake" has none around it).
  const parts = flat.split(/\s+\|+\s*|\s*\|{2,}\s*|\|+\s+/).filter(Boolean);
  const plain = (s) => tidy(s.replace(PICTOGRAPH, ' '));

  const candidates = [];
  for (const part of parts) {
    // A pictograph between words is a soft bar: keep what follows it only
    // when it continues the name ("Laine <3 by SOL Strategies").
    const chunks = part.split(PICTOGRAPH).map(tidy).filter(hasWord);
    if (!chunks.length) continue;
    let name = chunks[0];
    const next = chunks[1];
    if (next && (/^(by|x|and|of)\s|^(validator|labs|staking|pool)\b/i.test(next) || (name.length <= 3 && !PROMO.test(next)))) {
      name = `${name} ${next}`;
    }
    // " - ", ": " and a bracket with an offer in it split the same way.
    // A head of one or two letters is not a name by itself ("S - BLOCKCHAIN").
    let [head] = name.split(/\s+-\s+|:\s+|\s*[[(](?=[^\])]*(?:%|fee|mev|apy|commission))/i);
    if (head.trim().length <= 2) head = name;
    if (/\([^)]*$/.test(head)) head = head.replace(/\s*\([^)]*$/, '');
    name = tidy(cutPromo(head));
    if (hasWord(name)) candidates.push({ name, pure: !PROMO.test(part) });
  }

  // "Lifetime 0% fee + full MEV payout | Alphasearch": the part without an
  // offer is the name.
  const pick = candidates.find((c) => c.pure) || candidates.find((c) => !PROMO.test(c.name)) || candidates[0];
  let best = tidy(pick ? pick.name : plain(flat));
  if (!hasWord(best)) return null;
  if (best.length > NAME_MAX) best = tidy(best.replace(/\s*[([].*$/, ''));
  if (best.length > NAME_MAX) best = tidy(best.slice(0, NAME_MAX).replace(/\s+\S*$/, ''));
  return best;
}

// ---- numbers and dates -------------------------------------------------

const sol = (lamports) => lamports / LAMPORTS;

/** 153,924 - whole SOL; two decimals below 10. */
export function fmtSol(lamports) {
  const v = sol(lamports);
  if (v !== 0 && Math.abs(v) < 10) return v.toFixed(2).replace(/\.?0+$/, '') || '0';
  return Math.round(v).toLocaleString('en-US');
}

/** 9.70M, 70.3K, 940 - for descriptions, where room is short. */
export function fmtShort(lamports) {
  const v = Math.abs(sol(lamports));
  if (v >= 999_950) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 9_995) return `${(v / 1e3).toFixed(1)}K`;
  return Math.round(v).toLocaleString('en-US');
}

/** 45.7%, 3.2%, 0.4%, "less than 0.1%". */
export function fmtShare(part, whole) {
  if (!whole) return '0%';
  const p = (part / whole) * 100;
  if (p > 0 && p < 0.1) return 'less than 0.1%';
  if (p > 99.9 && p < 100) return 'more than 99.9%';
  return `${p.toFixed(1).replace(/\.0$/, '')}%`;
}

// (written by hand: a locale formatter for every row costs more than the rest of a page)
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** 25 December 2026 (UTC). */
export function fmtDate(iso) {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const list = (items) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const withBrand = (base) => (base.length + BRAND.length <= TITLE_MAX ? base + BRAND : base);

/** The longest run of whole pieces that fits a description. */
function fit(head, optional) {
  let out = head;
  for (const piece of optional) {
    if (`${out} ${piece}`.length <= DESC_MAX) out = `${out} ${piece}`;
  }
  return out;
}

// ---- validators --------------------------------------------------------

/** Since when a validator has not voted, in words. silent - { epoch, day } of its last vote, epoch 0 = never (validators/silent.json). */
export const silentWords = ({ epoch, day }) => `It has not voted ${!epoch ? 'yet' : day ? `since ${fmtDate(`${day}T12:00:00Z`)}` : epoch < 820 ? 'for more than a year' : `since epoch ${epoch}`}`;

/**
 * @param v {
 *   name, vote, active, activating, rank, validators, epoch, date,
 *   stakers: [{ short, inline, active }] - named stakers, largest first,
 *   other: { active, accounts } - stake without a known owner,
 *   previous - active stake one epoch before, optional,
 *   mover: { inline, delta } - the staker behind most of the change, optional,
 *   commission, mevCommission (percent), client, version, optional,
 *   duplicate - another live validator has the same clean name
 * }
 */
export function validatorTexts(v) {
  const clean = cleanName(v.name);
  const named = clean || `Validator ${shortKey(v.vote)}`;
  const base = clean
    ? `${v.duplicate ? `${clean} (${v.vote.slice(0, 4)}...)` : clean}: who stakes with this Solana validator`
    : `Solana validator ${shortKey(v.vote)}: who stakes with it`;
  const h1 = clean ? v.name : named;
  const headings = { stakers: `Who stakes with ${named}`, history: `Stake history of ${named}` };

  // A validator that lost all of its stake keeps its page.
  if (!v.active && !v.activating) {
    return {
      title: withBrand(base.replace('who stakes with', 'who staked with')),
      h1,
      description: fit(`${named} has no stake at epoch ${v.epoch}.`, [
        'See who staked with this Solana validator, how much, and when the stake left.',
      ]),
      lead: [`${named} has no active stake at epoch ${v.epoch} (${fmtDate(v.date)}). The history of its stake is kept here.`],
      headings: { ...headings, stakers: `Who staked with ${named}` },
    };
  }

  // A staker is worth a word from half a percent of the stake.
  const top = v.stakers.filter((x) => x.active >= v.active * 0.005).slice(0, 3);

  // People paste a vote account into a search field, so the whole key stands in
  // the description; the list of stakers gets shorter when both do not fit.
  const intro = `${clean || `Solana validator ${v.vote}`} has ${fmtSol(v.active)} SOL of stake at epoch ${v.epoch}.`;
  const account = clean ? `Vote account ${v.vote}.` : '';
  const say = (n) => (n ? `Largest staker${n > 1 ? 's' : ''}: ${top.slice(0, n).map((x) => `${x.short} ${fmtShort(x.active)}`).join(', ')}.` : '');
  let shown = top.length;
  while (shown > 1 && `${intro} ${say(shown)} ${account}`.length > DESC_MAX) shown -= 1;
  // (that nobody earns anything here comes before whose stake it is)
  const dead = v.silent ? `${silentWords(v.silent)}, so the stake here earns nothing.` : '';
  const description = fit(intro, [dead, say(shown), account, 'Every change since July 2025.'].filter(Boolean));

  const lead = [
    `${clean ? `${clean} is a Solana validator` : `This Solana validator has no public name. It is known by its vote account, ${v.vote}`}${
      clean ? ' with' : ', and has'
    } ${fmtSol(v.active)} SOL of active stake, number ${v.rank} of ${v.validators} by stake, at epoch ${v.epoch} (${fmtDate(v.date)}).`,
  ];
  if (dead) lead.push(dead);
  if (top.length) {
    const names = top.map((x) => `${x.inline || x.short} (${fmtSol(x.active)} SOL, ${fmtShare(x.active, v.active)})`);
    // "large accounts that are still locked" are one row, but many accounts.
    const single = top.length === 1 && !/\baccounts\b/.test(names[0]);
    // (the many people behind an app are no staker, and a part of the locked stake says where it came from, not who stakes it)
    lead.push(single && /^people /.test(top[0].inline || '') ? `Its stake comes from ${top[0].inline}: ${fmtSol(top[0].active)} SOL, ${fmtShare(top[0].active, v.active)}.` : top.some((x) => x.origin) ? `The largest part${top.length > 1 ? 's' : ''} with a known origin ${top.length > 1 ? 'are' : 'is'} ${list(names)}.` : single ? `The largest known staker is ${names[0]}.` : `The largest known stakers are ${list(names)}.`);
  }
  if (v.other?.active > 0) {
    const from = `${Number.isFinite(v.other.accounts) ? count(v.other.accounts, 'stake account') : 'stake accounts'} without a known owner`;
    lead.push(
      top.length
        ? `Another ${fmtSol(v.other.active)} SOL (${fmtShare(v.other.active, v.active)}) comes from ${from}.`
        : `${v.other.active >= v.active * 0.995 ? 'All of it' : `${fmtShare(v.other.active, v.active)} of it`} comes from ${from}: no pool or delegation program holds a visible part here.`,
    );
  }
  if (Number.isFinite(v.previous)) {
    const d = v.active - v.previous;
    if (Math.abs(d) >= Math.max(LAMPORTS, v.active * 0.0005)) {
      const why = v.mover ? `, mostly because of ${v.mover.inline} (${v.mover.delta > 0 ? '+' : '-'}${fmtSol(Math.abs(v.mover.delta))} SOL)` : '';
      lead.push(`Since epoch ${v.epoch - 1} its stake has ${d > 0 ? 'grown' : 'fallen'} by ${fmtSol(Math.abs(d))} SOL${why}.`);
    } else {
      lead.push(`Its stake is about the same as in epoch ${v.epoch - 1}.`);
    }
  }
  const terms = [];
  if (Number.isFinite(v.commission)) terms.push(`${v.commission}% commission`);
  if (Number.isFinite(v.mevCommission)) terms.push(`${v.mevCommission}% MEV commission`);
  const runs = v.client ? `runs ${v.client}${v.version ? ` ${v.version}` : ''}` : '';
  if (terms.length) lead.push(`It charges ${list(terms)}${runs ? ` and ${runs}` : ''}.`);
  else if (runs) lead.push(`It ${runs}.`);

  return { title: withBrand(base), h1, description, lead, headings };
}

// ---- stakers: pools, programs, exchanges, holders ------------------------

/**
 * @param p {
 *   page - a row of staker-pages.json,
 *   active, network (all active stake), epoch, date, validators,
 *   largest: { name, active }, median, optional; funded: how many get 100 SOL or
 *   more, when others hold only a rest; the median is that of the funded ones,
 *   previous (active stake one epoch before), joined, left, optional,
 *   since - "December 2026" when the first delegation is known for certain;
 *     a row that entered the registry late does not count (default: the start
 *     of the open history)
 * }
 */
export function stakerTexts(p) {
  const { page } = p;
  const { name, token } = page;
  const full = token ? `${name} (${token})` : name;
  // "The Jito Stake Pool stakes ...", "stake from the Solana Foundation".
  const The = page.the ? 'The ' : '';
  const inside = page.mid || `${page.the ? 'the ' : ''}${name}`;
  const one = p.validators === 1;
  const fill = (text, amount) =>
    text.replace('{sol}', amount).replace('{n}', p.validators.toLocaleString('en-US')).replace('{s}', one ? '' : 's');

  let base = page.title;
  if (!base) {
    // (a name that ends with a year or with a word in brackets is a part of an owner: "Private sale, 2021: its Solana validators and stake")
    const part = /, \d{4}|\)$/.test(name);
    const say = (x) => (one ? `${x}: its Solana validator and stake` : part ? `${x}: its Solana validators and stake` : `${x} validators: who gets its stake`);
    base = say(full).length > TITLE_MAX + 4 ? say(name) : say(full);
    if (part && base.length > TITLE_MAX + 4) base = base.replace(/ and stake$/, '');
  }

  // "Stake ... stakes" would be silly for rows that are stake themselves.
  const says = page.says || (one ? '{who} stakes {sol} SOL with one Solana validator' : '{who} stakes {sol} SOL with {n} Solana validators');

  // (a note belongs to the name: it comes before everything else)
  const description = fit(`${fill(page.describe || says, fmtShort(p.active)).replace('{who}', `${The}${full}`)} at epoch ${p.epoch}.`, [
    ...(page.note ? [page.note] : []),
    page.describe
      ? page.more || (one ? 'See which one and how it changed.' : 'See which ones and how it changed.')
      : one
        ? 'See which one and how the stake changed.'
        : 'See who gets it, who joined and who left.',
    `Every epoch since ${p.since || 'July 2025'}.`,
  ]);

  const lead = [page.lead || `${The}${page.token && page.what.includes(page.token) ? name : full} ${page.many ? 'are' : 'is'} ${page.what}.`, ...(page.note ? [page.note] : [])];
  let now = `At epoch ${p.epoch} (${fmtDate(p.date)}) ${fill(says, fmtSol(p.active)).replace('{who}', 'it')}`;
  if (one && p.largest) now += `, ${p.largest.name}`;
  lead.push(`${now}. That is ${fmtShare(p.active, p.network)} of all active stake on Solana.`);
  if (!one && p.largest && !page.noLargest) {
    lead.push(`The largest part, ${fmtSol(p.largest.active)} SOL (${fmtShare(p.largest.active, p.active)}), is with ${p.largest.name}.`);
    if (p.validators >= 6 && p.median) {
      lead.push(p.funded
        ? `${p.funded.toLocaleString('en-US')} of the ${p.validators.toLocaleString('en-US')} validators get 100 SOL or more, and the one in the middle of them gets ${fmtSol(p.median)} SOL.`
        : `The median validator gets ${fmtSol(p.median)} SOL.`);
    }
  }
  const moves = [];
  if (p.joined) moves.push(`${count(p.joined, 'validator')} ${p.joined === 1 ? 'has' : 'have'} joined`);
  if (p.left) moves.push(`${count(p.left, 'validator')} ${p.left === 1 ? 'has' : 'have'} left`);
  if (Number.isFinite(p.previous)) {
    const d = p.active - p.previous;
    if (Math.abs(d) >= Math.max(LAMPORTS, p.active * 0.0005)) {
      moves.push(`the stake has ${d > 0 ? 'grown' : 'fallen'} by ${fmtSol(Math.abs(d))} SOL`);
    }
  }
  if (moves.length) lead.push(`Since epoch ${p.epoch - 1}, ${list(moves)}.`);
  if (page.former?.length) lead.push(`Its earlier name is ${list(page.former)}.`);

  return {
    title: withBrand(base),
    h1: full,
    description,
    lead,
    headings: {
      validators: one ? `The validator behind ${inside}` : `Validators with stake from ${inside}`,
      history: `Stake history of ${inside}`,
      rules: `How ${inside} chooses validators`,
    },
  };
}

// ---- lists ---------------------------------------------------------------

/**
 * programs - the pools and programs with published rules for validators (the
 * sections of the guide in the data repo), optional:
 *   { count, active, largest: { name, active, validators }, checked: "December 2026" }
 */
export function listTexts({ epoch, date, validators, stakers, network, programs }) {
  return {
    validators: {
      path: '/validators/',
      title: withBrand('Solana validators: the full list and who stakes with each'),
      h1: 'Solana validators',
      description: `All ${validators} Solana validators with stake at epoch ${epoch}, by stake. Open one to see its pools, delegation programs and other stakers, epoch by epoch.`,
      lead: `At epoch ${epoch} (${fmtDate(date)}) ${validators} Solana validators hold ${fmtSol(network)} SOL of active stake.`,
    },
    stakers: {
      path: '/stakers/',
      title: withBrand('Solana stake pools and delegation programs: the full list'),
      h1: 'Solana stake pools and delegation programs',
      description: `${stakers} stake pools, delegation programs, exchanges, funds, apps and known holders that stake on Solana, with the validators each one chooses. Epoch ${epoch}.`,
      lead: `StakeMap knows ${stakers} stakers by name: stake pools, delegation programs, exchanges, funds, apps and large holders. Each has a page with the validators it stakes with.`,
    },
    // The question of a validator operator: where can I get stake, what do they ask for.
    ...(programs && {
      programs: {
        path: '/delegation-programs/',
        title: withBrand('Solana delegation programs: who gives stake, how to apply'),
        h1: 'Solana delegation programs and stake pools for validators',
        description: `${programs.count} programs and pools that delegate SOL to validators: what each one asks for, how much it gives and to how many. Stake at epoch ${epoch}.`,
        lead: `${programs.count} programs and stake pools with published rules delegate ${fmtSol(programs.active)} SOL to Solana validators at epoch ${epoch} (${fmtDate(date)}). The largest is ${programs.largest.name}, with ${fmtSol(programs.largest.active)} SOL on ${programs.largest.validators} validators. The rules were checked in ${programs.checked}.`,
      },
    }),
  };
}
