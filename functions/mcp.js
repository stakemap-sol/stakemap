import PAGES from '../src/lib/page-texts/staker-pages.json';
import PROGRAMS from '../src/lib/page-texts/delegation-programs.json';
import { usePages } from '../src/lib/edge/kit.mjs';
import { mcp } from '../src/lib/edge/mcp.mjs';

usePages(PAGES, PROGRAMS);
export const onRequest = mcp;
