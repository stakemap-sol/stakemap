// What the programs with published rules say about one validator, in sentences:
// programs/by-validator/<vote>.json of the data API, written once per epoch.
// What a program means to give is called its target, stake on the chain is called stake.

import { HOME, START_EPOCH, fmtSol, stakerHere } from './kit.mjs';

const LAG = 3; // a record this many epochs old still speaks for today
const ISSUES = {
  ineligible_version: 'its client version is below the minimum',
  high_third_party_stake: 'it has more stake of others than the program allows',
  ineligibile_testnet_history: 'it has too few good epochs on testnet',
  ineligible_testnet_history: 'it has too few good epochs on testnet',
  high_skip_rate: 'it skips too many blocks',
  high_company_concentration: 'too much stake sits with its hosting company',
  high_data_center_concentration: 'too much stake sits in its data center',
  bam: 'it is not connected to BAM long enough',
  commission: 'its inflation commission is above the limit',
  mev_commission: 'its MEV commission is above the limit',
  history_commission: 'its commission was above the limit once',
  superminority: 'it is one of the largest validators',
  blacklist: 'it is on the blacklist of the pool',
  performance: 'its performance was below the limit in one of the epochs',
};
const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
// (a proper name of two words, "Frontier Score", keeps its capital)
const low = (s) => (/^[A-Z][a-z]/.test(s) && !/^[A-Z][a-z]+ [A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const why = (issues) => and((issues || []).map((i) => ISSUES[i.key] || String(i.label || i.key).toLowerCase().replace(/_/g, ' ')));
/** The reasons as the pool writes them, for a sentence with a colon. */
const reasons = (issues) => (issues || []).map((i) => low(String(i.label || i.key).replace(/^No slot: /, ''))).join('; ');
const parts = (rec) => (rec.parts || []).filter((p) => p.lamports > 0);
const planned = (rec) => {
  const list = parts(rec);
  return `${fmtSol(rec.target)} SOL${list.length > 1 ? `: ${and(list.map((p) => `${low(p.label)} ${fmtSol(p.lamports)} SOL`))}` : ''}`;
};
const sol = (lamports) => Math.round(lamports / 1e7) / 100;
/** The epoch in which a target took its present size and the part that made it, in a sentence (the app: pgPlanTurn). */
function turn(list) {
  const goal = list.at(-1)?.target || 0;
  const i = list.findLastIndex((r) => Math.abs((r.target || 0) - goal) > 0.2 * Math.max(r.target || 0, goal));
  if (i < 0) return '';
  const [was, is] = [list[i], list[i + 1]];
  const of = (r, key) => (r.parts || []).find((p) => p.key === key)?.lamports || 0;
  const [part] = [...(was.parts || []), ...(is.parts || [])].map((p) => ({ label: p.label, was: of(was, p.key), is: of(is, p.key) })).sort((a, b) => Math.abs(b.is - b.was) - Math.abs(a.is - a.was));
  const whole = Math.abs((is.target || 0) - (was.target || 0));
  const because = part && Math.abs(part.is - part.was) > 0.5 * whole ? `, because ${low(part.label)} went from ${fmtSol(part.was)} to ${fmtSol(part.is)} SOL` : '';
  return ` In epoch ${is.epoch} its target went from ${fmtSol(was.target || 0)} to ${fmtSol(is.target || 0)} SOL${because}.`;
}

const small = (v) => String(Number(Number(v).toFixed(Math.abs(v) < 0.1 ? 4 : Math.abs(v) < 10 ? 3 : 2)));
const dayOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** Rules that a program has announced and that this validator would not meet today. */
const coming = (rec) => (rec.coming || []).filter((c) => c?.from).map((c) => {
  const [asks, is] = c.key === 'metrics' ? ['metrics in every hour of an epoch', c.reported === 0 ? `sent none in epoch ${rec.epoch}` : `missed ${c.value} hours of epoch ${rec.epoch}`]
    : c.key === 'votes' ? [`${c.limit}% voting performance`, `had ${Number(Number(c.value).toFixed(1))}% in epoch ${rec.epoch}`] : [low(String(c.label || c.key)), `does not meet this by epoch ${rec.epoch}`];
  return ` From ${dayOf(c.from)} the program also asks for ${asks}, and this validator ${is}.`;
}).join('');

const SAY = {
  sfdp(p, rec) {
    const name = 'delegation program of the Solana Foundation';
    const since = p.since_epoch ? ` since epoch ${p.since_epoch}` : '';
    const is = since ? 'It has been' : 'It is';
    const checks = rec.checks || [];
    const met = checks.filter((c) => c.ok).length;
    if (!(rec.target > 0)) return `${is} in the ${name}${since} and gets nothing from it for epoch ${rec.epoch}${why(rec.issues) ? `, because ${why(rec.issues)}` : ''}.`;
    return `${is} in the ${name}${since}. For epoch ${rec.epoch} the verdict of the program is ${rec.label}, with a target of ${planned(rec)}.${checks.length ? ` It meets ${met === checks.length ? `all ${met}` : `${met} of ${checks.length}`} rules that the program checks.` : ''}${coming(rec)}`;
  },
  jito(p, rec, name) {
    const a = rec.ahead;
    const next = a?.epoch || (Math.floor(rec.epoch / 10) + 1) * 10;
    const short = a?.place ? a.place - a.seats : 0;
    const later = !a ? ''
      : a.place ? ` The next selection, in epoch ${next}, takes ${a.seats} validators. By the data of epoch ${rec.epoch} it stands at place ${a.place} of ${a.of}${short > 0 ? `, ${short} ${short === 1 ? 'place' : 'places'} short of a seat` : ''}.`
        : rec.state === 'in' ? ` By the data of epoch ${rec.epoch} it does not pass the next selection, in epoch ${next}${why(a.issues) ? `, because ${why(a.issues)}` : ''}.` : '';
    if (rec.state === 'in') return `It has a seat in the ${name}, place ${rec.rank} of ${rec.of} in the last selection.${later}`;
    const reason = why(rec.issues) || (a && !a.place && why(a.issues));
    return reason || a?.place ? `It has no seat in the ${name}${reason ? `, because ${reason}` : ''}.${later}` : '';
  },
  marinade(p, rec, name) {
    const auction = `the stake auction of ${name} in epoch ${rec.epoch}`;
    const place = rec.place ? `, place ${rec.place} of ${rec.of} by its offer to stakers` : '';
    if (rec.target > 0) return `It won ${fmtSol(rec.target)} SOL in ${auction}${place}. It holds ${fmtSol(rec.actual || 0)} SOL of the pool, which moves its stake step by step.`;
    const n = rec.needs;
    const holds = (rec.actual || 0) >= 1e10 ? ` It still holds ${fmtSol(rec.actual)} SOL of the pool, which moves its stake step by step.` : '';
    if (n?.stake > 0) {
      const cost = `would have won ${fmtSol(n.stake)} SOL, for about ${small(n.cost)} SOL an epoch out of the bond`;
      if (!(rec.bond >= n.bond)) return `It won nothing in ${auction}: ${rec.bond > 0 ? `its bond of ${small(rec.bond)} SOL is too small, and` : 'it has no bond, and'} one of ${small(n.bond)} SOL ${cost}.${holds}`;
      return `It was outbid in ${auction}${place}. A bid of ${small(n.bid)} SOL an epoch for every 1,000 SOL ${cost}.${holds}`;
    }
    return holds && !(rec.issues || []).some((i) => i.key === 'blacklist') && reasons(rec.issues) ? `It won nothing in ${auction}: ${reasons(rec.issues)}.${holds}` : '';
  },
  vault(p, rec, name, client) {
    if (rec.state !== 'in' || !(rec.target > 0)) return '';
    // Half of the pool asks for blocks of one's own since 10 December 2026
    // (the app: public/programs-how.json, "not_clients_since").
    const builder = /\bbam\b/i.test(client || '') ? 'BAM' : /harmonic/i.test(client || '') ? 'Harmonic' : '';
    const elite = (rec.parts || []).some((x) => x.key === 'performance' && x.lamports > 0);
    const own = builder && !elite ? ` Since 10 December 2026 the largest part of the pool, elite performance, has gone only to validators that build their own blocks, and this one runs ${builder}.` : '';
    return `${name} stakes with it, and its target there is ${planned(rec)}. It holds ${fmtSol(rec.actual || 0)} SOL of the pool, and the stake may follow the target many epochs later.${turn(p.epochs)}${own}`;
  },
  jpool(p, rec, name) {
    if (!(rec.target > 0)) return reasons(rec.issues) ? `${name} gives it no stake for epoch ${rec.epoch}: ${reasons(rec.issues)}.` : '';
    const slot = / slot$/.test(rec.label) && !/^No /.test(rec.label) ? `has a ${rec.label} in ${name}${rec.rank ? `, place ${rec.rank} for ${rec.of} slots` : ''}` : `gets stake from ${name} (${low(rec.label)})`;
    return `It ${slot}. The target of epoch ${rec.epoch} is ${planned(rec)}. It holds ${fmtSol(rec.actual || 0)} SOL of the pool.${turn(p.epochs)}`;
  },
  jag(p, rec, name) {
    return rec.state === 'in' && rec.target > 0 ? `${name} stakes with it, and its target there is ${planned(rec)}. It holds ${fmtSol(rec.actual || 0)} SOL of the pool.${turn(p.epochs)}` : '';
  },
  blaze(p, rec, name) {
    if (rec.state !== 'in' || !((rec.actual || 0) > 1e10)) return '';
    const real = parts(rec).filter((x) => x.kind === 'chain');
    return `${name} stakes ${fmtSol(rec.actual)} SOL with it and lists it as "${rec.label}".${rec.target > 0 ? ` The target of epoch ${rec.epoch} is ${fmtSol(rec.target)} SOL${real.length ? `, ${fmtSol(real.reduce((a, x) => a + x.lamports, 0))} SOL more come from ${low(real[0].label)}` : ''}.` : ''}`;
  },
  shinobi(p, rec, name) {
    const last = (rec.checks || []).find((c) => c.key === 'last_seat');
    const place = rec.rank && last ? ` It stands at place ${rec.rank} of ${rec.of} by its ${rec.rank_in || 'score'} with ${last.value} points, the last seat has ${last.limit}.` : '';
    const say = reasons((rec.issues || []).filter((i) => i.key !== 'below' && i.key !== 'other'));
    if (rec.state === 'in') {
      return `${rec.label === 'Leaving' ? `It lost its seat in the ${name} in epoch ${rec.epoch}${say ? `: ${say}` : ''}.` : `It has a seat in the ${name}, the target of epoch ${rec.epoch} is ${fmtSol(rec.target)} SOL.`} It holds ${fmtSol(rec.actual || 0)} SOL of the pool.${place}`;
    }
    return say || place ? `It has no seat in the ${name}${say ? `: ${say}` : ''}.${place}` : '';
  },
};

/**
 * What would bring the validator more stake: `reach` of the same file, one
 * entry per program, worked out by its rules. The sentences come with the data.
 */
export function withinReach(file, list, epoch) {
  if (!Array.isArray(file?.reach)) return [];
  return file.reach.filter((x) => x?.text && x.lamports > 0 && x.epoch >= epoch - LAG).sort((a, b) => b.lamports - a.lamports).map((x) => {
    const s = stakerHere(x.group, list);
    return { name: s.name, logo: s.logo, href: s.href, text: x.text, sum: `${fmtSol(x.lamports)} SOL more from ${s.name === 'The Vault' || !s.page?.the ? s.name : `the ${s.name}`}`, json: { program: x.program, name: s.name, sol: sol(x.lamports), needs: (x.needs || []).map((n) => ({ what: n.key, now: n.value ?? null, asked: n.limit ?? null, unit: n.unit || null })), text: x.text } };
  });
}

/** Why a stake moved: `why` of the same file, by group, as [epoch, until, type, reason]. */
export function moveReason(file, move) {
  const list = file?.why?.[move.name];
  if (!Array.isArray(list) || move.now) return '';
  return (list.find((w) => w[1] === move.until && w[2] === move.type) || list.find((w) => w[1] === move.until))?.[3] || '';
}

// Eight more publish what they look for and not what they decided (basis = "rules"):
// the chain says who is in, and their measured rules say who may ask.
const BY_RULES = { select: 'Marinade Select', phase: 'Phase', stke: 'SOL Strategies', dyno: 'DynoSOL', firedancer: 'the Firedancer program', definity: 'Definity', star: 'StarPool', layer33: 'Layer33' };
const holds = (p, rec, name) => (rec.state === 'in' && (rec.actual || 0) >= 1e9
  ? `${name[0].toUpperCase()}${name.slice(1)} stakes ${fmtSol(rec.actual)} SOL with it${rec.since ? `, ${rec.since > START_EPOCH ? `since epoch ${rec.since}` : 'since before July 2025'}` : ''}${rec.label === 'Leaving' ? ', and this stake is on its way out' : ''}.` : '');
/** A program for teams of some regions only. No file knows where a team lives, so it is never "can ask". */
export const REGIONS = { definity: 'Asia-Pacific, the Middle East, Africa or South America' };

/**
 * Where a validator may ask for stake: it meets every rule that can be measured,
 * the recommended ones too. The team decides, so this is never "within reach".
 */
export function mayAsk(file, list, epoch) {
  const open = Object.keys(BY_RULES).filter((key) => !REGIONS[key]).map((key) => ({ key, p: file?.programs?.[key] })).filter(({ p }) => {
    const rec = p?.epochs?.at?.(-1);
    return rec && /^https:/.test(p.apply || '') && rec.epoch >= epoch - LAG && rec.state !== 'in' && !rec.issues?.length && rec.checks?.length && rec.checks.every((c) => c.ok);
  }).map(({ key, p }) => ({ program: key, name: stakerHere(p.group, list).name, apply: p.apply }));
  if (!open.length) return null;
  const say = (names) => `It can ask for stake at ${and(names)}: it meets every rule there that can be measured, and the team${open.length > 1 ? 's decide' : ' decides'} about the rest.`;
  return { list: open, text: say(open.map((x) => x.name)), say };
}

const SHORT = { ...BY_RULES, sfdp: 'SFDP', jito: 'the Jito pool', marinade: 'the auction of Marinade', vault: 'The Vault', jpool: 'JPool', jag: 'JagPool', blaze: 'BlazeStake', shinobi: 'Shinobi' };

/** "Is CryptoVik in SFDP, the Jito pool and The Vault": the heading says what the sentences answer. */
export const programHeading = (name, facts) => `Is ${name} in ${and(facts.map((f) => f.short))}`;

/** [{ group, name, short, href, logo, text, json }], the programs that say something about the validator now. */
export function programFacts(file, list, epoch, client) {
  const programs = file?.programs;
  if (!programs || typeof programs !== 'object') return [];
  return [...Object.keys(SAY), ...Object.keys(BY_RULES)].map((key) => {
    const p = programs[key];
    const rec = p?.epochs?.at?.(-1);
    if (!rec || rec.epoch < epoch - LAG) return null;
    const s = stakerHere(p.group, list);
    const rules = p.basis === 'rules';
    const text = rules ? holds(p, rec, `${s.page?.the ? 'the ' : ''}${s.name}`) : SAY[key]?.(p, rec, s.name, client);
    if (!text) return null;
    const a = rec.ahead;
    return {
      group: p.group, name: s.name, short: SHORT[key], href: s.href, logo: s.logo, text,
      json: {
        name: s.name, group: p.group, url: s.href ? HOME + s.href : null, epoch: rec.epoch, in: rec.state === 'in', verdict: rec.label, target_sol: rules ? null : rec.target > 0 ? sol(rec.target) : 0, ...(rules ? { holds_sol: sol(rec.actual || 0), since_epoch: rec.since ?? null } : {}),
        target_parts: Object.fromEntries(parts(rec).map((x) => [x.key, sol(x.lamports)])), place: rec.rank || rec.place || null, places: rec.of || null,
        next_selection: a ? { place: a.place || null, places: a.of || null, seats: a.seats || null } : null,
        score: typeof rec.score === 'number' ? rec.score : null, rules_met: (rec.checks || []).filter((c) => c.ok).length, rules: (rec.checks || []).length, issues: (rec.issues || []).map((i) => i.key),
        ...(rec.coming?.length ? { rules_to_come: rec.coming.map((c) => ({ rule: c.key, from: c.from, limit: c.limit, value: c.value })) } : {}),
        ...(key === 'marinade' ? { offer_sol: rec.offer ?? null, bond_sol: rec.bond ?? 0, would_have_been_enough: rec.needs ? { bond_sol: rec.needs.bond, bid_sol: rec.needs.bid, stake_sol: sol(rec.needs.stake), cost_sol_per_epoch: rec.needs.cost } : null } : {}), text,
      },
    };
  }).filter(Boolean);
}
