import PROGRAMS from '../src/lib/page-texts/delegation-programs.json';
import PAGES from '../src/lib/page-texts/staker-pages.json';
import { home, usePages } from '../src/lib/edge/handlers.mjs';

usePages(PAGES, PROGRAMS);
export const onRequestGet = home;
