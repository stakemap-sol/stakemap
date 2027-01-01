// "Where is your SOL staked?": the page /wallet/. The address of a wallet never
// comes here: dashboard-assets/wallet.js makes its fingerprint in the browser
// and asks the open data for one of 4,096 files (DATA_API.md, "Wallets"). What
// stands here is what is the same for everybody: how many wallets stake, how
// large they are, and what the page can and cannot see.

import { DATA, HOME, esc, facts, fmtDate, link, table } from './kit.mjs';

const BRAND = ' | StakeMap';
const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const N = new Intl.NumberFormat('en-US');
const n0 = (v) => N.format(Math.round(v));
const share = (part, whole) => { const x = (part / whole) * 100; return `${x.toFixed(x >= 99 ? 2 : 1)}%`; };
const millions = (lamports) => `${(lamports / 1e15).toFixed(1)}M`;
const OWN = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub'; // the validator behind StakeMap, named as such where it stands
// (keys that the registry names in public: a look at a full page before one's own)
const EXAMPLES = [['Robinhood', '9vL28oEG95zcqAe2DRdA5nmv6jLiRbh8jj9Qbd9gxrH'], ['CoinSpot', '4GC3a1RkRXx5shwGP8pTY6cxXgSWkbfc66vM53a6qSKj'], ['OKX', '3WjxkXbu9JBosUWUnJpjzec7Wa4rSkWo9khUbbLDCssk']];

/** SOL in stake accounts that no validator has, in words and parts. now - wallets/index.json, "now"; the parts come only when the data has them. */
export function idleFacts(now) {
  const x = now?.idle;
  if (!x?.lamports || !now.lamports) return null;
  const all = now.lamports + x.lamports;
  const back = x.never ? Math.max(0, x.lamports - x.never.lamports) : 0;
  const large = (x.large || []).find((r) => r[0] === 10000 && r[1] > 0);
  const text = [`${millions(now.lamports)} SOL is staked. Another ${millions(x.lamports)} SOL lies in ${n0(x.accounts)} stake accounts of ${n0(x.wallets)} wallets that are with no validator, where it earns nothing and votes for nobody. So ${share(now.lamports, all)} of all SOL in stake accounts is at work.`];
  const more = [x.never && `${millions(x.never.lamports)} SOL of it has never been given to a validator, ${millions(back)} was taken back and left there.`,
    large && `Most of it belongs to few: ${n0(large[1])} accounts with 10,000 SOL or more hold ${millions(large[2])}.`,
    x.locked?.lamports > 0 && `${millions(x.locked.lamports)} is under a lock that still holds.`].filter(Boolean);
  if (more.length) text.push(more.join(' '));
  const parts = [['on', now.lamports, 'with a validator']].concat(x.never ? [['never', x.never.lamports, 'never given to one'], ['back', back, 'taken back and left there']] : [['idle', x.lamports, 'without a validator']]);
  const whole = (lamports) => Math.round(lamports / 1e9);
  const json = { sol: whole(x.lamports), accounts: x.accounts, wallets: x.wallets, ...(x.never ? { never_given_sol: whole(x.never.lamports), taken_back_sol: whole(back) } : {}), ...(x.locked ? { locked_sol: whole(x.locked.lamports) } : {}), ...(large ? { accounts_from_10000_sol: large[1], sol_in_them: whole(large[2]) } : {}) };
  return { h2: 'How much SOL is staked, and how much lies idle?', text, parts, all, json, short: `Another ${millions(x.lamports)} SOL lies in stake accounts without a validator.` };
}

/** wallets - wallets/index.json; yields - yields/latest.json or null. */
export function walletPage({ wallets, yields = null }, { structured, crumbsHtml, sourceMd }) {
  const now = wallets.now;
  const { epoch } = now;
  const date = wallets.ts;
  const path = '/wallet/';
  const h1 = 'Where is your SOL staked?';
  const title = `Solana stake checker: where a wallet stakes and what it earns${BRAND}`;
  const description = 'Type the address of a Solana wallet and see its validators, what they really earned for it and what lies idle. The address stays in your browser.';
  const lead = 'Type the address of a wallet and see with which validators it stakes, what they really earned for it, what they take and what lies idle. The address stays in your browser.';
  const from = (sol) => now.sizes.find((s) => s[0] === sol) || [sol, 0, 0];
  const large = from(1000);
  const median = yields?.network?.['30']?.median ?? null;
  const files = [['this page as JSON', `${HOME}/wallet.json`, 'application/json'], ['this page as Markdown', `${HOME}/wallet.md`, 'text/markdown'], ['the numbers of all wallets (JSON)', `${DATA}/wallets/index.json`, 'application/json']];
  const crumbs = [{ name: 'Your wallet', path }];
  const sizes = now.sizes.filter((s) => s[0] >= 1).map(([sol, count, lamports]) => [`${n0(sol)} SOL or more`, n0(count), share(lamports, now.lamports)]);
  const rest = idleFacts(now);
  const about = [
    ['Does StakeMap see the address?', 'No. The page makes a fingerprint of it in your browser and asks for one of 4,096 files by the first three characters of that fingerprint. About a hundred wallets share every file. The link of a wallet keeps the address behind the # sign, and browsers do not send that part to anybody.'],
    ['What about JitoSOL, mSOL and other tokens?', 'They are not here. SOL in a liquid staking token belongs to a stake pool, and the pool stakes it. What the holders of every token earned stands on the page of the yields.', '/yields/#tokens'],
    ['What does "idle" mean?', `SOL in a stake account that is with no validator earns nothing. The owner can stake it again or take it out, in the same wallet where it was staked.`],
    ['Why do the amounts differ from my wallet app?', `They are read once per epoch, the last time in epoch ${epoch}, and an epoch takes about a day. Rewards of the newest epoch come with the next reading.`],
  ];
  const body = `${crumbsHtml(crumbs)}<header class="top plain"><div><h1>${esc(h1)}</h1></div></header><div class="lead"><p>${esc(lead)}</p></div>
<form class="yr-find wal-find" id="wal" data-src="${DATA}/" data-own="${OWN}" autocomplete="off"><label for="wal-q">Address of the wallet</label><div><input id="wal-q" type="search" placeholder="9vL28oEG95zcqAe2..." autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search"><button class="yr-b main" type="submit">Show</button></div><p class="wal-try">Or look at one that is public: ${EXAMPLES.map(([name, key]) => `<a href="#${key}">${esc(name)}</a>`).join(', ')}</p></form>
<noscript><p>The look at a wallet is made in your browser, so it needs JavaScript. How to do it yourself stands in <a href="/api/">the description of the data</a>.</p></noscript>
<div id="wal-out" aria-live="polite"></div>
${facts([['Wallets that stake', n0(now.wallets), 'with 0.01 SOL or more'], ['With 1,000 SOL or more', n0(large[1]), `they hold ${share(large[2], now.lamports)} of all stake`], median ? ['The median validator', `${median.toFixed(2)}%`, 'a year for its stakers'] : null, ['Without a validator', now.idle?.lamports ? `${millions(now.idle.lamports)} SOL` : '', 'in stake accounts that earn nothing']])}
${rest ? `<section id="idle"><h2>${esc(rest.h2)}</h2><div class="idle-bar" aria-hidden="true">${rest.parts.map(([key, lamports]) => `<i class="${key}" style="width:${((lamports / rest.all) * 100).toFixed(2)}%"></i>`).join('')}</div><ul class="idle-key">${rest.parts.map(([key, lamports, words]) => `<li class="${key}"><b>${millions(lamports)} SOL</b> ${esc(words)}</li>`).join('')}</ul>${rest.text.map((p) => `<p>${esc(p)}</p>`).join('')}</section>
` : ''}<section><h2>How large the wallets are that stake SOL</h2>${table(`Wallets by the stake they hold, epoch ${epoch}`, [{ text: 'Stake of a wallet' }, { text: 'Wallets', num: 1 }, { text: 'Share of all stake', num: 1 }], sizes)}<p>A wallet is whoever can take the stake back: a person, a company, or the key of a pool or a program, which counts as one.</p></section>
${about.map(([q, a, href]) => `<section class="wal-q"><h2>${esc(q)}</h2><p>${esc(a)}${href ? ` ${link(href, 'Open it')}` : ''}</p></section>`).join('\n')}
<section class="about"><h2>Where the numbers come from</h2><p>From every stake account of the Solana network, read once per epoch. No file holds the address of a wallet, only its fingerprint. What a validator earned is measured on the chain, after commission. Past rates are no promise.</p><p>Free to use under <a href="${LICENSE}" rel="license">CC BY 4.0</a>. Please name the source: <cite>Data: StakeMap by CryptoVik, epoch ${epoch} (${fmtDate(date)})</cite>. The same facts: ${files.map(([label, href]) => link(href.replace(HOME, ''), label)).join(', ')}. ${link('/api/', 'All data and its description')}.</p></section>
<script src="/dashboard-assets/wallet.js" defer></script>`;
  const md = `# ${h1}\n\n${lead} Open it: ${HOME}${path}\n\n## How large the wallets are that stake SOL\n\nEpoch ${epoch}: ${n0(now.wallets)} wallets stake ${millions(now.lamports)} SOL.\n\n| Stake of a wallet | Wallets | Share of all stake |\n|---|---:|---:|\n${sizes.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n\n${rest ? `## ${rest.h2}\n\n${rest.text.join('\n\n')}\n\n` : ''}${about.map(([q, a, href]) => `## ${q}\n\n${a}${href ? ` ${HOME}${href}` : ''}`).join('\n\n')}\n${sourceMd({ epoch, url: HOME + path, live: path })}`;
  const json = { kind: 'wallet', url: HOME + path, epoch, date, wallets: now.wallets, staked_sol: Math.round(now.lamports / 1e9), sizes: now.sizes.map(([sol, count, lamports]) => ({ from_sol: sol, wallets: count, staked_sol: Math.round(lamports / 1e9) })), idle_sol: Math.round((now.idle?.lamports || 0) / 1e9), ...(rest ? { idle: rest.json } : {}), how: `${HOME}/api/`, source: `StakeMap by CryptoVik, ${HOME}`, license: 'CC BY 4.0' };
  // (the picture for links: the ships at anchor are the SOL that no validator has)
  const card = { url: `${HOME}/og/stakemap-wallet.jpg`, alt: 'Where is your SOL staked? Ships full of coins lie at anchor by night, on StakeMap' };
  return { path, title, description, robots: '', date, files, card, jsonld: structured({ path, name: h1, description, date, crumbs, files }), body, json, md };
}
