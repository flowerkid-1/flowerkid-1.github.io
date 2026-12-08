import type { APIRoute } from 'astro';
import { siteUpdated } from '../lib/site-updated';

export const prerender = true;

export const GET: APIRoute = () => new Response(JSON.stringify({
  updatedAt: siteUpdated.datetime,
  revision: siteUpdated.revision,
}), {
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
});
