// Puts a page into the shell of the site (dist/shell/index.html, made by
// src/pages/shell.astro): the same header, footer, theme and styles as
// everywhere, the head and the text of the page from here.

import { HOME, esc } from './kit.mjs';

const OG = { url: `${HOME}/og/stakemap-og.jpg`, alt: 'StakeMap - The map of Solana stake' };

export function intoShell(shell, page) {
  const url = HOME + page.path;
  const card = page.card || OG; // the picture a link to this page is shown with
  const own = `${url.replace(/\/$/, '')}.`; // the twins of the page: .../<key>.json, .../<key>.md, and its feed of alerts
  const twins = page.files.filter(([, href, type]) => href.startsWith(own) || type === 'application/atom+xml').map(([label, href, type]) => `<link rel="alternate" type="${type}" href="${href}" title="${esc(label)}">`);
  const head = [
    `<title>${esc(page.title)}</title>`,
    `<meta name="description" content="${esc(page.description)}">`,
    page.robots ? `<meta name="robots" content="${page.robots}">` : '',
    `<link rel="canonical" href="${page.main ? HOME + page.main : url}">`, // (two pages of one thing: the search knows the main one)
    ...twins,
    `<meta property="og:type" content="website"><meta property="og:site_name" content="StakeMap"><meta property="og:title" content="${esc(page.title)}"><meta property="og:description" content="${esc(page.description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${card.url}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${esc(card.alt)}">`,
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(page.title)}"><meta name="twitter:description" content="${esc(page.description)}"><meta name="twitter:image" content="${card.url}"><meta name="twitter:image:alt" content="${esc(card.alt)}"><meta name="twitter:site" content="@stakemap_sol"><meta name="twitter:creator" content="@vik_sol">`,
    ...page.jsonld.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`),
  ].filter(Boolean).join('\n');
  // The shell carries a title, a description and a "noindex" of its own: they
  // go out first, then the page goes in. A replacement as a function, because
  // a "$" in the name of a validator is not a pattern.
  return shell
    .replace(/<meta name="description"[^>]*>/, '')
    .replace(/<meta name="robots"[^>]*>/, '')
    .replace(/<title>[\s\S]*?<\/title>/, () => head)
    .replace('[[page]]', () => page.body);
}
