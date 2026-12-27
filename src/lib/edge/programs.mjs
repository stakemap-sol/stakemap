// What the programs with published rules say about one validator, in sentences:
// programs/by-validator/<vote>.json of the data API, written once per epoch.
// A plan of a program is called a plan, stake on the chain is called stake.

import { HOME, fmtSol, stakerHere } from './kit.mjs';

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
const why = (issues) => and((issues || []).map((i) => ISSUES[i.key] || String(i.label || i.key).toLowerCase().replace(/_/g, ' ')));
const parts = (rec) => (rec.parts || []).filter((p) => p.lamports > 0);
const planned = (rec) => {
  const list = parts(rec);
  return `${fmtSol(rec.target)} SOL${list.length > 1 ? `: ${and(list.map((p) => `${p.label.toLowerCase()} ${fmtSol(p.lamports)} SOL`))}` : ''}`;
};
const sol = (lamports) => Math.round(lamports / 1e7) / 100;
/** The epoch in which a plan took its present size and the part that made it, in a sentence (the app: pgPlanTurn). */
function turn(list) {
  const goal = list.at(-1)?.target || 0;
  const i = list.findLastIndex((r) => Math.abs((r.target || 0) - goal) > 0.2 * Math.max(r.target || 0, goal));
  if (i < 0) return '';
  const [was, is] = [list[i], list[i + 1]];
  const of = (r, key) => (r.parts || []).find((p) => p.key === key)?.lamports || 0;
  const [part] = [...(was.parts || []), ...(is.parts || [])].map((p) => ({ label: p.label, was: of(was, p.key), is: of(is, p.key) })).sort((a, b) => Math.abs(b.is - b.was) - Math.abs(a.is - a.was));
  const whole = Math.abs((is.target || 0) - (was.target || 0));
  const because = part && Math.abs(part.is - part.was) > 0.5 * whole ? `, because ${part.label.toLowerCase()} went from ${fmtSol(part.was)} to ${fmtSol(part.is)} SOL` : '';
  return ` In epoch ${is.epoch} the plan went from ${fmtSol(was.target || 0)} to ${fmtSol(is.target || 0)} SOL${because}.`;
}

const SAY = {
  sfdp(p, rec, name) {
    const since = p.since_epoch ? ` since epoch ${p.since_epoch}` : '';
    const checks = rec.checks || [];
    const met = checks.filter((c) => c.ok).length;
    if (!(rec.target > 0)) return `It is in the ${name}${since} and gets nothing from it for epoch ${rec.epoch}${why(rec.issues) ? `, because ${why(rec.issues)}` : ''}.`;
    return `It is in the ${name}${since}. For epoch ${rec.epoch} the verdict of the program is ${rec.label}, with a plan of ${planned(rec)}.${checks.length ? ` It meets ${met === checks.length ? `all ${met}` : `${met} of ${checks.length}`} rules that the program checks.` : ''}`;
  },
  jito(p, rec, name) {
    const a = rec.ahead;
    const next = a?.epoch || (Math.floor(rec.epoch / 10) + 1) * 10;
    const short = a?.place ? a.place - a.seats : 0;
    const later = !a ? ''
      : a.place ? ` In the next choice, in epoch ${next}, the pool takes ${a.seats} validators. By the data of epoch ${rec.epoch} it stands at place ${a.place} of ${a.of}${short > 0 ? `, ${short} ${short === 1 ? 'place' : 'places'} short of a seat` : ''}.`
        : rec.state === 'in' ? ` By the data of epoch ${rec.epoch} it does not pass the next choice, in epoch ${next}${why(a.issues) ? `, because ${why(a.issues)}` : ''}.` : '';
    if (rec.state === 'in') return `It has a seat in the ${name}, place ${rec.rank} of ${rec.of} in the last choice.${later}`;
    const reason = why(rec.issues) || (a && !a.place && why(a.issues));
    return reason || a?.place ? `It has no seat in the ${name}${reason ? `, because ${reason}` : ''}.${later}` : '';
  },
  vault(p, rec, name) {
    return rec.state === 'in' && rec.target > 0 ? `It is in the plan of ${name} with ${planned(rec)}. It holds ${fmtSol(rec.actual || 0)} SOL of the pool, and stake may follow the plan many epochs later.${turn(p.epochs)}` : '';
  },
};

const SHORT = { sfdp: 'SFDP', jito: 'the Jito pool', vault: 'The Vault' };

/** "Is CryptoVik in SFDP, the Jito pool and The Vault": the heading says what the sentences answer. */
export const programHeading = (name, facts) => `Is ${name} in ${and(facts.map((f) => f.short))}`;

/** [{ group, name, short, href, logo, text, json }], the programs that say something about the validator now. */
export function programFacts(file, list, epoch) {
  const programs = file?.programs;
  if (!programs || typeof programs !== 'object') return [];
  return Object.keys(SAY).map((key) => {
    const p = programs[key];
    const rec = p?.epochs?.at?.(-1);
    if (!rec || rec.epoch < epoch - LAG) return null;
    const s = stakerHere(p.group, list);
    const text = SAY[key](p, rec, s.name);
    if (!text) return null;
    const a = rec.ahead;
    return {
      group: p.group, name: s.name, short: SHORT[key], href: s.href, logo: s.logo, text,
      json: {
        name: s.name, group: p.group, url: s.href ? HOME + s.href : null, epoch: rec.epoch, in: rec.state === 'in', verdict: rec.label, planned_sol: rec.target > 0 ? sol(rec.target) : 0,
        plan: Object.fromEntries(parts(rec).map((x) => [x.key, sol(x.lamports)])), place: rec.rank || null, places: rec.of || null,
        next_choice: a ? { place: a.place || null, places: a.of || null, seats: a.seats || null } : null,
        rules_met: (rec.checks || []).filter((c) => c.ok).length, rules: (rec.checks || []).length, issues: (rec.issues || []).map((i) => i.key), text,
      },
    };
  }).filter(Boolean);
}
