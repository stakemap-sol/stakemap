import PAGES from '../src/lib/page-texts/staker-pages.json';
import { sitemapStakers, usePages } from '../src/lib/edge/handlers.mjs';

usePages(PAGES);
export const onRequest = sitemapStakers;
