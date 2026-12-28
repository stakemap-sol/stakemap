import PAGES from '../../src/lib/page-texts/staker-pages.json';
import { epochs, usePages } from '../../src/lib/edge/handlers.mjs';

usePages(PAGES);
export const onRequest = epochs;
