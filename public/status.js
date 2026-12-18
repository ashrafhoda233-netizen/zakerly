// Cloudflare Pages Function: GET /api/status
// Tells the website whether the visitor is subscribed and what is left of the limits.

import { json, statusOf } from '../_shared.js';

export async function onRequestGet({ request, env }) {
  if (!env.USAGE) return json({ error: 'storage not configured' }, 500);
  return statusOf(request, env);
}
