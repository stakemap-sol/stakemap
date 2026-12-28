import PAGES from '../../src/lib/page-texts/staker-pages.json';
import { usePages, yields } from '../../src/lib/edge/handlers.mjs';

usePages(PAGES);
export const onRequest = yields;
