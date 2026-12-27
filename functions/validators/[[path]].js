import PAGES from '../../src/lib/page-texts/staker-pages.json';
import { usePages, validators } from '../../src/lib/edge/handlers.mjs';

usePages(PAGES);
export const onRequest = validators;
