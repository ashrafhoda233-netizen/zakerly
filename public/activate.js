// Cloudflare Pages Function: POST /api/activate
// Checks a subscription code (from the owner's dashboard, or the ACTIVATION_CODES secret).
// The first activation starts the clock. A code can be used on a few devices only, and expires after its days.
// On success the server returns a signed token that the website sends with every request.

import { json, findCode, codeId, signToken, limits, getCount, bump, sameOriginOk, dateOf, stat } from '../_shared.js';

export async function onRequestPost({ request, env }) {
  const kv = env.USAGE;
  if (!kv) return json({ error: 'السيرفر مش متظبط لسه (التخزين USAGE).' }, 500);
  if (!sameOriginOk(request)) return json({ error: 'طلب مش مسموح.' }, 403);
  if (!env.TOKEN_SECRET && !env.ANTHROPIC_API_KEY) return json({ error: 'السيرفر مش متظبط لسه.' }, 500);

  // Slow down code guessing: 10 tries per hour per IP.
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hourKey = `act:${ip}:${Math.floor(Date.now() / 3600000)}`;
  if ((await getCount(kv, hourKey)) >= 10) return json({ error: 'محاولات كتير. جرّب بعد ساعة.' }, 429);
  await bump(kv, hourKey, 1, 7200);

  let code = '';
  try {
    code = String((await request.json()).code || '').trim().toLowerCase().slice(0, 40);
  } catch {
    // empty
  }
  const entry = await findCode(env, code);
  if (!entry) return json({ error: 'الكود غلط. اتأكد منه وجرّب تاني.' }, 400);

  const id = await codeId(env, entry.code);
  const key = 'code:' + id;
  const now = Math.floor(Date.now() / 1000);
  let rec = null;
  try {
    rec = JSON.parse((await kv.get(key)) || 'null');
  } catch {
    rec = null;
  }
  const first = !rec;
  if (!rec) rec = { first: now, acts: 0 };
  const exp = rec.first + entry.days * 86400;
  if (now >= exp) return json({ error: 'الكود ده خلصت مدته.' }, 400);
  if (rec.acts >= limits(env).codeActivations) return json({ error: 'الكود ده اتفعّل على أجهزة كتير. كلّمنا على الواتساب.' }, 400);
  rec.acts += 1;
  rec.last = now;
  await kv.put(key, JSON.stringify(rec));
  if (first) await stat(env, { activations: 1 });

  const token = await signToken(env, { c: id, exp });
  return json({ ok: true, token, until: dateOf(exp) });
}
