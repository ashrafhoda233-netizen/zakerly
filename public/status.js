// Cloudflare Pages Function: GET /api/status
// Tells the website whether the visitor is subscribed and what is left of the free limits.

import { json, statusOf } from '../_shared.js';

export async function onRequestGet({ request, env }) {
  if (!env.USAGE) return json({ error: 'storage not configured' }, 500);
  const { body, headers } = await statusOf(request, env);
  return json(body, 200, headers);
}
