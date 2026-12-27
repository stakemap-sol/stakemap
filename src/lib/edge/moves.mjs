// The rule of a move of stake. One source: cvStakeMoves in
// public/dashboard-assets/stake-dashboard.js. This file is a copy for the pages
// made at the edge; scripts/edge-test.mjs fails when the two differ.

const MOVE_HERE_MIN = 10e9;
const MOVE_HERE_MAX = 100e9;
const MOVE_CHANGE_MAX = 1000e9;
export function stakeMoves(epochs, gone, began) {
    const past = epochs.filter(e => e && Array.isArray(e.groups));
    if (past.length < 1) return [];
    const e0 = past[0].epoch - (began ? 1 : 0);
    const n = past[past.length - 1].epoch - e0 + 1 + (gone ? 1 : 0);
    const total = new Float64Array(n);     // (an epoch without the validator = no stake)
    const known = new Array(n).fill(null);
    const rows = new Map();
    past.forEach(e => {
        const i = e.epoch - e0;
        known[i] = e;
        total[i] = e.active;
        e.groups.forEach(g => {
            let r = rows.get(g.name);
            if (!r) rows.set(g.name, r = { act: new Float64Array(n), coming: new Float64Array(n), going: new Float64Array(n) });
            r.act[i] += g.active || 0;
            r.coming[i] += g.activating || 0;
            r.going[i] += g.deactivating || 0;
        });
    });
    const here = Math.min(MOVE_HERE_MAX, Math.max(MOVE_HERE_MIN, total.reduce((a, b) => Math.max(a, b), 0) * 0.001));
    const steps = Array.from({ length: n }, () => []);
    rows.forEach((r, name) => {
        const a = r.act;
        // A hole of one or two epochs with about the same stake on both
        // sides is a gap in the record or a redelegation, not a move.
        for (let i = 1; i < n - 1; i++) {
            if (!(a[i - 1] >= here && a[i] < 0.9 * a[i - 1])) continue;
            for (let w = 1; w <= 2 && i + w < n; w++) {
                if (Math.abs(a[i + w] - a[i - 1]) > 0.1 * a[i - 1]) continue;
                for (let k = 0; k < w; k++) a[i + k] = a[i - 1];
                break;
            }
        }
        let isHere = a[0] >= here;
        let was = isHere;
        for (let i = 1; i < n; i++) {
            const b = a[i - 1];
            const c = a[i];
            let type = null;
            if (!isHere && c >= here) { type = was ? 'back' : 'came'; isHere = true; was = true; }
            else if (isHere && c < here / 2) { type = 'left'; isHere = false; }
            else if (isHere && Math.abs(c - b) > 0.1 * b &&
                Math.abs(c - b) > Math.min(MOVE_CHANGE_MAX, Math.max(here, 0.01 * Math.max(total[i - 1], total[i])))) type = c > b ? 'more' : 'less';
            if (type) steps[i].push({ type, name, before: b, after: c, up: c > b, ordered: c > b ? r.coming[i - 1] : r.going[i - 1] });
        }
    });
    const moves = [];
    const open = new Map();     // staker -> its last move, still open for the next epoch
    steps.forEach((list, i) => {
        // Stake that changed hands without being unstaked: one staker has
        // less, another one more by the same amount, nothing was ordered.
        const free = list.filter(s => s.ordered < 0.5 * Math.abs(s.after - s.before));
        free.filter(s => !s.up).forEach(d => {
            const x = d.before - d.after;
            const u = free.find(s => s.up && !s.used && Math.abs((s.after - s.before) - x) <= 0.05 * x);
            if (!u) return;
            d.used = u.used = true;
            moves.push({ type: 'passed', name: d.name, to: u.name, epoch: e0 + i - 1, until: e0 + i - 1, change: x,
                before: d.before, after: d.after, toBefore: u.before, toAfter: u.after, up: null });
            open.delete(d.name);
            open.delete(u.name);
        });
        list.forEach(s => {
            if (s.used) return;
            const last = open.get(s.name);
            if (last && last.up === s.up && last.until === e0 + i - 2) {
                last.until = e0 + i - 1;
                last.after = s.after;
                last.change = Math.abs(last.after - last.before);
                if (s.type === 'left') last.type = 'left';
                return;
            }
            const mv = { type: s.type, name: s.name, epoch: e0 + i - 1, until: e0 + i - 1, before: s.before, after: s.after,
                change: Math.abs(s.after - s.before), up: s.up };
            moves.push(mv);
            open.set(s.name, mv);
        });
    });
    // What was ordered in the current epoch is still on its way.
    const now = known[n - 1];
    if (now && now.isLive) rows.forEach((r, name) => {
        const a = r.act[n - 1];
        const limit = Math.max(0.1 * a, Math.min(MOVE_CHANGE_MAX, Math.max(here, 0.01 * total[n - 1])));
        [[r.coming[n - 1], true], [r.going[n - 1], false]].forEach(([x, up]) => {
            if (!(x > limit)) return;
            const after = Math.max(0, up ? a + x : a - x);
            const type = up ? (a >= here ? 'more' : (r.act.some(v => v >= here) ? 'back' : 'came')) : (after < here / 2 ? 'left' : 'less');
            moves.push({ type, name, epoch: now.epoch, until: now.epoch, before: a, after, change: x, up, now: true });
        });
    });
    const at = new Map(past.map(e => [e.epoch, e]));
    moves.forEach(mv => { mv.ts = (at.get(mv.until) || at.get(mv.epoch) || {}).ts || null; });
    return moves.sort((a, b) => (b.until - a.until) || (b.change - a.change));
}
