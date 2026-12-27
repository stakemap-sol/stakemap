import PROGRAMS from '../../src/lib/page-texts/delegation-programs.json';
import PAGES from '../../src/lib/page-texts/staker-pages.json';
import { delegationPrograms, usePages } from '../../src/lib/edge/handlers.mjs';

usePages(PAGES, PROGRAMS);
export const onRequest = delegationPrograms;
