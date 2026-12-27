import type { APIRoute } from 'astro';
import { openApi } from '../lib/api-reference';

// The version of the description, not of the app: raise it when a file or a
// field is added. The addresses under /v1/ keep working.
export const GET: APIRoute = () => new Response(JSON.stringify(openApi('1.0.0'), null, 2), { headers: { 'Content-Type': 'application/json' } });
