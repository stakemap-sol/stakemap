// Where a wallet stakes: /wallet/. The address is typed here or stands behind
// the # sign, and it stays in this browser: its fingerprint (SHA-256) is made
// here, three characters of it name one of 4,096 files of the open data, and
// the sixteen after them find the rows of this wallet inside.
// Data: wallets/ for the stake, /yields.json for the names and what every
// validator earned, alerts/ for a commission that went up, logos/ for the faces.
(function () {
  'use strict';
  const form = document.getElementById('wal');
  const out = document.getElementById('wal-out');
  if (!form || !out || !window.fetch) return;
  const input = form.querySelector('input');
  const DATA = form.getAttribute('data-src');
  const OWN = form.getAttribute('data-own');
  const KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const SOL = 1e9;
  const FIRST = 20;
  const files = new Map();
  const get = (url) => {
    if (!files.has(url)) files.set(url, fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((x) => { if (!x) files.delete(url); return x; }));
    return files.get(url);
  };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const number = (v, digits) => v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const amount = (lamports) => { const v = lamports / SOL; return number(v, v >= 1000 ? 0 : 2); };
  const rate = (v) => number(v, 2) + '%';
  const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
  const short = (key) => key.slice(0, 4) + '...' + key.slice(-4);
  let asked = '';

  async function fingerprint(text) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const say = (html, kind) => { out.innerHTML = '<p class="wal-say' + (kind ? ' is-' + kind : '') + '">' + html + '</p>'; };

  // ---- one wallet ------------------------------------------------------------
  async function look(address) {
    asked = address;
    if (!KEY.test(address)) { say('That is no address of a Solana wallet: it has 32 to 44 letters and digits. A name like you.sol cannot be read here, please type the address behind it.', 'bad'); return; }
    if (!window.crypto || !crypto.subtle) { say('This browser cannot make the fingerprint of an address.', 'bad'); return; }
    say('Looking the wallet up...', 'wait');
    const mark = await fingerprint(address);
    const [file, all, silent] = await Promise.all([get(DATA + 'wallets/' + mark.slice(0, 3) + '.json'), get('/yields.json'), get(DATA + 'validators/silent.json')]);
    if (asked !== address) return;
    if (!file) { say('The data did not arrive. Please try once more.', 'bad'); return; }
    const key = mark.slice(3, 19);
    const rows = file.wallets[key] || [];
    const idle = file.idle[key] || [0, 0];
    const known = new Map(((all && all.validators) || []).map((v) => [v.vote_account, v]));
    lookedUp(address, rows.length || idle[0] ? 'yes' : 'no');
    if (!rows.length && !idle[0]) {
      const v = known.get(address);
      say(v ? 'This is the vote account of a validator: <a href="/validators/' + address + '/">' + esc(v.name) + '</a>. Type the address of a wallet to see where it stakes.'
        : 'No stake belongs to this address in epoch ' + file.epoch + '. SOL in a liquid staking token like JitoSOL or mSOL is staked by its pool and is not shown here: <a href="/yields/#tokens">what their holders earned</a>. If this is the address of a stake account, type the wallet that owns it.');
      return;
    }
    const list = rows.length ? await get(DATA + 'wallets/' + file.votes_file) : { votes: [] };
    if (asked !== address) return;
    if (!list) { say('The data did not arrive. Please try once more.', 'bad'); return; }
    const held = rows.map((r) => ({ vote: list.votes[r[0]], active: r[1] || 0, coming: r[2] || 0, leaving: r[3] || 0, locked: r[4] || 0 })).filter((x) => x.vote);
    held.forEach((x) => { x.sum = x.active + x.coming; x.v = known.get(x.vote) || null; });
    held.sort((a, b) => b.sum - a.sum);
    // (a validator that is too young or too small for a rate has its name in the index)
    if (held.some((x) => !x.v)) {
      const index = await get(DATA + 'validators/index.json');
      if (asked !== address) return;
      const names = new Map(((index && index.validators) || []).map((v) => [v.vote, v]));
      held.forEach((x) => { const i = names.get(x.vote); if (i) x.i = i; });
    }
    // (who has missed a whole epoch: an hour of outage is no news, and an old file says nothing)
    const quiet = silent && silent.validators && Date.now() - Date.parse(silent.ts) < 36e5 ? silent : null;
    held.forEach((x) => { const s = quiet && quiet.validators[x.vote]; if (s && (!s[0] || s[0] < quiet.epoch - 1)) x.silent = { epoch: s[0] || 0, day: s[2] || '' }; });
    draw(address, file, held, idle, all);
    const warned = await Promise.all(held.slice(0, 12).map((x) => get(DATA + 'alerts/' + x.vote + '.json').then((a) => [x, ((a && a.alerts) || []).filter((n) => n.open && n.kind === 'terms')])));
    if (asked !== address) return;
    const notes = document.getElementById('wal-notes');
    const more = warned.filter((w) => w[1].length).map((w) => '<li>' + who(w[0]) + ': ' + esc(w[1][0].title) + '.</li>').join('');
    if (notes && more) { notes.querySelector('ul').insertAdjacentHTML('beforeend', more); notes.hidden = false; }
  }
  // Since when a validator has not voted: for a sentence, and short for its line in the list.
  const silentDay = (x, style) => new Intl.DateTimeFormat('en-GB', { ...style, timeZone: 'UTC' }).format(new Date(x.silent.day + 'T12:00:00Z')).replace(' ', '\u00a0');
  const silentWords = (x) => (!x.silent.epoch ? 'yet' : x.silent.day ? 'since ' + silentDay(x, { day: 'numeric', month: 'long', year: 'numeric' }) : 'for a long time');
  const nameOf = (x) => ((x.v && x.v.name) || (x.i && x.i.name) || '').trim() || short(x.vote);
  const who = (x) => '<a href="/validators/' + x.vote + '/">' + esc(nameOf(x)) + '</a>';
  const face = (x) => {
    const words = nameOf(x).replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/);
    const letters = ((words[0] || '?')[0] + (words[1] ? words[1][0] : '')).toUpperCase();
    return '<span class="face" aria-hidden="true">' + esc(letters) + '<img src="' + DATA + 'logos/' + x.vote + '.webp" alt="" width="36" height="36" loading="lazy" decoding="async"></span>';
  };

  // (that a wallet was looked up, for the statistics: once per visit, whether it stakes, never which one it was. The examples of the page do not count)
  const counted = new Set();
  function lookedUp(address, found) {
    if (counted.has(address) || Array.from(document.querySelectorAll('.wal-try a')).some((a) => a.getAttribute('href') === '#' + address)) return;
    counted.add(address);
    if (window.plausible) window.plausible('Wallet', { url: location.origin + '/wallet/', props: { found } });
  }

  // ---- what there is to see --------------------------------------------------
  function draw(address, file, held, idle, all) {
    const net = (all && all.network) || {};
    const median = net.median_year_percent;
    const total = held.reduce((a, x) => a + x.sum, 0);
    const sum = (k) => held.reduce((a, x) => a + x[k], 0);
    // the rate of the whole wallet: every validator by the stake it holds
    const rated = held.filter((x) => x.v && typeof x.v.year_percent_30_epochs === 'number' && x.active > 0);
    const weight = rated.reduce((a, x) => a + x.active, 0);
    const year = weight > sum('active') * 0.9 && weight > 0 ? rated.reduce((a, x) => a + x.active * x.v.year_percent_30_epochs, 0) / weight : null;
    const gap = year !== null && median ? year - median : null;
    const states = [sum('coming') ? ['up', '+' + amount(sum('coming')), 'begin with the next epoch'] : null, sum('leaving') ? ['down', '-' + amount(sum('leaving')), 'leave with the next epoch'] : null,
      sum('locked') ? ['', amount(sum('locked')), 'are still locked'] : null].filter(Boolean);
    const notes = [];
    if (idle[0] >= SOL / 10) notes.push('<b>' + amount(idle[0]) + ' SOL</b> lie in ' + many(idle[1], 'stake account', 'stake accounts') + ' without a validator and earn nothing. You can stake them again or take them out in your wallet app.');
    // (a pool with hundreds of validators: only those that matter for this wallet)
    const said = [], dead = [];
    held.forEach((x) => {
      const v = x.v;
      const push = (text) => said.push(text);
      // (stake that earns nothing is told however small its part is)
      if (x.silent && x.sum >= SOL / 10) { dead.push('<b>' + who(x) + ' has not voted ' + silentWords(x) + '</b>, so ' + amount(x.sum) + ' SOL there earn nothing. In your wallet app you can switch this stake off, and give it to another validator when the epoch is over.'); return; }
      if (x.sum < total * 0.02) return;
      if (x.i && !x.i.stake_rank) push(who(x) + ' has no active stake in the network any more, so ' + amount(x.sum) + ' SOL there earn nothing.');
      else if (v && v.commission_percent >= 100) push(who(x) + ' keeps every reward: its commission is 100%.');
      else if (v && median && typeof v.year_percent_30_epochs === 'number' && x.active * (median - v.year_percent_30_epochs) / 100 >= SOL / 20 && v.year_percent_30_epochs < median - 0.25) push(who(x) + ' brought ' + rate(v.year_percent_30_epochs) + ' a year, the median validator ' + rate(median) + ': on ' + amount(x.active) + ' SOL that is about ' + amount(x.active * (median - v.year_percent_30_epochs) / 100) + ' SOL a year.');
    });
    notes.push(...dead.concat(said).slice(0, 5));
    const color = (i) => 'var(--w' + Math.min(i, 5) + ')';
    const parts = held.slice(0, 24).map((x, i) => [x.sum, color(i)]);
    const rest = total - parts.reduce((a, p) => a + p[0], 0);
    if (rest > 0) parts.push([rest, 'var(--w5)']);
    const bar = held.length > 1 ? '<div class="wal-bar" aria-hidden="true">' + parts.map((p) => '<i style="flex:' + Math.max(0.004, p[0] / (total || 1)).toFixed(4) + ' 1 0;background:' + p[1] + '"></i>').join('') + '</div>' : '';
    const line = (x, i) => {
      const v = x.v;
      const part = total ? x.sum / total * 100 : 0;
      const own = v && typeof v.year_percent_30_epochs === 'number' ? v.year_percent_30_epochs : null;
      const d = own !== null && median ? own - median : null;
      const even = d !== null && Math.abs(d) < 0.03;
      const facts = [];
      if (x.silent) facts.push('<span class="down">' + (!x.silent.epoch ? 'has not voted yet' : x.silent.day ? 'no vote since ' + silentDay(x, { day: 'numeric', month: 'short' }) : 'does not vote') + '</span>');
      if (v) facts.push('commission ' + v.commission_percent + '%' + (v.mev_commission_percent === null ? '' : ', MEV ' + Number(v.mev_commission_percent) + '%'));
      if (v && v.highest_commission_percent > v.commission_percent) facts.push('once ' + v.highest_commission_percent + '%');
      if (v && v.thousand_sol_since_july_2025) facts.push('1,000 SOL of July 2025 are ' + number(v.thousand_sol_since_july_2025, 2));
      const moves = [x.coming ? '<span class="up">+' + amount(x.coming) + ' with the next epoch</span>' : '', x.leaving ? '<span class="down">-' + amount(x.leaving) + ' with the next epoch</span>' : '', x.locked ? '<span>' + amount(x.locked) + ' locked</span>' : ''].filter(Boolean).join('');
      return '<li' + (i >= FIRST ? ' hidden' : '') + ' style="--w:' + color(i) + '">' + face(x) + '<div class="wal-who"><b>' + who(x) + '</b><small>' + (facts.join(', ') || 'too young or too small for a rate') + '</small></div>' +
        '<div class="wal-sol"><b>' + amount(x.sum) + '</b><small>SOL' + (held.length > 1 ? ', ' + (part < 1 ? '<1' : Math.round(part)) + '%' : '') + '</small></div>' +
        '<div class="wal-year"><b>' + (own === null ? '-' : rate(own)) + '</b><small' + (d === null || even ? '' : ' class="' + (d >= 0 ? 'up' : 'down') + '"') + '>' + (d === null ? 'a year' : even ? 'a year, as the median' : (d >= 0 ? '+' : '-') + number(Math.abs(d), 2) + ' to the median') + '</small></div>' +
        (moves ? '<div class="wal-moves">' + moves + '</div>' : '') + '</li>';
    };
    const mine = known(all, OWN);
    const maker = mine && !held.some((x) => x.vote === OWN) && address !== OWN && mine.thousand_sol_since_july_2025
      ? '<div class="wal-maker">' + face({ vote: OWN, v: mine }) + '<p>StakeMap is made by <a href="/validators/' + OWN + '/">CryptoVik</a>, a validator with ' + mine.commission_percent + '% commission and ' + Number(mine.mev_commission_percent || 0) + '% on MEV. Its stakers earned ' + rate(mine.year_percent_30_epochs) + ' a year at the same pace. Staking with it keeps this map free.</p><a class="go" href="https://cryptovik.info/#stake" target="_blank" rel="noopener">Stake with CryptoVik</a></div>' : '';
    // (what one can tell others: neither the address nor an amount stands in it, and the link is the one of the page)
    const free = held.length > 0 && held.every((x) => x.v && x.v.commission_percent === 0 && !Number(x.v.mev_commission_percent || 0));
    const named = Array.from(document.querySelectorAll('.wal-try a')).some((a) => a.getAttribute('href') === '#' + address);
    const words = '\u2600\uFE0F My SOL earns ' + (year === null ? '' : number(year, 1)) + '% a year on Solana with ' + many(held.length, 'validator', 'validators') + (free ? (held.length > 1 ? ', and none of them takes a commission' : ', and it takes no commission') : '') + '! What does yours do? No sign-in, and the address stays in your browser:';
    const tell = year !== null && !named ? '<div class="yr-share"><textarea rows="3" maxlength="240" spellcheck="false" aria-label="The words of your post, change them as you like">' + esc(words) + '</textarea><div class="yr-do"><a class="yr-gold" data-tell href="' + esc(post(words)) + '" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg><span>Share what it earns</span></a></div></div>' : '';
    out.innerHTML = '<section class="wal-card"><div class="wal-head"><div><small>Wallet ' + esc(short(address)) + ', epoch ' + file.epoch + '</small><h2>' + (held.length ? amount(total) + ' SOL with ' + many(held.length, 'validator', 'validators') : 'Nothing is staked now') + '</h2></div>' +
      '<button type="button" class="yr-b" data-copy>Copy the link</button></div>' + bar +
      (states.length || year !== null ? '<dl class="wal-facts">' + (year !== null ? '<div><dt>What it earns</dt><dd>' + rate(year) + '<small>a year, at the pace of the last 30 epochs</small></dd></div>' +
        '<div><dt>In SOL</dt><dd>' + amount(sum('active') * year / 100) + '<small>a year at this pace</small></dd></div>' +
        (gap !== null ? '<div><dt>The median validator</dt><dd>' + rate(median) + '<small class="' + (gap >= 0 ? 'up' : 'down') + '">this wallet is ' + number(Math.abs(gap), 2) + (gap >= 0 ? ' above it' : ' below it') + '</small></dd></div>' : '') : '') +
        states.map((s) => '<div><dt>On the move</dt><dd class="' + s[0] + '">' + s[1] + '<small>SOL ' + s[2] + '</small></dd></div>').join('') + '</dl>' : '') +
      '<div class="wal-notes" id="wal-notes"' + (notes.length ? '' : ' hidden') + '><h3>Worth a look</h3><ul>' + notes.map((n) => '<li>' + n + '</li>').join('') + '</ul></div>' +
      (held.length ? '<ol class="wal-list">' + held.map(line).join('') + '</ol>' + (held.length > FIRST ? '<button type="button" class="yr-b" data-all>Show all ' + held.length + ' validators</button>' : '') : '') +
      '<p class="wal-foot">Read once per epoch from the chain, after commission, with MEV. Past rates are no promise.</p>' + tell + maker + '</section>';
    // (a logo that is not there leaves the letters)
    out.querySelectorAll('img').forEach((img) => img.addEventListener('error', () => img.remove()));
  }
  const post = (words) => 'https://x.com/intent/post?text=' + encodeURIComponent(words.trim()) + '&url=' + encodeURIComponent('https://stakemap.info/wallet/') + '&via=stakemap_sol';
  out.addEventListener('input', (e) => { const go = out.querySelector('[data-tell]'); if (go && e.target.matches('textarea')) go.href = post(e.target.value); });
  const known = (all, vote) => ((all && all.validators) || []).find((v) => v.vote_account === vote) || null;

  // ---- the field and the address behind the # sign ---------------------------
  // (#idle and the like lead to a part of this page, they are no address)
  const fromHash = () => { try { const x = decodeURIComponent(location.hash.slice(1)).trim(); return x && document.getElementById(x) ? '' : x; } catch (_) { return ''; } };
  function open() {
    const address = fromHash();
    if (!address) { asked = ''; out.innerHTML = ''; return; }
    if (input.value.trim() !== address) input.value = address;
    look(address);
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const address = input.value.trim();
    if (!address) return;
    input.blur();
    if (fromHash() === address) look(address);
    else location.hash = address;
  });
  // (the names are asked for as soon as somebody begins to type)
  input.addEventListener('focus', () => { get('/yields.json'); }, { once: true });
  // (how often people share, for the statistics: the page and the way, never the wallet)
  const told = (how) => { if (window.plausible) window.plausible('Share', { url: location.origin + '/wallet/', props: { page: 'wallet', voice: 'stake', how } }); };
  out.addEventListener('click', (e) => {
    const all = e.target.closest('[data-all]');
    const copy = e.target.closest('[data-copy]');
    if (e.target.closest('[data-tell]')) told('post');
    if (copy) told('link');
    if (all) { out.querySelectorAll('.wal-list li[hidden]').forEach((li) => { li.hidden = false; }); all.remove(); }
    if (copy && navigator.clipboard) navigator.clipboard.writeText(location.href).then(() => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy the link'; }, 1600); }).catch(() => {});
  });
  window.addEventListener('hashchange', open);
  open();
})();
