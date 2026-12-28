// Compare what stakers earned: up to four validators and pool tokens side by
// side, on /yields/. The page is whole without this script; it adds a field to
// find somebody, a line for each of them against the median validator, the
// numbers next to each other and an address to share: /yields/?compare=a,b
// Data: /yields.json for the names, yields/ of the open data for the lines.
(function () {
  'use strict';
  const box = document.getElementById('compare');
  if (!box || !window.fetch) return;
  const DATA = box.getAttribute('data-src');
  const EXAMPLE = (box.getAttribute('data-example') || '').split(',').filter(Boolean);
  const MAX = 4;
  const START = 820;
  const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const files = new Map();
  const get = (url) => {
    if (!files.has(url)) files.set(url, fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((x) => { if (!x) files.delete(url); return x; }));
    return files.get(url);
  };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const two = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (v) => (v === null || v === undefined ? '-' : Number(v.toFixed(2)) + '%');
  const plus = (v) => (v > 0 ? '+' : v < 0 ? '-' : '') + two(Math.abs(v));

  let all = null; // every validator and token by its id
  const group = new Map(); // JITO_POOL -> jito: the app knows a pool by its group
  let picked = []; // ids, in the order they were chosen
  let example = false;
  let lines = [];

  // ---- who there is ----------------------------------------------------------
  function load() {
    return get('/yields.json').then((d) => {
      if (!d) return null;
      if (!all) {
        all = new Map();
        d.tokens.forEach((t) => { const id = ((t.url || '').split('/stakers/')[1] || t.group.toLowerCase()).replace(/\/$/, ''); group.set(t.group, id); all.set(id, { token: true, name: t.token, more: t.name === t.token ? '' : t.name, link: t.url, thousand: t.thousand_sol_since_july_2025, place: t.place, year: t.year_percent_30_epochs, kept: t.fee_percent, leave: t.stake_withdraw_fee_percent, group: t.group, validators: t.validators, logo: t.logo }); });
        d.validators.forEach((v) => all.set(v.vote_account, { token: false, name: v.name, more: '', link: '/validators/' + v.vote_account + '/', thousand: v.thousand_sol_since_july_2025, place: v.place, year: v.year_percent_30_epochs, kept: v.commission_percent, mev: v.mev_commission_percent, high: v.highest_commission_percent, mevHigh: v.highest_mev_commission_percent, raises: v.times_commission_raised }));
        all.network = d.network;
        all.epoch = d.epoch;
      }
      return all;
    });
  }

  // ---- the lines -------------------------------------------------------------
  // 1,000 SOL with the validator in the middle of every epoch, bent so that the
  // last point is the median of the table.
  function median(net) {
    const out = [1000];
    net.epochs.forEach((e) => out.push(out[out.length - 1] * (1 + e[1] / 1e9)));
    const end = all.network.median_thousand_sol / out[out.length - 1];
    return out.map((v, i) => v * (1 + (end - 1) * (i / (out.length - 1))));
  }
  // The reward joins the stake by itself, tips and shared fees lie beside it.
  // A validator that came later begins on the line of the median.
  function ofValidator(y, base) {
    const from = y.first_epoch - START;
    let grown = base[from];
    let side = 0;
    const out = new Array(from).fill(null).concat([grown]);
    y.inflation.forEach((v, k) => {
      side += grown * ((y.mev[k] || 0) + (y.fees[k] || 0)) / 1e9;
      grown *= 1 + (v || 0) / 1e9;
      out.push(grown + side);
    });
    return out;
  }
  // The price of a token is known in single epochs: between two of them it is
  // taken to have moved with the median.
  function ofToken(p, base) {
    const known = p.prices.filter((x) => x[0] >= START && x[0] - START < base.length);
    if (known.length < 2) return null;
    const first = known[0];
    const at = known.map((x) => [x[0] - START, (base[first[0] - START] * x[1]) / first[1]]);
    const out = new Array(at[0][0]).fill(null);
    for (let i = 0; i < at.length - 1; i += 1) {
      const [a, va] = at[i];
      const [b, vb] = at[i + 1];
      const ra = Math.log(va / base[a]);
      const rb = Math.log(vb / base[b]);
      for (let t = a; t < b; t += 1) out.push(base[t] * Math.exp(ra + ((rb - ra) * (t - a)) / (b - a)));
    }
    out.push(at[at.length - 1][1]);
    return out;
  }
  function build() {
    return Promise.all([get(DATA + 'network.json'), get(DATA + 'pools.json')].concat(picked.map((id) => (KEY.test(id) ? get(DATA + 'by-validator/' + id + '.json') : null)))).then(([net, pools, ...own]) => {
      if (!net) return null;
      const base = median(net);
      const rows = picked.map((id, i) => {
        const x = all.get(id);
        const pool = x.token && pools ? pools.pools.find((p) => p.group === x.group) : null;
        const line = x.token ? pool && ofToken(pool, base) : own[i] && ofValidator(own[i], base);
        return { id, x, line, since: line ? START + line.findIndex((v) => v !== null) : null };
      });
      return { base, rows, epochs: net.epochs };
    });
  }

  // ---- the drawing -----------------------------------------------------------
  const face = (x) => '<span class="face" aria-hidden="true">' + esc((x.name.replace(/[^\p{L}\p{N}]/gu, '') || '?').slice(0, 2).toUpperCase()) + (x.logo ? '<img src="' + esc(x.logo) + '" alt="" width="28" height="28" onerror="this.remove()">' : '') + '</span>';
  function chart(d) {
    const rows = d.rows.filter((r) => r.line);
    if (!rows.length) return '';
    const n = d.base.length;
    const diff = rows.map((r) => r.line.map((v, i) => (v === null || i >= n ? null : v - d.base[i])));
    const flat = diff.flat().filter((v) => v !== null);
    const top = Math.max(1, ...flat);
    const low = Math.min(-1, ...flat);
    const room = (top - low) * 0.08;
    const hi = top + room;
    const lo = low - room;
    const Y = (v) => ((hi - v) / (hi - lo)) * 100;
    const X = (i) => (i / (n - 1)) * 1000;
    const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((s) => (hi - lo) / s <= 6) || 500;
    const ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(Math.round(v * 10) / 10);
    const path = (ys) => { let s = ''; let pen = false; ys.forEach((v, i) => { if (v === null) { pen = false; return; } s += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(2); pen = true; }); return s; };
    lines = { rows, diff, n, base: d.base, Y, times: d.epochs };
    return '<figure class="cmp-chart"><p>SOL more or less than with the median validator, for 1,000 SOL staked in July 2025</p><div class="cmp-plot" tabindex="0" role="img" aria-label="' + esc(rows.map((r, k) => r.x.name + ' ' + plus(diff[k][diff[k].length - 1])).join(', ')) + '">' +
      ticks.map((v) => '<i class="' + (v === 0 ? 'zero' : '') + '" style="top:' + Y(v).toFixed(2) + '%"><small>' + (v > 0 ? '+' : '') + v + '</small></i>').join('') +
      '<svg viewBox="0 0 1000 100" preserveAspectRatio="none">' + diff.map((ys, k) => '<path class="c' + picked.indexOf(rows[k].id) + '" d="' + path(ys) + '"/>').join('') + '</svg><span class="cmp-x" hidden></span><div class="cmp-tip" hidden></div></div><div class="cmp-time">' + months(d.epochs) + '</div></figure>';
  }
  function months(epochs) {
    // (the end of an epoch from the lengths of those after it)
    let t = Date.now();
    const at = new Array(epochs.length);
    for (let i = epochs.length - 1; i >= 0; i -= 1) { at[i] = t; t -= epochs[i][4] * 1000; }
    lines.at = at;
    const out = [];
    let last = '';
    at.forEach((x, i) => { const m = new Date(x).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }); if (m !== last && last && i > 8 && i < at.length - 14 && new Date(x).getUTCMonth() % 3 === 0) out.push('<span style="left:' + ((i / at.length) * 100).toFixed(1) + '%">' + m + (new Date(x).getUTCMonth() === 0 ? ' ' + new Date(x).getUTCFullYear() : '') + '</span>'); last = m; });
    return out.join('');
  }
  /** What a validator kept in the past: "raised once, up to 10% since July 2025". */
  function past(x) {
    const said = [x.raises ? 'raised ' + (x.raises === 1 ? 'once' : x.raises + ' times') : '', x.high > x.kept ? 'up to ' + pct(x.high) : '', x.mevHigh > x.mev ? 'MEV up to ' + pct(x.mevHigh) : ''].filter(Boolean).join(', ');
    return (said || 'never more') + ' since ' + (x.thousand ? 'July 2025' : 'it began');
  }
  function numbers(d) {
    const X = d.rows.map((r) => r.x);
    const best = (list, high) => { const ok = list.filter((v) => typeof v === 'number'); return ok.length > 1 ? (high ? Math.max(...ok) : Math.min(...ok)) : NaN; };
    const thousand = X.map((x) => x.thousand);
    const year = X.map((x) => x.year);
    const kept = X.map((x) => x.kept);
    const row = (title, cells) => '<div class="cmp-row"><h3>' + title + '</h3>' + cells.map((c, i) => '<div class="c' + i + (c.best ? ' best' : '') + '">' + c.html + '</div>').join('') + '</div>';
    const cell = (html, isBest) => ({ html, best: !!isBest });
    return '<div class="cmp-table" style="--n:' + X.length + '">' +
      row('1,000 SOL of July 2025 are now', X.map((x, i) => cell(x.thousand ? '<b>' + two(x.thousand) + '</b>' : '<small>' + (d.rows[i].since > START ? 'since epoch ' + d.rows[i].since : 'not known') + '</small>', x.thousand === best(thousand, true)))) +
      row('A year, at the pace of the last 30 epochs', X.map((x) => cell(typeof x.year === 'number' ? '<b>' + x.year.toFixed(2) + '%</b>' : '<small>no steady rate</small>', x.year === best(year, true)))) +
      row('Share of the rewards kept today', X.map((x) => cell('<b>' + pct(x.kept) + '</b><small>' + (x.token ? 'by the pool' : (typeof x.mev === 'number' ? 'and ' + pct(x.mev) + ' of MEV, ' : '') + past(x)) + '</small>', x.kept === best(kept, false)))) +
      row('Your stake is with', X.map((x) => cell(x.token ? '<b>' + (x.validators || '-') + '</b><small>' + (x.validators === 1 ? 'validator' : 'validators') + ' of the pool</small>' : '<b>1</b><small>validator, your keys</small>'))) +
      row('To leave', X.map((x) => cell(x.token ? (typeof x.leave === 'number' ? '<b>' + pct(x.leave) + '</b><small>or a swap at any time</small>' : '<b>swap</b><small>at any time, other ways at the pool</small>') : '<b>0%</b><small>at the end of an epoch</small>'))) + '</div>';
  }
  function chips() {
    return picked.map((id, i) => { const x = all.get(id); return '<li class="c' + i + '">' + face(x) + '<span>' + (x.link ? '<a href="' + esc(x.link.replace(/^https:\/\/stakemap\.info/, '')) + '">' + esc(x.name) + '</a>' : '<b>' + esc(x.name) + '</b>') + '<small>' + (x.token ? 'token' : 'validator') + (x.place ? ', place ' + x.place : '') + '</small></span><button type="button" data-drop="' + esc(id) + '" aria-label="Take ' + esc(x.name) + ' out">x</button></li>'; }).join('');
  }
  let turn = 0;
  function draw() {
    const mine = (turn += 1);
    box.querySelector('.cmp-picked').innerHTML = chips();
    const note = box.querySelector('.cmp-note');
    note.innerHTML = !picked.length ? 'Choose up to four, here or with the + in the tables below.' : (example ? 'An example: the three largest pool tokens and CryptoVik, the validator that builds StakeMap. Choose your own.' : (picked.length === MAX ? 'Four at a time is the maximum.' : '')) + (picked.length && !example ? ' <button type="button" class="cmp-share">Copy the link</button>' : '');
    marks();
    const out = box.querySelector('.cmp-out');
    if (!picked.length) { out.innerHTML = ''; return Promise.resolve(); }
    out.classList.add('wait');
    return build().then((d) => {
      if (mine !== turn) return;
      out.classList.remove('wait');
      out.innerHTML = d ? chart(d) + numbers(d) + '<p class="cmp-foot">Tokens are shown before any exit fee; between epochs with a known price their line follows the median. Past rates are no promise.</p>' : '<p>The lines cannot be loaded right now. Please try again in a few minutes.</p>';
    });
  }

  // ---- what people do ----------------------------------------------------------
  function put(ids, own) {
    picked = ids.map((id) => group.get(id) || id).filter((id, i, list) => all.has(id) && list.indexOf(id) === i).slice(0, MAX);
    example = !own;
    if (own) {
      const url = new URL(window.location.href);
      if (picked.length) url.searchParams.set('compare', picked.join(',')); else url.searchParams.delete('compare');
      window.history.replaceState(null, '', url.pathname + (picked.length ? '?compare=' + picked.join(',') : '') + url.hash);
    }
    return draw();
  }
  const toggle = (id) => put((example ? [] : picked).includes(id) ? picked.filter((x) => x !== id) : (example ? [] : picked).concat(id), true);
  let inView = false; // (the bar leads to the comparison, so it waits while that is on the screen)
  const bar = document.createElement('a');
  bar.className = 'cmp-bar';
  bar.href = '#compare';
  bar.hidden = true;
  document.body.appendChild(bar);
  function marks() {
    document.querySelectorAll('.cmp-add').forEach((b) => { const on = !example && picked.includes(b.getAttribute('data-id')); b.setAttribute('aria-pressed', on); b.disabled = !on && !example && picked.length >= MAX; });
    bar.hidden = example || !picked.length || inView;
    bar.textContent = picked.length + ' of ' + MAX + ' chosen, compare';
  }
  new IntersectionObserver((seen) => { inView = seen[seen.length - 1].isIntersecting; bar.hidden = example || !picked.length || inView; }).observe(box);
  // A + in every row of the tables below.
  document.querySelectorAll('.sm-page table a[href^="/validators/"], .sm-page table a[href^="/stakers/"]').forEach((a) => {
    const id = a.getAttribute('href').split('/')[2];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cmp-add';
    b.setAttribute('data-id', id);
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', 'Compare ' + a.textContent);
    a.closest('td').appendChild(b);
  });
  document.addEventListener('click', (e) => {
    const add = e.target.closest('.cmp-add');
    if (add) { load().then((x) => x && toggle(add.getAttribute('data-id'))); return; }
    const drop = e.target.closest('[data-drop]');
    if (drop) { put(picked.filter((x) => x !== drop.getAttribute('data-drop')), true); return; }
    const share = e.target.closest('.cmp-share');
    if (share) { navigator.clipboard.writeText('https://stakemap.info/yields/?compare=' + picked.join(',')).then(() => { share.textContent = 'Copied'; setTimeout(() => { share.textContent = 'Copy the link'; }, 1600); }).catch(() => {}); }
  });

  // The field: names, tokens and vote accounts, the best places first.
  const input = box.querySelector('input');
  const list = box.querySelector('.cmp-find ul');
  let found = [];
  let at = -1;
  const show = () => {
    list.hidden = !found.length;
    input.setAttribute('aria-expanded', String(!!found.length));
    list.innerHTML = found.map(([id, x], i) => '<li role="option" id="cmp-o' + i + '" data-id="' + esc(id) + '" aria-selected="' + (i === at) + '">' + face(x) + '<span>' + esc(x.name) + '<small>' + esc(x.more || (x.token ? 'token of a pool' : id.slice(0, 8) + '...' + id.slice(-4))) + '</small></span><b>' + (x.thousand ? two(x.thousand) : typeof x.year === 'number' ? x.year.toFixed(2) + '% a year' : '') + '</b></li>').join('');
    if (at >= 0) input.setAttribute('aria-activedescendant', 'cmp-o' + at); else input.removeAttribute('aria-activedescendant');
  };
  const seek = () => {
    const words = input.value.trim().toLowerCase();
    if (!words || !all) { found = []; at = -1; show(); return; }
    const rank = ([id, x]) => { const n = x.name.toLowerCase(); return n === words ? 0 : n.startsWith(words) ? 1 : n.includes(words) || (x.more || '').toLowerCase().includes(words) ? 2 : id.toLowerCase().startsWith(words) ? 3 : 9; };
    found = Array.from(all).map((e) => [rank(e), e]).filter((r) => r[0] < 9).sort((a, b) => a[0] - b[0] || Number(b[1][1].token) - Number(a[1][1].token) || (a[1][1].place || 1e4) - (b[1][1].place || 1e4)).slice(0, 7).map((r) => r[1]);
    at = found.length ? 0 : -1;
    show();
  };
  const take = (id) => { input.value = ''; found = []; at = -1; show(); if (!picked.includes(id) || example) toggle(id); };
  input.addEventListener('focus', () => load());
  input.addEventListener('input', () => load().then(seek));
  input.addEventListener('blur', () => setTimeout(() => { found = []; show(); }, 180));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (found.length) { at = (at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; show(); } }
    if (e.key === 'Enter' && found[at]) { e.preventDefault(); take(found[at][0]); }
    if (e.key === 'Escape') { found = []; show(); }
  });
  list.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); take(li.getAttribute('data-id')); } });

  // The pointer over the lines: every value of one epoch.
  let spot = -1;
  function point(i) {
    const plot = box.querySelector('.cmp-plot');
    if (!plot || !lines.rows) return;
    const tip = plot.querySelector('.cmp-tip');
    const x = plot.querySelector('.cmp-x');
    spot = i;
    tip.hidden = x.hidden = i < 0;
    if (i < 0) return;
    const left = (i / (lines.n - 1)) * 100;
    x.style.left = left + '%';
    tip.style.left = left > 50 ? 'auto' : 'calc(' + left + '% + 10px)';
    tip.style.right = left > 50 ? 'calc(' + (100 - left) + '% + 10px)' : 'auto';
    const day = lines.at[Math.min(i, lines.at.length) - 1] || lines.at[0];
    tip.innerHTML = '<b>' + (i ? 'After epoch ' + (START + i - 1) : 'July 2025') + '<small>' + new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) + '</small></b>' +
      lines.rows.map((r, k) => ({ r, k, v: lines.diff[k][i] })).filter((q) => typeof q.v === 'number').sort((a, b) => b.v - a.v).map((q) => '<span class="c' + picked.indexOf(q.r.id) + '"><i></i>' + esc(q.r.x.name) + '<em>' + two(q.r.line[i]) + '</em><strong>' + plus(q.v) + '</strong></span>').join('') +
      '<span><i class="dash"></i>median<em>' + two(lines.base[i]) + '</em></span>';
  }
  const over = (e) => { const plot = e.target.closest && e.target.closest('.cmp-plot'); if (!plot) { if (spot >= 0) point(-1); return; } const r = plot.getBoundingClientRect(); point(Math.max(0, Math.min(lines.n - 1, Math.round(((e.clientX - r.left) / r.width) * (lines.n - 1))))); };
  box.addEventListener('pointermove', over);
  box.addEventListener('pointerdown', over);
  box.addEventListener('pointerleave', () => point(-1));
  box.addEventListener('keydown', (e) => {
    if (!e.target.classList.contains('cmp-plot') || !lines.n) return;
    const go = { ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30 }[e.key];
    if (go || e.key === 'Home' || e.key === 'End') { e.preventDefault(); point(e.key === 'Home' ? 0 : e.key === 'End' ? lines.n - 1 : Math.max(0, Math.min(lines.n - 1, (spot < 0 ? lines.n - 1 : spot) + go))); }
    if (e.key === 'Escape') point(-1);
  });

  // The address decides what is shown first.
  box.hidden = false;
  const asked = (new URLSearchParams(window.location.search).get('compare') || '').split(',').filter(Boolean);
  if (asked.length) load().then((x) => { if (x) put(asked, true).then(() => box.scrollIntoView({ block: 'start' })); });
  else {
    // (nothing is loaded for the example before somebody comes near it)
    const near = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) { near.disconnect(); load().then((x) => { if (x && !picked.length) put(EXAMPLE, false); }); } }, { rootMargin: '300px' });
    near.observe(box);
  }
  window.addEventListener('popstate', () => { const ids = (new URLSearchParams(window.location.search).get('compare') || '').split(',').filter(Boolean); if (ids.length) load().then((x) => x && put(ids, true)); });
})();
