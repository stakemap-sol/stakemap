import PAGES from '../src/lib/page-texts/staker-pages.json';
import { home, usePages } from '../src/lib/edge/handlers.mjs';

usePages(PAGES);
export const onRequestGet = home;
